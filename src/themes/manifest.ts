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

/** Custom accent swatches (Settings → Appearance), all dark enough to carry
 * white text in Day. `null` in the setting means the palette's own accent. */
export const ACCENTS: { hex: string; label: string }[] = [
  { hex: "#b0392a", label: "Clay" },
  { hex: "#c2571a", label: "Orange" },
  { hex: "#a3711a", label: "Amber" },
  { hex: "#2e6b4f", label: "Pine" },
  { hex: "#24767a", label: "Teal" },
  { hex: "#3a6ea5", label: "Steel" },
  { hex: "#4f56c4", label: "Indigo" },
  { hex: "#7c4fb0", label: "Violet" },
  { hex: "#b03f78", label: "Rose" },
  { hex: "#5b6470", label: "Graphite" },
]

/** The `--today` value for a custom accent: as picked in Day, lifted toward
 * white in Night so it keeps its contrast on the dark surfaces. */
export function accentValue(hex: string, resolved: ResolvedAppearance): string {
  return resolved === "dark" ? `color-mix(in oklab, ${hex} 78%, white)` : hex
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
