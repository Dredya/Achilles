//! Starts commands for the T3 Code server on Linux, in place of the Node proxy process that
//! `NodeChildProcessSpawner.layerProxyProcess` runs by default. It speaks the same protocol as
//! `proxyProcessWorker` in `@effect/platform-node-shared`, including this repo's patch
//! (`patches/@effect__platform-node-shared@*.patch`) that adds `Close` and kills commands when
//! the server dies. Re-check it against that worker on every Effect upgrade.

use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::net::UnixStream;
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::process::Command;
use std::sync::{Arc, Condvar, Mutex};

use serde_json::{Map, Value, json};

const TOKEN_LENGTH: usize = 16;

struct Channel(Mutex<UnixStream>);

impl Channel {
    // A server that has gone away can no longer hear replies, so write errors are dropped.
    fn send(&self, message: &Value) {
        let mut line = message.to_string();
        line.push('\n');
        if let Ok(mut stream) = self.0.lock() {
            let _ = stream.write_all(line.as_bytes());
        }
    }
}

/// Each spawned command, with the process (or negated group, when detached) that kills it.
#[derive(Default)]
struct Running {
    targets: Mutex<HashMap<u32, libc::pid_t>>,
    emptied: Condvar,
}

struct ErrorInfo {
    message: String,
    code: Option<String>,
    errno: Option<i32>,
    syscall: Option<String>,
    path: Option<String>,
}

impl ErrorInfo {
    fn os(error: &io::Error, syscall: String, path: Option<String>) -> Self {
        let Some(raw) = error.raw_os_error() else {
            return Self::message(error.to_string());
        };
        let code = errno_name(raw).map(str::to_owned);
        let message = match &code {
            Some(code) => match &path {
                Some(path) if syscall == "connect" => format!("{syscall} {code} {path}"),
                _ => format!("{syscall} {code}"),
            },
            None => format!("{syscall}: {error}"),
        };
        Self {
            message,
            code,
            errno: Some(-raw),
            syscall: Some(syscall),
            path,
        }
    }

    fn message(message: String) -> Self {
        Self {
            message,
            code: None,
            errno: None,
            syscall: None,
            path: None,
        }
    }

    fn to_json(&self) -> Value {
        let mut error = Map::new();
        error.insert("message".into(), json!(self.message));
        if let Some(code) = &self.code {
            error.insert("code".into(), json!(code));
        }
        if let Some(errno) = self.errno {
            error.insert("errno".into(), json!(errno));
        }
        if let Some(syscall) = &self.syscall {
            error.insert("syscall".into(), json!(syscall));
        }
        if let Some(path) = &self.path {
            error.insert("path".into(), json!(path));
        }
        Value::Object(error)
    }
}

extern "C" fn ignore_signal(_: libc::c_int) {}

fn main() {
    let fd = match std::env::var("NODE_CHANNEL_FD")
        .ok()
        .and_then(|fd| fd.parse::<RawFd>().ok())
    {
        Some(fd)
            if std::env::var("NODE_CHANNEL_SERIALIZATION_MODE").as_deref() != Ok("advanced") =>
        {
            fd
        }
        _ => {
            eprintln!(
                "The process launcher must be started by NodeChildProcessSpawner.layerProxyProcess"
            );
            std::process::exit(1);
        }
    };
    unsafe {
        // Commands must not inherit the channel.
        libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
        // The server decides how to handle these. A handler rather than SIG_IGN, so commands
        // start with the default disposition.
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = ignore_signal as *const () as libc::sighandler_t;
        action.sa_flags = libc::SA_RESTART;
        libc::sigaction(libc::SIGINT, &action, std::ptr::null_mut());
        libc::sigaction(libc::SIGTERM, &action, std::ptr::null_mut());
    }
    let stream = unsafe { UnixStream::from_raw_fd(fd) };
    let channel = Arc::new(Channel(Mutex::new(
        stream.try_clone().expect("duplicate the IPC channel"),
    )));
    let running = Arc::new(Running::default());
    let mut init: Option<(String, [u8; TOKEN_LENGTH])> = None;
    let mut closing = false;

    for line in BufReader::new(stream).lines() {
        let Ok(line) = line else { break };
        let Ok(message) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if message.get("_tag").and_then(Value::as_str) == Some("Close") {
            closing = true;
            continue;
        }
        match &init {
            None => {
                let socket_path = message.get("socketPath").and_then(Value::as_str);
                let token = message
                    .get("token")
                    .and_then(Value::as_str)
                    .and_then(decode_token);
                if let (Some(socket_path), Some(token)) = (socket_path, token) {
                    init = Some((socket_path.to_owned(), token));
                    channel.send(&json!({ "_tag": "Ready" }));
                }
            }
            Some((socket_path, token)) => {
                let Some(id) = message.get("id").and_then(Value::as_u64) else {
                    continue;
                };
                let id = id as u32;
                if let Err(error) = spawn(socket_path, token, id, &message, &channel, &running) {
                    channel.send(&json!({ "_tag": "Error", "id": id, "error": error.to_json() }));
                }
            }
        }
    }

    // A server that was killed never stops its commands, so they die with its channel. A
    // deliberate close leaves them, so an unreferenced command can outlive the server.
    let mut targets = running.targets.lock().unwrap();
    if !closing {
        for target in targets.values() {
            unsafe { libc::kill(*target, libc::SIGKILL) };
        }
    }
    // Like the Node process, exits once its commands have exited.
    while !targets.is_empty() {
        targets = running.emptied.wait(targets).unwrap();
    }
}

