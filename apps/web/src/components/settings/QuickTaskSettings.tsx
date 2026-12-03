import {
  DEFAULT_CLIENT_SETTINGS,
  DESKTOP_QUICK_TASK_ARGUMENT,
  DESKTOP_QUICK_TASK_WINDOW_TITLE,
} from "@t3tools/contracts";
import { CheckIcon, CopyIcon } from "lucide-react";
import { msg, T, useGT, Var } from "gt-react";
import { useEffect, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { persistClientSettingsPatch, useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const LINUX_COMMAND = `achilles-desktop ${DESKTOP_QUICK_TASK_ARGUMENT}`;
// Omarchy's Hyprland Lua config: Super+Alt+A is free among its default bindings, and the rule
// floats the box and keeps the keyboard on it, since Hyprland moves focus with the mouse.
const OMARCHY_BINDINGS = [
  `o.bind("SUPER + ALT + A", "Achilles quick task", "${LINUX_COMMAND}")`,
  `o.window({ title = "^${DESKTOP_QUICK_TASK_WINDOW_TITLE}$" }, { float = true, center = true, stay_focused = true })`,
].join("\n");

const readShortcutRegistered = (): Promise<boolean | null> =>
  window.desktopBridge?.getQuickTaskShortcutRegistered?.().catch(() => null) ??
  Promise.resolve(null);

/** Settings → General: how to open the quick task box on this desktop. */
export function QuickTaskShortcutSetting() {
  const platform = window.desktopBridge?.getClientPlatform();
  if (platform === "win32") return <WindowsQuickTaskShortcut />;
  if (platform === "linux") return <LinuxQuickTaskShortcut />;
  return null;
}

function WindowsQuickTaskShortcut() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const enabled = useClientSettings((settings) => settings.quickTaskShortcutEnabled);
  const [registered, setRegistered] = useState<boolean | null>(null);
  const setEnabled = (quickTaskShortcutEnabled: boolean) =>
    void persistClientSettingsPatch({ quickTaskShortcutEnabled })
      .then(readShortcutRegistered)
      .then(setRegistered);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the desktop main process whether Windows gave the app the shortcut
  useEffect(() => {
    void readShortcutRegistered().then(setRegistered);
  }, []);

  return (
    <SettingsRow
      {...searchableSetting("quick-task-shortcut")}
      description={
        enabled && registered === false ? (
          <span className="text-destructive">
            <T>Another app is already using Win+Alt+A, so the shortcut can't work.</T>
          </span>
        ) : (
          <T>
            Press Win+Alt+A in any app to open a small box. Type a task and press Enter: the chat
            starts in the background, in the project's folder, with the model a new chat would use.
          </T>
        )
      }
      resetAction={
        enabled !== DEFAULT_CLIENT_SETTINGS.quickTaskShortcutEnabled ? (
          <SettingResetButton
            ariaLabel={gt("Reset quick task shortcut to default")}
            onClick={() => setEnabled(DEFAULT_CLIENT_SETTINGS.quickTaskShortcutEnabled)}
          />
        ) : null
      }
      control={
        <Switch
          checked={enabled}
          onCheckedChange={(checked) => setEnabled(Boolean(checked))}
          aria-label={gt("Quick task shortcut")}
        />
      }
    />
  );
}

function LinuxQuickTaskShortcut() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "quick task bindings",
      unavailableMessage: msg("Clipboard API is unavailable while copying the shortcut lines."),
      failureMessage: msg("Failed to copy the shortcut lines to the clipboard."),
    },
  });

  return (
    <SettingsRow
      {...searchableSetting("quick-task-shortcut")}
      description={
        <T>
          On Omarchy, paste these lines into <code>~/.config/hypr/bindings.lua</code> and
          Super+Alt+A opens a box that starts a chat in the background. On other desktops, bind a
          key to{" "}
          <code>
            <Var>{LINUX_COMMAND}</Var>
          </code>
          .
        </T>
      }
      control={
        <Button size="sm" variant="outline" onClick={() => copyToClipboard(OMARCHY_BINDINGS)}>
          {isCopied ? <CheckIcon className="text-success" /> : <CopyIcon />}
          {isCopied ? gt("Copied") : gt("Copy lines")}
        </Button>
      }
    >
      <pre className="mt-2 overflow-x-auto rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
        {OMARCHY_BINDINGS}
      </pre>
    </SettingsRow>
  );
}
