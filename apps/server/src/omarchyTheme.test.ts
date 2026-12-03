import { describe, expect, it } from "vite-plus/test";

import { omarchyThemeFile } from "./omarchyTheme.ts";

// Excerpts of Omarchy's own themes/tokyo-night and themes/catppuccin-latte colors.toml.
const TOKYO_NIGHT = `accent = "#7aa2f7"
cursor = "#c0caf5"
foreground = "#a9b1d6"
background = "#1a1b26"
selection_foreground = "#c0caf5"
selection_background = "#7aa2f7"

color0 = "#32344a"
color1 = "#f7768e"
color3 = "#e0af68"
color4 = "#7aa2f7"
`;

describe("omarchyThemeFile", () => {
  it("maps a dark Omarchy palette onto theme roles", () => {
    expect(omarchyThemeFile(TOKYO_NIGHT, "tokyo-night\n")).toEqual({
      name: "Omarchy (Tokyo Night)",
      appearance: "dark",
      canvas: "#1a1b26",
      accent: "#7aa2f7",
      colors: {
        text: "#a9b1d6",
        messageAction: "#7aa2f7",
        messageActionForeground: "#1a1b26",
        messageActionHover: "#8aadf8",
        terminalBackground: "#1a1b26",
        terminalForeground: "#a9b1d6",
        terminalCursor: "#c0caf5",
        terminalSelection: "#7aa2f7",
        error: "#f7768e",
        warning: "#e0af68",
      },
    });
  });

  it("reads a light theme as light and falls back to blue for a missing accent", () => {
    const theme = omarchyThemeFile(
      `background = '#eff1f5'\nforeground = "#4c4f69"\ncolor4 = "#1e66f5" # blue\n`,
      null,
    );
    expect(theme).toMatchObject({
      name: "Omarchy",
      appearance: "light",
      canvas: "#eff1f5",
      accent: "#1e66f5",
      colors: { messageAction: "#1e66f5", messageActionForeground: "#eff1f5" },
    });
  });

  it("gives up on a palette without a background", () => {
    expect(omarchyThemeFile(`accent = "#7aa2f7"\n`, "tokyo-night")).toBeNull();
  });
});
