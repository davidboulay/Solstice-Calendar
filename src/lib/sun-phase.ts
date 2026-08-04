/**
 * Whether it's day or night in a time zone right now.
 *
 * By the hour on the clock there, not by the actual sun: a real sunrise needs
 * coordinates, and an IANA zone name doesn't carry any. So this is an
 * approximation, and it is wrong by an hour or two near the equinox edges and
 * further than that at high latitude in midwinter. It answers the question the
 * sidebar is asking — "is that person's day under way?" — without pretending to
 * be an almanac.
 */
export type SunPhase = "day" | "night"

/** Local hour in `tz`, as a number. */
export function hourIn(tz: string, now: Date): number {
  const h = new Intl.DateTimeFormat("en-US", {
    hour: "2-digit",
    hourCycle: "h23",
    timeZone: tz,
  }).format(now)
  return Number(h)
}

/** 07:00–18:59 counts as daytime — roughly a working day's worth of light. */
export function sunPhase(tz: string, now: Date): SunPhase {
  const hour = hourIn(tz, now)
  return hour >= 7 && hour < 19 ? "day" : "night"
}
