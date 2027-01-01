Achilles for Omarchy / Arch Linux
=================================

Achilles is an unofficial fork of T3 Code. It is not affiliated with T3 Tools, Inc.

Install (recommended: shows up in the app launcher, Super+Space):
  1. Open a terminal in this folder.
  2. Run:  makepkg -si
  3. Launch "Achilles" from the launcher, or type:  achilles-desktop

After the first launch, the `achilles` terminal command is available in new terminals.

Uninstall:  sudo pacman -R achilles

Just try it without installing:
  chmod +x Achilles-x86_64.AppImage
  ./Achilles-x86_64.AppImage

Your agent CLIs (Claude Code, Codex, ...) must be installed on Linux too.

Optional live desktop control requires Hyprland with Lua configuration
and a free F12 key. Install the helper dependencies on Arch with
  sudo pacman -S --needed grim wtype python python-gobject python-cairo gtk4 gtk4-layer-shell

In a trusted Full access chat with a vision model, start your message with
"Use computer use to ...". Control starts at once, with no approval clicks.
For other requests, choose Allow this turn or Review each action on the host.
Press F12 to stop.
Screenshots can contain private information and reach the model provider.
https://github.com/Dredya/Achilles/blob/main/docs/user/live-desktop.md
