import { describe, expect, it } from "vitest"

import type { BusyBlock, PersonAvailability } from "@/rpc/bindings"

import { busySegments, suggestSlots } from "./availability"

/** 2026-08-20, as a day of local-free UTC millis. */
const DAY = Date.UTC(2026, 7, 20)
const at = (hour: number, min = 0) => DAY + hour * 3_600_000 + min * 60_000

/** A busy block with only the fields this arithmetic looks at. */
const block = (startMs: number, endMs: number): BusyBlock => ({
  start_ms: startMs,
  end_ms: endMs,
  title: null,
  location: null,
  description: null,
  organizer: null,
  html_link: null,
})

const person = (email: string, busy: [number, number][], visible = true): PersonAvailability => ({
  email,
  visible,
  busy: busy.map(([s, e]) => block(s, e)),
})

const WINDOW = { fromMs: at(9), toMs: at(18), durationMs: 60 * 60_000 }

describe("suggestSlots", () => {
  it("finds the first hour nobody visible is busy", () => {
    const people = [
      person("a@x.com", [
        [at(9), at(10)],
        [at(11), at(12)],
      ]),
      person("b@x.com", [[at(10), at(10, 30)]]),
    ]
    const [first] = suggestSlots(people, WINDOW)
    // 09:00 and 10:00 are taken, 10:30 doesn't clear b until 10:30 — so 12:00.
    expect(first.startMs).toBe(at(12))
    expect(first.clashes).toBe(0)
  })

  it("ignores people whose calendar we can't see", () => {
    // The trap: an invisible person arrives with busy: [] and must not be read
    // as free, nor block anything — they're simply not part of the arithmetic.
    const invisible = person("outsider@gmail.com", [], false)
    const withOne = suggestSlots([person("a@x.com", [[at(9), at(10)]]), invisible], WINDOW)
    const alone = suggestSlots([person("a@x.com", [[at(9), at(10)]])], WINDOW)
    expect(withOne.map((s) => s.startMs)).toEqual(alone.map((s) => s.startMs))
    expect(withOne[0].startMs).toBe(at(10))
  })

  it("starts slots on the step boundary, not at an odd minute", () => {
    const people = [person("a@x.com", [[at(9), at(10, 7)]])]
    const [first] = suggestSlots(people, WINDOW)
    expect(first.startMs).toBe(at(10, 15))
  })

  it("treats back-to-back as free — a block ending when the slot starts is fine", () => {
    const people = [person("a@x.com", [[at(8), at(9)]])]
    const [first] = suggestSlots(people, WINDOW)
    expect(first.startMs).toBe(at(9))
  })

  it("returns nothing when the window can't hold the meeting", () => {
    expect(suggestSlots([], { fromMs: at(9), toMs: at(9, 30), durationMs: 60 * 60_000 })).toEqual(
      [],
    )
    expect(suggestSlots([], { ...WINDOW, durationMs: 0 })).toEqual([])
  })

  it("stops at max", () => {
    expect(suggestSlots([], { ...WINDOW, max: 2 })).toHaveLength(2)
  })
})

describe("busySegments", () => {
  it("places a block as a percentage of the window", () => {
    const [seg] = busySegments([block(at(12), at(13))], at(9), at(18))
    // 12:00 is a third of the way through 09:00–18:00; an hour is 1/9th of it.
    expect(seg.left).toBeCloseTo(33.33, 1)
    expect(seg.width).toBeCloseTo(11.11, 1)
  })

  it("clips to the window instead of overflowing the strip", () => {
    const [seg] = busySegments([block(at(6), at(10))], at(9), at(18))
    expect(seg.left).toBe(0)
    expect(seg.width).toBeCloseTo(11.11, 1)
  })

  it("merges overlapping blocks so they don't stack into a darker band", () => {
    const segs = busySegments(
      [block(at(10), at(12)), block(at(11), at(13)), block(at(13), at(14))],
      at(9),
      at(18),
    )
    expect(segs).toHaveLength(1)
    expect(segs[0].width).toBeCloseTo((4 / 9) * 100, 1)
  })

  it("drops blocks entirely outside the window", () => {
    expect(busySegments([block(at(19), at(20))], at(9), at(18))).toEqual([])
  })
})
