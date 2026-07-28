import { RRule } from "rrule"
import { describe, expect, it } from "vitest"

import { fromDate } from "@/lib/event-time"
import { alignStartToRecurrence } from "@/lib/rrule-utils"

const TZ = "Europe/Paris"

/** A timed EventTime at the given local wallclock. */
function at(wallclock: string) {
  return fromDate(new Date(`${wallclock}Z`), TZ)
}

describe("alignStartToRecurrence", () => {
  it("moves an unsynchronized start onto the rule's first occurrence", () => {
    // Wed 29 July 2026 with "monthly on the first Monday": RFC 5545 keeps
    // DTSTART in the recurrence set, so leaving the 29th would create an
    // orphan event there. First Monday after the 29th is 3 August 2026.
    const start = at("2026-07-29T09:00:00")
    const end = at("2026-07-29T10:00:00")
    const rule = new RRule({ freq: RRule.MONTHLY, byweekday: [RRule.MO.nth(1)] })

    const aligned = alignStartToRecurrence(start, end, rule)

    expect(aligned.start).not.toEqual(start)
    // Moved to the first Monday of the next month…
    expect(JSON.stringify(aligned.start)).toContain("2026-08-03")
    expect(JSON.stringify(aligned.end)).toContain("2026-08-03")
    // …keeping the original wallclock time of day, and the duration.
    const timeOf = (v: unknown) => JSON.stringify(v).match(/T(\d\d:\d\d)/)?.[1]
    expect(timeOf(aligned.start)).toBe(timeOf(start))
    expect(timeOf(aligned.end)).toBe(timeOf(end))
  })

  it("leaves a start that already matches the rule untouched", () => {
    // Mon 3 August 2026 IS the first Monday — nothing to move.
    const start = at("2026-08-03T09:00:00")
    const end = at("2026-08-03T10:00:00")
    const rule = new RRule({ freq: RRule.MONTHLY, byweekday: [RRule.MO.nth(1)] })

    const aligned = alignStartToRecurrence(start, end, rule)

    expect(aligned.start).toEqual(start)
    expect(aligned.end).toEqual(end)
  })

  it("is a no-op without a recurrence", () => {
    const start = at("2026-07-29T09:00:00")
    const end = at("2026-07-29T10:00:00")
    expect(alignStartToRecurrence(start, end, null)).toEqual({ start, end })
  })

  it("leaves simple daily/weekly rules alone (any start matches)", () => {
    const start = at("2026-07-29T09:00:00")
    const end = at("2026-07-29T10:00:00")
    for (const freq of [RRule.DAILY, RRule.WEEKLY, RRule.MONTHLY, RRule.YEARLY]) {
      const aligned = alignStartToRecurrence(start, end, new RRule({ freq }))
      expect(aligned.start).toEqual(start)
    }
  })
})
