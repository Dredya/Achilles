import type { ThemeAppearance } from "@t3tools/shared/themePalettes";

import auroraVideo from "./assets/aurora.mp4";
import daybreakVideo from "./assets/daybreak.mp4";
import nebulaVideo from "./assets/nebula.mp4";

type ThemeSeed = Readonly<{ canvas: string; accent: string }>;

export type WallpaperThemeSeed = Readonly<{
  id: string;
  label: string;
  appearance: ThemeAppearance;
  video: string;
  seeds: Readonly<Record<ThemeAppearance, ThemeSeed>>;
}>;

/** Built-in themes that ship a looping video. Their palettes derive from canvas and accent. */
export const WALLPAPER_THEME_SEEDS: ReadonlyArray<WallpaperThemeSeed> = [
  {
    id: "live-aurora",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- a theme name, like Grove or Ocean
    label: "Aurora",
    appearance: "dark",
    video: auroraVideo,
    seeds: {
      dark: { canvas: "#0a0f1e", accent: "#34e3b0" },
      light: { canvas: "#eef6f4", accent: "#0e9a74" },
    },
  },
  {
    id: "live-nebula",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- a theme name, like Grove or Ocean
    label: "Nebula",
    appearance: "dark",
    video: nebulaVideo,
    seeds: {
      dark: { canvas: "#0d0a1a", accent: "#a47cff" },
      light: { canvas: "#f3f0fa", accent: "#7048d8" },
    },
  },
  {
    id: "live-daybreak",
    // oxlint-disable-next-line t3code/no-untranslated-copy -- a theme name, like Grove or Ocean
    label: "Daybreak",
    appearance: "light",
    video: daybreakVideo,
    seeds: {
      light: { canvas: "#fff6ef", accent: "#ea6a35" },
      dark: { canvas: "#1d1513", accent: "#ff9a62" },
    },
  },
];

export const WALLPAPER_THEME_IDS: ReadonlyArray<string> = WALLPAPER_THEME_SEEDS.map(
  (seed) => seed.id,
);

export function themeWallpaperUrl(themeId: string | undefined): string | null {
  return WALLPAPER_THEME_SEEDS.find((seed) => seed.id === themeId)?.video ?? null;
}
