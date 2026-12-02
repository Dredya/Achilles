/* oxlint-disable t3code/no-global-process-runtime -- Packaging must compare the build host with the executable target. */
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

// afterPack runs before signing and installer creation, against the final ASAR layout.
module.exports = async ({ appOutDir, electronPlatformName, arch, packager }) => {
  if (!["darwin", "win32", "linux"].includes(electronPlatformName)) {
    console.log(`[server-compile-cache] Skipping unsupported target ${electronPlatformName}`);
    return;
  }
  // Generating the cache runs the bundle, and a PR preview's bundle must never run next to signing secrets.
  if (process.env.T3CODE_DESKTOP_UNTRUSTED_BUNDLE === "true") {
    console.log("[server-compile-cache] Skipping untrusted bundle");
    return;
  }
  const targetArch = ["ia32", "x64", "armv7l", "arm64", "universal"][arch];
  const runsWithRosetta =
    electronPlatformName === "darwin" &&
    process.platform === "darwin" &&
    process.arch === "arm64" &&
    targetArch === "x64";
  if (
    electronPlatformName !== process.platform ||
    (targetArch !== process.arch && !runsWithRosetta)
  ) {
    console.log(
      `[server-compile-cache] Skipping unexecutable target ${electronPlatformName}/${targetArch}`,
    );
    return;
  }
  const product = packager.appInfo.productFilename;
  const resources =
    electronPlatformName === "darwin"
      ? path.join(appOutDir, `${product}.app`, "Contents", "Resources")
      : path.join(appOutDir, "resources");
  const executable =
    electronPlatformName === "darwin"
      ? path.join(appOutDir, `${product}.app`, "Contents", "MacOS", product)
      : path.join(
          appOutDir,
          electronPlatformName === "win32" ? `${product}.exe` : packager.executableName,
        );
  const helper = path.join(
    resources,
    "app.asar",
    "apps/desktop/dist-electron/serverCompileCache.cjs",
  );
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  for (const name of Object.keys(env)) {
    if (name.startsWith("NODE_") || name.startsWith("T3CODE_")) delete env[name];
  }
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "t3-release-cache-"));
  env.T3CODE_HOME = state;
  let result;
  try {
    // Run a script file, not -e: -e defines a global __filename of "[eval]", which
    // @effect/platform-node passes to createRequire and fails on.
    const runner = path.join(state, "prepare-server-compile-cache-runner.cjs");
    fs.writeFileSync(
      runner,
      `require(${JSON.stringify(helper)}).generatePreparedServerCache(${JSON.stringify(resources)}).then(()=>process.exit(0),e=>{console.error(e);process.exit(1)})`,
    );
    result = spawnSync(executable, [runner], { env, encoding: "utf8", timeout: 120000 });
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
  }
  if (result.status !== 0)
    throw new Error(`Server compile cache generation failed: ${result.error || result.stderr}`);
  if (electronPlatformName === "win32") await waitUntilWritable(executable);
  console.log("[server-compile-cache] Prepared server bytecode with packaged Electron");
};

// Windows keeps a just-run executable locked while anything it started still runs from it
// (or antivirus scans it), and the next step, @electron/fuses, rewrites it and fails with EBUSY.
// Only this build's processes can run this staged copy, so stopping them is safe.
async function waitUntilWritable(file) {
  const started = Date.now();
  // A scan can lock the file a moment after the process exits, so wait for it to stay free.
  let freeSince = null;
  let busyTimes = 0;
  let stopped = false;
  while (Date.now() - started < 120_000) {
    try {
      fs.closeSync(fs.openSync(file, "r+"));
      freeSince ??= Date.now();
      if (Date.now() - freeSince >= 5_000) break;
    } catch (error) {
      if (error.code !== "EBUSY" && error.code !== "EPERM") break;
      if (freeSince !== null || busyTimes === 0) {
        console.log(`[server-compile-cache] Executable busy at ${Date.now() - started} ms`);
      }
      freeSince = null;
      busyTimes += 1;
      if (!stopped && busyTimes >= 20) {
        stopped = true;
        stopProcessesRunning(file);
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  console.log(`[server-compile-cache] Executable settled after ${Date.now() - started} ms`);
}

function stopProcessesRunning(file) {
  const quoted = file.replace(/'/g, "''");
  const script = `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq '${quoted}' } | ForEach-Object { "$($_.ProcessId) $($_.CommandLine)"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
  });
  console.log(`[server-compile-cache] Stopped leftover processes:\n${result.stdout || "(none)"}`);
}