enum Source {
    /// Keep the fd the launcher already has open at that number.
    Keep,
    Fd(OwnedFd),
    None,
}

fn spawn(
    socket_path: &str,
    token: &[u8; TOKEN_LENGTH],
    id: u32,
    request: &Value,
    channel: &Arc<Channel>,
    running: &Arc<Running>,
) -> Result<(), ErrorInfo> {
    let command = request
        .get("command")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let args: Vec<String> = request
        .get("args")
        .and_then(Value::as_array)
        .map(|args| args.iter().map(env_string).collect())
        .unwrap_or_default();
    let empty = Map::new();
    let options = request
        .get("options")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let stdio = options
        .get("stdio")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let detached = options
        .get("detached")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    // Node's shell mode on Unix.
    let (file, argv) = match options.get("shell") {
        Some(Value::String(shell)) => (shell.clone(), shell_args(command, &args)),
        Some(Value::Bool(true)) => ("/bin/sh".to_owned(), shell_args(command, &args)),
        _ => (command.to_owned(), args),
    };

    // Sources are moved above every target fd, so placing one never overwrites another.
    let count = stdio.len().max(3) as RawFd;
    let mut sources = Vec::with_capacity(count as usize);
    for fd in 0..count {
        let source = match stdio.get(fd as usize) {
            Some(Value::String(mode)) if mode == "pipe" => {
                Source::Fd(connect(socket_path, token, id, fd as u32)?)
            }
            Some(Value::String(mode)) if mode == "inherit" => Source::Keep,
            Some(Value::Number(number)) => match number.as_i64() {
                Some(parent) if parent == fd as i64 => Source::Keep,
                Some(parent) => duplicate(parent as RawFd, count).map_or(Source::None, Source::Fd),
                None => Source::None,
            },
            // "ignore": stdin, stdout and stderr read and write /dev/null, other fds stay closed.
            _ if fd < 3 => Source::Fd(
                std::fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open("/dev/null")
                    .map_err(|error| {
                        ErrorInfo::os(&error, "open".into(), Some("/dev/null".into()))
                    })?
                    .into(),
            ),
            _ => Source::None,
        };
        sources.push(match source {
            Source::Fd(owned) if owned.as_raw_fd() < count => Source::Fd(
                duplicate(owned.as_raw_fd(), count)
                    .map_err(|error| ErrorInfo::os(&error, "fcntl".into(), None))?,
            ),
            source => source,
        });
    }
    let placements: Vec<(RawFd, RawFd)> = sources
        .iter()
        .enumerate()
        .filter_map(|(fd, source)| match source {
            Source::Fd(owned) => Some((owned.as_raw_fd(), fd as RawFd)),
            _ => None,
        })
        .collect();

    let mut process = Command::new(&file);
    process.args(&argv);
    if let Some(cwd) = options.get("cwd").and_then(Value::as_str) {
        process.current_dir(cwd);
    }
    if let Some(env) = options.get("env").and_then(Value::as_object) {
        process.env_clear();
        for (key, value) in env {
            process.env(key, env_string(value));
        }
    }
    unsafe {
        process.pre_exec(move || {
            for &(source, target) in &placements {
                if libc::dup2(source, target) < 0 {
                    return Err(io::Error::last_os_error());
                }
            }
            if detached && libc::setsid() < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }

    let mut targets = running.targets.lock().unwrap();
    let mut child = process
        .spawn()
        .map_err(|error| ErrorInfo::os(&error, format!("spawn {file}"), Some(file.clone())))?;
    // The command holds its own copies of the sockets.
    drop(sources);
    let pid = child.id() as libc::pid_t;
    targets.insert(id, if detached { -pid } else { pid });
    channel.send(&json!({ "_tag": "Spawned", "id": id, "pid": pid }));
    drop(targets);

    let channel = Arc::clone(channel);
    let running = Arc::clone(running);
    std::thread::Builder::new()
        .stack_size(64 * 1024)
        .spawn(move || {
            let (code, signal) = match child.wait() {
                Ok(status) => (status.code(), status.signal().map(signal_name)),
                Err(_) => (None, None),
            };
            let mut targets = running.targets.lock().unwrap();
            targets.remove(&id);
            channel.send(&json!({ "_tag": "Exit", "id": id, "code": code, "signal": signal }));
            if targets.is_empty() {
                running.emptied.notify_all();
            }
        })
        .expect("start a wait thread");
    Ok(())
}

/// Connects one stdio fd of command `id` to the server and identifies it with a header.
fn connect(
    socket_path: &str,
    token: &[u8; TOKEN_LENGTH],
    id: u32,
    fd: u32,
) -> Result<OwnedFd, ErrorInfo> {
    let mut socket = UnixStream::connect(socket_path)
        .map_err(|error| ErrorInfo::os(&error, "connect".into(), Some(socket_path.to_owned())))?;
    let mut header = [0u8; TOKEN_LENGTH + 8];
    header[..TOKEN_LENGTH].copy_from_slice(token);
    header[TOKEN_LENGTH..TOKEN_LENGTH + 4].copy_from_slice(&id.to_be_bytes());
    header[TOKEN_LENGTH + 4..].copy_from_slice(&fd.to_be_bytes());
    socket
        .write_all(&header)
        .map_err(|error| ErrorInfo::os(&error, "write".into(), None))?;
    // Blocking already: the command shares the socket's file status flags.
    Ok(socket.into())
}

fn duplicate(fd: RawFd, minimum: RawFd) -> io::Result<OwnedFd> {
    let duplicated = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, minimum) };
    if duplicated < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { OwnedFd::from_raw_fd(duplicated) })
}

