import type { CSSProperties } from "react";
import { useRef, useSyncExternalStore } from "react";
import { useGT } from "gt-react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useTheme } from "../../hooks/useTheme";
import { getThemeDefinition } from "../../themePalette";
import {
  checkCustomWallpaperFile,
  CUSTOM_WALLPAPER_TYPES,
  DEFAULT_LIVE_WALLPAPER_SETTINGS,
  getCustomWallpaperName,
  isCustomWallpaperImage,
  LIVE_WALLPAPER_STORAGE_KEY,
  LiveWallpaperSettings,
  MAX_WALLPAPER_STRENGTH,
  MIN_WALLPAPER_STRENGTH,
  removeCustomWallpaper,
  setCustomWallpaper,
  subscribeCustomWallpaper,
  supportsSeeThroughWindow,
  type WallpaperSource,
} from "../../wallpaper/liveWallpaper";
import { themeWallpaperUrl } from "../../wallpaper/wallpaperThemes";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

function notifyWallpaperError(title: string, description: string): void {
  toastManager.add(stackedThreadToast({ type: "error", title, description }));
}

export function LiveWallpaperSection() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const [settings, setSettings] = useLocalStorage(
    LIVE_WALLPAPER_STORAGE_KEY,
    DEFAULT_LIVE_WALLPAPER_SETTINGS,
    LiveWallpaperSettings,
  );
  const customVideoName = useSyncExternalStore(
    subscribeCustomWallpaper,
    getCustomWallpaperName,
    getCustomWallpaperName,
  );
  const { theme, themeHalves, resolvedTheme } = useTheme();
  const activeThemeId = themeHalves?.[resolvedTheme] ?? getThemeDefinition(theme)?.id;
  const themeHasWallpaper = themeWallpaperUrl(activeThemeId ?? undefined) !== null;
  const fileInputRef = useRef<HTMLInputElement>(null);

  const sourceLabels: Record<WallpaperSource, string> = {
    theme: gt("Theme's wallpaper"),
    custom: gt("Your video or photo"),
    window: gt("See-through window"),
    off: gt("Off", { $context: "live wallpaper turned off" }),
  };
  const seeThroughWindowSupported = supportsSeeThroughWindow();
  const showsDesktop = settings.source === "window" && seeThroughWindowSupported;
  const showsStillImage =
    settings.source === "custom" && customVideoName !== null && isCustomWallpaperImage();
  const strengthRatio =
    (settings.strength - MIN_WALLPAPER_STRENGTH) /
    (MAX_WALLPAPER_STRENGTH - MIN_WALLPAPER_STRENGTH);
  const strengthSliderStyle = {
    "--settings-slider-progress": `${strengthRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - strengthRatio}rem`,
  } as CSSProperties;

  const update = (patch: Partial<LiveWallpaperSettings>) =>
    setSettings((current) => ({ ...current, ...patch }));

  const chooseVideo = async (file: File) => {
    const rejection = checkCustomWallpaperFile(file);
    if (rejection === "type") {
      notifyWallpaperError(
        gt("Couldn't use that file"),
        gt("Choose an MP4 or WebM video, or a PNG, JPEG, WebP, GIF, or AVIF image."),
      );
      return;
    }
    if (rejection === "size") {
      notifyWallpaperError(gt("That file is too large"), gt("Choose a file under 500 MB."));
      return;
    }
    const saved = await setCustomWallpaper(file).then(
      () => true,
      () => false,
    );
    if (!saved) notifyWallpaperError(gt("Couldn't save the wallpaper"), gt("Try again."));
  };

  const removeVideo = async () => {
    const removed = await removeCustomWallpaper().then(
      () => true,
      () => false,
    );
    if (!removed) notifyWallpaperError(gt("Couldn't remove the wallpaper"), gt("Try again."));
  };

  const sourceDescription = showsDesktop
    ? gt(
        "Your desktop shows through the app's panels. Windows blurs it; on Linux your compositor decides, and Hyprland blurs it.",
      )
    : settings.source === "theme" && !themeHasWallpaper
      ? gt(
          "Show a looping video or a photo behind the app. This theme has none: pick Aurora, Nebula, or Daybreak above, or use your own video or photo.",
        )
      : gt("Show a looping video or a photo behind the app.");

  return (
    <SettingsSection id="live-wallpaper-section" title={gt("Live wallpaper")}>
      <SettingsRow
        {...searchableSetting("live-wallpaper")}
        devicePreference
        description={sourceDescription}
        resetAction={
          settings.source !== DEFAULT_LIVE_WALLPAPER_SETTINGS.source ? (
            <SettingResetButton
              ariaLabel={gt("Reset live wallpaper to default")}
              onClick={() => update({ source: DEFAULT_LIVE_WALLPAPER_SETTINGS.source })}
            />
          ) : null
        }
        control={
          <div className="w-full sm:w-44">
            <Select
              value={settings.source}
              onValueChange={(value) => {
                if (value === "custom" && customVideoName === null) {
                  fileInputRef.current?.click();
                  return;
                }
                if (
                  value === "theme" ||
                  value === "custom" ||
                  value === "off" ||
                  (value === "window" && seeThroughWindowSupported)
                ) {
                  update({ source: value });
                }
              }}
            >
              <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt("Live wallpaper")}>
                <SelectValue>{sourceLabels[settings.source]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="theme">{gt("Theme's wallpaper (default)")}</SelectItem>
                <SelectItem value="custom">{sourceLabels.custom}</SelectItem>
                {seeThroughWindowSupported ? (
                  <SelectItem value="window">{sourceLabels.window}</SelectItem>
                ) : null}
                <SelectItem value="off">{sourceLabels.off}</SelectItem>
              </SelectPopup>
            </Select>
          </div>
        }
      />

      <SettingsRow
        {...searchableSetting("live-wallpaper-video")}
        devicePreference
        description={
          customVideoName === null
            ? gt("Choose a video or photo from this computer. It stays on this device.")
            : customVideoName
        }
        control={
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept={CUSTOM_WALLPAPER_TYPES.join(",")}
              hidden
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void chooseVideo(file);
              }}
            />
            {customVideoName === null ? null : (
              <Button size="sm" variant="ghost" onClick={() => void removeVideo()}>
                {gt("Remove")}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => fileInputRef.current?.click()}>
              {customVideoName === null ? gt("Choose file…") : gt("Replace…")}
            </Button>
          </div>
        }
      />

      <SettingsRow
        {...searchableSetting("live-wallpaper-strength")}
        devicePreference
        description={
          showsDesktop
            ? gt("Higher values let more of your desktop show through the app's panels.")
            : gt("Higher values let more of the wallpaper show through the app's panels.")
        }
        resetAction={
          settings.strength !== DEFAULT_LIVE_WALLPAPER_SETTINGS.strength ? (
            <SettingResetButton
              ariaLabel={gt("Reset wallpaper visibility to default")}
              onClick={() => update({ strength: DEFAULT_LIVE_WALLPAPER_SETTINGS.strength })}
            />
          ) : null
        }
        control={
          <div className="flex w-full items-center gap-3 sm:w-52">
            <output
              className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
              htmlFor="wallpaper-strength"
            >
              {settings.strength}%
            </output>
            <input
              aria-label={gt("Wallpaper visibility")}
              className="settings-slider min-w-0 flex-1"
              id="wallpaper-strength"
              max={MAX_WALLPAPER_STRENGTH}
              min={MIN_WALLPAPER_STRENGTH}
              onChange={(event) => {
                const strength = Number(event.currentTarget.value);
                if (
                  Number.isInteger(strength) &&
                  strength >= MIN_WALLPAPER_STRENGTH &&
                  strength <= MAX_WALLPAPER_STRENGTH
                ) {
                  update({ strength });
                }
              }}
              step={5}
              style={strengthSliderStyle}
              type="range"
              value={settings.strength}
            />
          </div>
        }
      />

      {settings.source === "off" ? null : (
        <SettingsRow
          {...searchableSetting("live-wallpaper-agents")}
          devicePreference
          description={gt(
            "Dim the wallpaper while every agent is idle, glow while one works, and pulse once when one needs you or fails.",
          )}
          control={
            <Switch
              checked={settings.reactToAgents !== false}
              onCheckedChange={(checked) => update({ reactToAgents: Boolean(checked) })}
              aria-label={gt("React to agents")}
            />
          }
        />
      )}

      {showsDesktop || showsStillImage ? null : (
        <SettingsRow
          {...searchableSetting("live-wallpaper-pause")}
          devicePreference
          description={gt(
            "Freeze the wallpaper while you use another app, to save battery and GPU. It always pauses when the window is hidden.",
          )}
          control={
            <Switch
              checked={settings.pauseWhenUnfocused}
              onCheckedChange={(checked) => update({ pauseWhenUnfocused: Boolean(checked) })}
              aria-label={gt("Pause wallpaper when unfocused")}
            />
          }
        />
      )}
    </SettingsSection>
  );
}
