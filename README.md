<p align="center">
  <img src="./assets/prod/t3-black-web-icon-192x192.png" width="80" height="80" alt="Achilles logo" />
</p>

<h1 align="center">Achilles</h1>

<p align="center">A desktop app for your coding agents, with a few extras.</p>

> [!IMPORTANT]
> Achilles is an **unofficial fork based on the [T3 Code](https://github.com/pingdotgg/t3code) source code**. It is not affiliated with, endorsed by, or maintained by T3 Tools, Inc. For the official app, go to [t3.codes](https://t3.codes).

Achilles keeps everything T3 Code does: it runs your coding agents (Claude Code, Codex, Cursor, OpenCode and more) with the subscriptions you already have, shows their work as chats, reviews their code changes, and lets you continue from other devices.

## What's different from T3 Code

- **[Live desktop control on Hyprland](docs/user/live-desktop.md).** Start your message with “Use computer use to …” and a vision-capable agent takes control without approval clicks. Other requests ask on your desktop first. Press F12 to stop.
- **Live video wallpaper.** Three themes with their own looping video (Aurora, Nebula, Daybreak), or your own MP4/WebM video or photo (PNG, JPEG, WebP, GIF, AVIF), shown behind see-through panels. Settings → Appearance → Live wallpaper.
- **See-through window.** Your desktop shows through the app's panels. Windows 11 blurs it, and on Linux your compositor decides (Hyprland blurs it).
- **The wallpaper reacts to your agents.** It dims while every agent is idle, glows while one works, and pulses once when one needs you or fails. Settings → Appearance → Live wallpaper → React to agents.
- **Agent status on the taskbar (Windows).** The taskbar icon turns green while agents work, yellow when one needs you, and red when one failed. Settings → General → Notifications → Taskbar progress.
- **Keeps working in the tray (Windows and Linux).** Closing the window hides Achilles in the system tray, and your agents keep working. Click the tray icon to bring it back, or quit from its menu. Turn it off in Settings → General → Keep running in the tray.
- **Quick task from anywhere.** Press Win+Alt+A (Windows) to open a small box, type a task, and press Enter: the chat starts in the background without opening the app. On Omarchy, Settings → General → Quick task shortcut gives you two lines to paste so Super+Alt+A does the same. It's also in the tray menu.
- **Follows your Omarchy theme.** On Omarchy, pick the **Omarchy** theme in Settings → Appearance once. After that, Achilles changes its colors whenever you switch Omarchy themes.
- **Omarchy / Arch Linux package.** A `PKGBUILD` that installs the app like any other package.

## Install

Download the files from [Releases](../../releases).

- **Windows:** run `Achilles-<version>-x64.exe`. It isn't code-signed, so Windows may say "Windows protected your PC". Click **More info → Run anyway**.
- **Arch Linux:** download the AppImage, `PKGBUILD` and `README.txt` into one folder, then run `makepkg -si` there.

You also need your agent CLIs (Claude Code, Codex, …) installed on the same computer.

Your chats and settings live in the same folders as T3 Code's (`~/.t3`), so moving from T3 Code to Achilles keeps them. Don't run both apps at the same time.

## Build it yourself

You need [Vite+](https://viteplus.dev) (`vp`), Node and pnpm. Then:

```sh
vp i
vp run dist:desktop:win     # Windows installer, in release/
```

The Linux build runs in Docker from Windows: `powershell -ExecutionPolicy Bypass -File packaging\omarchy\build.ps1`. Its output goes to `release\omarchy\`.

## License

MIT, the same as T3 Code. See [LICENSE](./LICENSE). The original copyright notice from T3 Tools Inc. is kept as the license requires.

The T3 Code name and logos belong to T3 Tools, Inc. and aren't covered by the license. See [TRADEMARK.md](./TRADEMARK.md).
