import type { BusyBlock, PersonAvailability } from "@/rpc/bindings"

/** A candidate slot, and how sure we are about it. */
export interface Slot {
  startMs: number
  endMs: number
  /** People we could see who are busy for part of it. Zero is the good case. */
  clashes: number
}

/** Minutes → ms, for readable arithmetic below. */
const MIN = 60_000

/**
 * Times when everyone *we can see* is free.
 *
 * The qualifier is the whole point: free/busy only answers for people who share
 * it with you, and Google reports someone you can't see as an empty busy list
 * with an `errors` entry beside it. Counting those as free would suggest times
 * nobody has actually checked, so they're excluded from the arithmetic and the
 * caller says out loud how many were left out.
 */
export function suggestSlots(
  people: PersonAvailability[],
  opts: {
    /** Window to search, usually the event's own day. */
    fromMs: number
    toMs: number
    /** How long the meeting needs to be. */
    durationMs: number
    /** Slots start on this boundary — nobody wants a 14:07 meeting. */
    stepMs?: number
    max?: number
  },
): Slot[] {
  const { fromMs, toMs, durationMs } = opts
  const step = opts.stepMs ?? 15 * MIN
  const max = opts.max ?? 3
  if (durationMs <= 0 || toMs - fromMs < durationMs) return []

  const busy = people.filter((p) => p.visible).flatMap((p) => p.busy)
  const slots: Slot[] = []

  // Walk the window on the step boundary. A day at 15-minute steps is ~96
  // candidates against a handful of blocks — small enough to keep simple.
  const firstStart = Math.ceil(fromMs / step) * step
  for (let start = firstStart; start + durationMs <= toMs; start += step) {
    const end = start + durationMs
    const clashes = busy.filter((b) => overlaps(start, end, b)).length
    if (clashes === 0) slots.push({ startMs: start, endMs: end, clashes })
    if (slots.length >= max) break
  }
  return slots
}

/** Half-open overlap: a block ending exactly when the slot starts is fine. */
function overlaps(startMs: number, endMs: number, block: BusyBlock): boolean {
  return startMs < block.end_ms && endMs > block.start_ms
}

/**
 * A person's busy blocks as fractions of the day's window, for drawing a strip.
 * Clipped to the window and merged where they touch, so overlapping meetings
 * don't stack into a darker band.
 */
export function busySegments(
  busy: BusyBlock[],
  fromMs: number,
  toMs: number,
): { left: number; width: number }[] {
  const span = toMs - fromMs
  if (span <= 0) return []

  const clipped = busy
    .map((b) => ({
      start: Math.max(b.start_ms, fromMs),
      end: Math.min(b.end_ms, toMs),
    }))
    .filter((b) => b.end > b.start)
    .sort((a, b) => a.start - b.start)

  const merged: { start: number; end: number }[] = []
  for (const block of clipped) {
    const last = merged[merged.length - 1]
    if (last && block.start <= last.end) {
      last.end = Math.max(last.end, block.end)
    } else {
      merged.push({ ...block })
    }
  }

  return merged.map((b) => ({
    left: ((b.start - fromMs) / span) * 100,
    width: ((b.end - b.start) / span) * 100,
  }))
}
