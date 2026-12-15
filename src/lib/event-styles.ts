import type { CSSProperties } from "react"

import { solsticeCalendarColor } from "@/lib/calendar-styles"
import { cn } from "@/lib/utils"

// Hover/highlight change nothing but the cursor (a click opens details); the
// param stays because the colours fn still keys off highlight state.
export function getEventBlockClasses(_highlighted: boolean, isDeclined: boolean) {
  return cn("text-xs cursor-pointer", isDeclined && "line-through")
}

interface EventBlockColors {
  borderColor: string
  textColor: string
  backgroundColor: string
}

export function getEventBlockColors({
  calendarColor,
  eventColor,
  highlighted,
  isDashed,
  isDraft = false,
}: {
  calendarColor: string | null
  eventColor: string | null
  highlighted?: boolean
  isDashed?: boolean
  isDraft?: boolean
}): EventBlockColors {
  // One hue per calendar (the Solstice palette); the fill and text pairs are
  // generated from it, mixed into --event-surface for the fill and --event-ink
  // for the text. Those two are the same in every theme (Solstice's values),
  // so the theme never tints a tile; only light and dark differ.
  const bar = solsticeCalendarColor(eventColor ?? calendarColor ?? "var(--primary)")
  // Fills/text mix from a chroma-boosted copy of the bar hue — more saturation
  // at the same lightness (the bar/chip itself stays the exact palette value).
  const hue = `oklch(from ${bar} l calc(c * 1.35) h)`
  const borderColor = bar

  if (isDraft) {
    return {
      borderColor,
      textColor: `color-mix(in oklab, ${hue} 60%, var(--event-ink))`,
      backgroundColor: `color-mix(in oklab, ${hue} 19%, var(--event-surface))`,
    }
  }

  if (isDashed) {
    return {
      borderColor,
      textColor: `color-mix(in oklab, ${hue} 50%, var(--event-ink))`,
      backgroundColor: "transparent",
    }
  }

  // The open or selected event fills solid in its calendar colour, darkened a
  // touch so white text clears 4.5:1 even for the lighter hues (Wheat, Sage).
  if (highlighted) {
    return {
      borderColor,
      textColor: "#ffffff",
      backgroundColor: `color-mix(in oklab, ${bar} 82%, black)`,
    }
  }

  return {
    borderColor,
    textColor: `color-mix(in oklab, ${hue} 52%, var(--event-ink))`,
    backgroundColor: `color-mix(in oklab, ${hue} 22%, var(--event-surface))`,
  }
}

export function getEventBlockStyle({
  calendarColor,
  eventColor,
  highlighted,
  isDashed,
  isDraft,
  isDeclined,
  isPending,
  organizerDeclined,
}: {
  calendarColor: string | null
  eventColor: string | null
  highlighted?: boolean
  isDashed?: boolean
  isDraft?: boolean
  /** You (or all guests) declined: keep the normal fill but fade it, and strike
   * the title (the line-through comes from getEventBlockClasses) so it reads as
   * "not going" while staying legible. */
  isDeclined?: boolean
  /** No reply yet (needs-action): zebra/striped overlay so it stands out as
   * "awaiting your response". */
  isPending?: boolean
  /** The organizer backed out: outline only (no fill) + a warning glyph, so the
   * at-risk meeting reads differently from a confirmed one. */
  organizerDeclined?: boolean
}): CSSProperties {
  const { borderColor, textColor, backgroundColor } = getEventBlockColors({
    calendarColor,
    eventColor,
    highlighted,
    isDashed,
    isDraft,
  })

  if (isDraft) {
    return {
      border: `1px dashed ${borderColor}`,
      backgroundColor,
      color: textColor,
      boxShadow: `0 0 0 2px color-mix(in srgb, ${borderColor} 25%, transparent)`,
    }
  }

  if (isDashed) {
    return {
      border: `1px dashed ${borderColor}`,
      color: textColor,
    }
  }

  // Organizer backed out: no fill, just an outline in the calendar color (plus a
  // ⚠️ glyph the block adds), so the at-risk meeting reads differently from a
  // live one. Not struck through.
  if (organizerDeclined) {
    return {
      backgroundColor: "transparent",
      color: textColor,
      border: `1px solid ${borderColor}`,
    }
  }

  // You (or all guests) declined: keep the normal fill but fade it; the
  // strikethrough (from getEventBlockClasses) conveys "not going".
  if (isDeclined) {
    return {
      backgroundColor,
      color: textColor,
      opacity: 0.5,
    }
  }

  // No reply yet (needs-action): keep the normal fill but lay a zebra/striped
  // pattern over it so it stands out as awaiting a response.
  if (isPending) {
    // Awaiting a response: neutral gray fill (theme-aware) with muted text.
    // (Distinct from the multi-calendar zebra.)
    // Tiles have no side bar any more, so the calendar shows as a dashed
    // outline in its colour instead.
    return {
      backgroundColor: "color-mix(in srgb, var(--event-ink) 6%, var(--event-surface))",
      color: "var(--muted-foreground)",
      border: `1px dashed ${borderColor}`,
    }
  }

  return {
    backgroundColor,
    color: textColor,
  }
}