fn shell_args(command: &str, args: &[String]) -> Vec<String> {
    let mut line = command.to_owned();
    for arg in args {
        line.push(' ');
        line.push_str(arg);
    }
    vec!["-c".to_owned(), line]
}

// Node turns each value into a string with `${value}`.
fn env_string(value: &Value) -> String {
    match value {
        Value::String(value) => value.clone(),
        other => other.to_string(),
    }
}

fn decode_token(hex: &str) -> Option<[u8; TOKEN_LENGTH]> {
    let bytes = hex.as_bytes();
    if bytes.len() != TOKEN_LENGTH * 2 {
        return None;
    }
    let mut token = [0u8; TOKEN_LENGTH];
    for (index, byte) in token.iter_mut().enumerate() {
        let pair = std::str::from_utf8(&bytes[index * 2..index * 2 + 2]).ok()?;
        *byte = u8::from_str_radix(pair, 16).ok()?;
    }
    Some(token)
}

fn signal_name(signal: i32) -> String {
    let name = match signal {
        libc::SIGHUP => "SIGHUP",
        libc::SIGINT => "SIGINT",
        libc::SIGQUIT => "SIGQUIT",
        libc::SIGILL => "SIGILL",
        libc::SIGTRAP => "SIGTRAP",
        libc::SIGABRT => "SIGABRT",
        libc::SIGBUS => "SIGBUS",
        libc::SIGFPE => "SIGFPE",
        libc::SIGKILL => "SIGKILL",
        libc::SIGUSR1 => "SIGUSR1",
        libc::SIGSEGV => "SIGSEGV",
        libc::SIGUSR2 => "SIGUSR2",
        libc::SIGPIPE => "SIGPIPE",
        libc::SIGALRM => "SIGALRM",
        libc::SIGTERM => "SIGTERM",
        libc::SIGCHLD => "SIGCHLD",
        libc::SIGCONT => "SIGCONT",
        libc::SIGSTOP => "SIGSTOP",
        libc::SIGTSTP => "SIGTSTP",
        libc::SIGTTIN => "SIGTTIN",
        libc::SIGTTOU => "SIGTTOU",
        libc::SIGURG => "SIGURG",
        libc::SIGXCPU => "SIGXCPU",
        libc::SIGXFSZ => "SIGXFSZ",
        libc::SIGVTALRM => "SIGVTALRM",
        libc::SIGPROF => "SIGPROF",
        libc::SIGWINCH => "SIGWINCH",
        libc::SIGIO => "SIGIO",
        libc::SIGSYS => "SIGSYS",
        #[cfg(target_os = "linux")]
        libc::SIGSTKFLT => "SIGSTKFLT",
        #[cfg(target_os = "linux")]
        libc::SIGPWR => "SIGPWR",
        other => return format!("SIG{other}"),
    };
    name.to_owned()
}

