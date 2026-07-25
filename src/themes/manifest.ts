// The two Solstice appearances. The user picks Light / Dark / System in
// Settings → Appearance; "System" follows the OS dark-mode setting live.

export type Appearance = "light" | "dark" | "system"
export type ResolvedAppearance = "light" | "dark"

export type ThemeId = "solstice-day" | "solstice-night"

/** The data-theme value each resolved appearance maps to. */
export const APPEARANCE_THEME: Record<ResolvedAppearance, ThemeId> = {
  light: "solstice-day",
  dark: "solstice-night",
}

/** Flash-prevention backgrounds (mirrored by the inline script in index.html). */
export const THEME_BACKGROUND: Record<ThemeId, string> = {
  "solstice-day": "#f6f4f1",
  "solstice-night": "#201b14",
}
