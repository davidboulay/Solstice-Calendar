import type { Calendar } from "@/lib/cal-source"

const DEFAULT_CALENDAR_COLOR = "var(--primary)"

export const getCalendarColor = (calendar: Calendar | undefined) => {
  return calendar?.color ?? DEFAULT_CALENDAR_COLOR
}

/**
 * The Solstice calendar palette: seven tuned hues, one per calendar. Any
 * provider color is quantized to its nearest hue, so the sidebar chips and the
 * tiles' 3px accent bars always come from this family — fills and text pairs
 * are *generated* from the hue by getEventBlockColors(), never hard-coded.
 */
export const SOLSTICE_CALENDAR_HUES = [
  "#7c5fa8", // purple
  "#4b72b5", // blue
  "#9a4b4b", // maroon
  "#4c8055", // green
  "#2f7a70", // teal
  "#93803a", // olive
  "#5a61a8", // indigo
] as const

type Rgb = { r: number; g: number; b: number }

function parseHex(color: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim())
  if (!m) return null
  const n = parseInt(m[1], 16)
  return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff }
}

function hueSat({ r, g, b }: Rgb): { h: number; s: number } {
  const max = Math.max(r, g, b) / 255
  const min = Math.min(r, g, b) / 255
  const d = max - min
  let h = 0
  if (d > 0) {
    const rn = r / 255
    const gn = g / 255
    const bn = b / 255
    if (max === rn) h = ((gn - bn) / d) % 6
    else if (max === gn) h = (bn - rn) / d + 2
    else h = (rn - gn) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  const s = max === 0 ? 0 : d / max
  return { h, s }
}

const PALETTE_HS = SOLSTICE_CALENDAR_HUES.map((hex) => ({
  hex,
  ...hueSat(parseHex(hex)!),
}))

/**
 * Map any calendar/event color onto the nearest Solstice hue (by hue angle,
 * with saturation as the tie-breaker). Near-gray inputs and non-hex values
 * (CSS vars) pass through unchanged.
 */
export function solsticeCalendarColor(color: string): string {
  const rgb = parseHex(color)
  if (!rgb) return color
  const { h, s } = hueSat(rgb)
  if (s < 0.08) return color // grays have no meaningful hue to match
  let best = PALETTE_HS[0]
  let bestScore = Number.POSITIVE_INFINITY
  for (const p of PALETTE_HS) {
    const dh = Math.min(Math.abs(p.h - h), 360 - Math.abs(p.h - h))
    const score = dh + Math.abs(p.s - s) * 20
    if (score < bestScore) {
      bestScore = score
      best = p
    }
  }
  // A touch more chroma than the raw palette so chips and bars read vivid
  // without falling back into provider-neon territory.
  return `oklch(from ${best.hex} l calc(c * 1.15) h)`
}