fn errno_name(errno: i32) -> Option<&'static str> {
    Some(match errno {
        libc::EPERM => "EPERM",
        libc::ENOENT => "ENOENT",
        libc::ESRCH => "ESRCH",
        libc::EINTR => "EINTR",
        libc::EIO => "EIO",
        libc::ENXIO => "ENXIO",
        libc::E2BIG => "E2BIG",
        libc::ENOEXEC => "ENOEXEC",
        libc::EBADF => "EBADF",
        libc::ECHILD => "ECHILD",
        libc::EAGAIN => "EAGAIN",
        libc::ENOMEM => "ENOMEM",
        libc::EACCES => "EACCES",
        libc::EFAULT => "EFAULT",
        libc::EBUSY => "EBUSY",
        libc::EEXIST => "EEXIST",
        libc::ENOTDIR => "ENOTDIR",
        libc::EISDIR => "EISDIR",
        libc::EINVAL => "EINVAL",
        libc::ENFILE => "ENFILE",
        libc::EMFILE => "EMFILE",
        libc::ETXTBSY => "ETXTBSY",
        libc::ENOSPC => "ENOSPC",
        libc::EPIPE => "EPIPE",
        libc::ENAMETOOLONG => "ENAMETOOLONG",
        libc::ELOOP => "ELOOP",
        libc::ENOTSOCK => "ENOTSOCK",
        libc::EADDRINUSE => "EADDRINUSE",
        libc::ECONNRESET => "ECONNRESET",
        libc::ECONNREFUSED => "ECONNREFUSED",
        libc::ETIMEDOUT => "ETIMEDOUT",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_the_token() {
        let token = decode_token("000102030405060708090a0b0c0d0eff").unwrap();
        assert_eq!(token[0], 0);
        assert_eq!(token[10], 10);
        assert_eq!(token[15], 255);
        assert!(decode_token("00").is_none());
        assert!(decode_token("zz0102030405060708090a0b0c0d0eff").is_none());
    }

    #[test]
    fn builds_node_shell_arguments() {
        assert_eq!(
            shell_args("echo", &["a".into(), "b c".into()]),
            vec!["-c".to_owned(), "echo a b c".to_owned()]
        );
    }

    #[test]
    fn reports_spawn_errors_like_node() {
        let error = io::Error::from_raw_os_error(libc::ENOENT);
        let info = ErrorInfo::os(&error, "spawn missing".into(), Some("missing".into())).to_json();
        assert_eq!(
            info,
            json!({
                "message": "spawn missing ENOENT",
                "code": "ENOENT",
                "errno": -libc::ENOENT,
                "syscall": "spawn missing",
                "path": "missing",
            })
        );
    }
}
