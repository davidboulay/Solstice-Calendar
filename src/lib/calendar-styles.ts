import type { Calendar } from "@/lib/cal-source"

const DEFAULT_CALENDAR_COLOR = "var(--primary)"

export const getCalendarColor = (calendar: Calendar | undefined) => {
  return calendar?.color ?? DEFAULT_CALENDAR_COLOR
}

/**
 * The Solstice calendar palette — twelve tuned bar hues, each the "our style"
 * voice of a Google Calendar color (design translation table):
 * Clay←Tomato, Rose←Flamingo, Ember←Tangerine, Wheat←Banana, Sage←Sage,
 * Basil←Basil, Lagoon←Peacock, Indigo←Blueberry, Iris←Lavender, Grape←Grape,
 * Graphite←Graphite, plus Cherry for leave/absence calendars.
 */
export const SOLSTICE_CALENDAR_HUES = [
  "#b0392a", // Clay ← Tomato
  "#b4635e", // Rose ← Flamingo
  "#b2632f", // Ember ← Tangerine
  "#93803a", // Wheat ← Banana
  "#6b8f5e", // Sage ← Sage
  "#4c8055", // Basil ← Basil
  "#2f7a70", // Lagoon ← Peacock
  "#4b72b5", // Indigo ← Blueberry
  "#5a61a8", // Iris ← Lavender
  "#7c5fa8", // Grape ← Grape
  "#6e645a", // Graphite ← Graphite
  "#9a4b4b", // Cherry — leave/absence
] as const

type Rgb = { r: number; g: number; b: number }

function parseHex(color: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff }
}

/** Saturation (HSV) of a color — used to let true grays pass through. */
function hueSat({ r, g, b }: Rgb): { s: number } {
  const max = Math.max(r, g, b) / 255
  const min = Math.min(r, g, b) / 255
  return { s: max === 0 ? 0 : (max - min) / max }
}

/** Google Calendar palette (calendar list + event colors) → Solstice bars.
 * Colors Google doesn't name here fall through to the normalizer below. */
const GOOGLE_TO_SOLSTICE: Record<string, string> = {
  // Direct translations from the design table
  "#d50000": "#b0392a", // Tomato → Clay
  "#e67c73": "#b4635e", // Flamingo → Rose
  "#f4511e": "#b2632f", // Tangerine → Ember
  "#f6bf26": "#93803a", // Banana → Wheat
  "#33b679": "#6b8f5e", // Sage → Sage
  "#0b8043": "#4c8055", // Basil → Basil
  "#039be5": "#2f7a70", // Peacock → Lagoon
  "#3f51b5": "#4b72b5", // Blueberry → Indigo
  "#7986cb": "#5a61a8", // Lavender → Iris
  "#8e24aa": "#7c5fa8", // Grape → Grape
  "#616161": "#6e645a", // Graphite → Graphite
  // The rest of Google's calendar palette, mapped to the nearest voice
  "#795548": "#b2632f", // Cocoa → Ember
  "#ef6c00": "#b2632f", // Pumpkin → Ember
  "#f09300": "#b2632f", // Mango → Ember
  "#009688": "#2f7a70", // Eucalyptus → Lagoon
  "#7cb342": "#6b8f5e", // Pistachio → Sage
  "#c0ca33": "#6b8f5e", // Avocado → Sage
  "#e4c441": "#93803a", // Citron → Wheat
  "#4285f4": "#4b72b5", // Cobalt → Indigo
  "#b39ddb": "#5a61a8", // Wisteria → Iris
  "#a79b8e": "#6e645a", // Birch → Graphite
  "#ad1457": "#9a4b4b", // Radicchio → Cherry
  "#d81b60": "#b4635e", // Cherry Blossom → Rose
  "#9e69af": "#7c5fa8", // Amethyst → Grape
}

/**
 * Serve every calendar color in the Solstice voice: known Google colors map
 * through the translation table; anything else keeps its own hue with
 * lightness/chroma normalized into the bar range. Near-gray inputs and CSS
 * vars pass through unchanged.
 */
export function solsticeCalendarColor(color: string): string {
  const key = color.trim().toLowerCase()
  const mapped = GOOGLE_TO_SOLSTICE[key.startsWith("#") ? key : `#${key}`]
  if (mapped) return mapped
  const rgb = parseHex(color)
  if (!rgb) return color
  const { s } = hueSat(rgb)
  if (s < 0.08) return color // grays have no meaningful hue to restyle
  return `oklch(from ${color} clamp(0.5, l, 0.62) clamp(0.06, c, 0.105) h)`
}
