import { RRule, RRuleSet, rrulestr } from "rrule"

import type { Recurrence } from "./cal-events"
import { addDays, fromDate, getLocalTzid, toInteropDate, type EventTime } from "./event-time"

/**
 * Parse an RRULE string and create an RRule with the correct dtstart.
 *
 * rrulestr() has a bug where it initializes BY* fields to the current date/time
 * when they're not in the RRULE string. We only extract the recurrence-defining
 * fields and let dtstart control the actual occurrence dates.
 */
export function createRRuleWithDtstart(rruleString: string, dtstart: Date): RRule {
  const parsed = rrulestr(rruleString)

  return new RRule({
    freq: parsed.options.freq,
    interval: parsed.options.interval,
    count: parsed.options.count,
    until: parsed.options.until,
    wkst: parsed.options.wkst,
    byweekday: rruleString.includes("BYDAY") ? parsed.options.byweekday : undefined,
    bymonth: rruleString.includes("BYMONTH") ? parsed.options.bymonth : undefined,
    bymonthday: rruleString.includes("BYMONTHDAY") ? parsed.options.bymonthday : undefined,
    byhour: rruleString.includes("BYHOUR") ? parsed.options.byhour : undefined,
    byminute: rruleString.includes("BYMINUTE") ? parsed.options.byminute : undefined,
    dtstart,
  })
}

/**
 * Convert a Recurrence object into an RRuleSet.
 * rrule.js works with JS Date; we project EventTime to an interop Date for
 * the bridge.
 */
export function recurrenceToRRuleSet(recurrence: Recurrence): RRuleSet {
  const rruleSet = new RRuleSet()
  rruleSet.rrule(rrulestr(recurrence.rrule) as RRule)
  for (const exdate of recurrence.exdates) {
    rruleSet.exdate(toInteropDate(exdate))
  }
  return rruleSet
}

/**
 * Strip the "RRULE:" prefix that rrule.js adds, since the backend
 * expects just the value (e.g. "FREQ=WEEKLY;BYDAY=MO").
 */
function stripRRulePrefix(s: string): string {
  return s.replace(/^RRULE:/i, "")
}

/**
 * Convert an RRule or RRuleSet back to a Recurrence object.
 * Exdates from rrule.js are JS Dates; we wrap them as zoned EventTime in
 * the viewer's local zone.
 */
export function rruleToRecurrence(rrule: RRule | RRuleSet | null): Recurrence | null {
  if (!rrule) return null

  if (rrule instanceof RRuleSet) {
    const rrules = rrule.rrules()
    if (rrules.length === 0) return null

    const tzid = getLocalTzid()
    return {
      rrule: stripRRulePrefix(rrules[0].toString()),
      exdates: rrule.exdates().map((d) => fromDate(d, tzid)),
    }
  }

  return {
    rrule: stripRRulePrefix(rrule.toString()),
    exdates: [],
  }
}

/**
 * Keep an event's start synchronized with its recurrence rule.
 *
 * RFC 5545 makes DTSTART part of the recurrence set whether or not it matches
 * the rule, so an event starting Wed the 29th with "monthly on the first
 * Monday" legitimately yields the 29th *plus* every first Monday — Google
 * creates that orphan occurrence, and it's never what the user meant. This
 * shifts the event (start and end together, preserving time of day and
 * duration) onto the first date the rule actually matches.
 *
 * Returns the input unchanged when the start already matches, when there's no
 * recurrence, or when the rule can't be evaluated.
 */
export function alignStartToRecurrence(
  start: EventTime,
  end: EventTime,
  recurrence: RRule | RRuleSet | null,
): { start: EventTime; end: EventTime } {
  if (!recurrence) return { start, end }
  try {
    // Take the pattern-defining options and re-anchor them on this event, so
    // the first match is computed relative to the user's chosen start rather
    // than rrule.js's implicit "now" dtstart.
    const base = recurrence instanceof RRuleSet ? recurrence.rrules()[0] : recurrence
    if (!base) return { start, end }
    const startDate = toInteropDate(start)
    const anchored = new RRule({ ...base.origOptions, dtstart: startDate })
    // inc: true → returns startDate itself when it satisfies the rule.
    const first = anchored.after(startDate, true)
    if (!first) return { start, end }
    const dayDelta = Math.round(
      (Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate()) -
        Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate())) /
        86_400_000,
    )
    if (dayDelta === 0) return { start, end }
    return { start: addDays(start, dayDelta), end: addDays(end, dayDelta) }
  } catch {
    return { start, end }
  }
}
