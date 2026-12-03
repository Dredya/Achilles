// @effect-diagnostics nodeBuiltinImport:off - reads beside the theme watcher's guarded sync reader.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  OMARCHY_THEME_ID,
  type EnvironmentTheme,
  type EnvironmentThemeFile,
} from "@t3tools/contracts";

/** `omarchy theme set` swaps this folder's `theme` directory and rewrites `theme.name`. */
export const omarchyCurrentDir = (): string =>
  NodePath.join(NodeOS.homedir(), ".config", "omarchy", "current");

const COLOR_LINE =
  /^\s*([a-z][a-z0-9_]*)\s*=\s*["'](#[0-9a-fA-F]{6}|#[0-9a-fA-F]{3})["']\s*(?:#.*)?$/;

function parseOmarchyColors(toml: string): ReadonlyMap<string, string> {
  const colors = new Map<string, string>();
  for (const line of toml.split(/\r?\n/)) {
    const match = COLOR_LINE.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) colors.set(match[1], match[2]);
  }
  return colors;
}

function channelsOf(hex: string): ReadonlyArray<number> {
  const digits =
    hex.length === 4 ? Array.from(hex.slice(1), (digit) => digit + digit).join("") : hex.slice(1);
  return [0, 2, 4].map((start) => Number.parseInt(digits.slice(start, start + 2), 16));
}

function luminance(hex: string): number {
  const [red = 0, green = 0, blue = 0] = channelsOf(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(first: string, second: string): number {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return ((lighter ?? 0) + 0.05) / ((darker ?? 0) + 0.05);
}

function mixColors(from: string, to: string, amount: number): string {
  const target = channelsOf(to);
  const mixed = channelsOf(from).map((channel, index) =>
    Math.round(channel + ((target[index] ?? channel) - channel) * amount),
  );
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

/** Turns Omarchy's `colors.toml` palette into a theme, or null when it lacks a background. */
export function omarchyThemeFile(
  colorsToml: string,
  themeName: string | null,
): EnvironmentThemeFile | null {
  const colors = parseOmarchyColors(colorsToml);
  const background = colors.get("background");
  const accent = colors.get("accent") ?? colors.get("color4");
  if (background === undefined || accent === undefined) return null;
  const foreground = colors.get("foreground");
  const appearance = luminance(background) > 0.18 ? "light" : "dark";
  const extreme = appearance === "light" ? "#000000" : "#ffffff";
  const ink = foreground ?? extreme;
  const roles: Record<string, string | undefined> = {
    text: foreground,
    // The generated palette tints buttons a different hue; Omarchy's accent is the button color.
    messageAction: accent,
    messageActionForeground:
      contrast(accent, background) >= contrast(accent, ink) ? background : ink,
    messageActionHover: mixColors(accent, extreme, 0.12),
    terminalBackground: background,
    terminalForeground: foreground,
    terminalCursor: colors.get("cursor"),
    terminalSelection: colors.get("selection_background"),
    error: colors.get("color1"),
    warning: colors.get("color3"),
  };
  const label = (themeName ?? "")
    .trim()
    .split(/[-_\s]+/)
    .filter((word) => word.length > 0)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(" ");
  return {
    name: (label.length > 0 ? `Omarchy (${label})` : "Omarchy").slice(0, 48),
    appearance,
    canvas: background,
    accent,
    colors: Object.fromEntries(
      Object.entries(roles).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ),
  };
}

/** The theme Omarchy currently shows, or null where Omarchy is not installed. */
export function readOmarchyTheme(
  readFile: (filePath: string, maxBytes: number) => string | null,
): EnvironmentTheme | null {
  const directory = omarchyCurrentDir();
  const colorsToml = readFile(NodePath.join(directory, "theme", "colors.toml"), 64 * 1024);
  if (colorsToml === null) return null;
  const file = omarchyThemeFile(colorsToml, readFile(NodePath.join(directory, "theme.name"), 1024));
  return file === null ? null : { id: OMARCHY_THEME_ID, ...file };
}
