// The Solstice palettes. The user picks a palette (Solstice, Slate, Pine) and a
// mode (Light / Dark / System) in Settings → Appearance; "System" follows the
// OS dark-mode setting live. Each palette has a Day and a Night theme file.

export type Appearance = "light" | "dark" | "system"
export type ResolvedAppearance = "light" | "dark"

export const PALETTES = ["solstice", "slate", "pine"] as const
export type Palette = (typeof PALETTES)[number]

export type ThemeId = `${Palette}-${"day" | "night"}`

export const PALETTE_LABEL: Record<Palette, string> = {
  solstice: "Solstice",
  slate: "Slate",
  pine: "Pine",
}

/** The data-theme value for a palette in a resolved appearance. */
export function themeId(palette: Palette, resolved: ResolvedAppearance): ThemeId {
  return `${palette}-${resolved === "dark" ? "night" : "day"}`
}

/** Flash-prevention backgrounds (mirrored by the inline script in index.html). */
export const THEME_BACKGROUND: Record<ThemeId, string> = {
  "solstice-day": "#f6f4f1",
  "solstice-night": "#25211d",
  "slate-day": "#f4f6f9",
  "slate-night": "#161b22",
  "pine-day": "#f3f6f3",
  "pine-night": "#141c18",
}
