import type { Calendar } from "@/lib/cal-source"

/** A Google meeting room: its id ends in @resource.calendar.google.com. */
export const isRoomCalendar = (c: Calendar) => c.slug.endsWith("@resource.calendar.google.com")

/**
 * Where a calendar ranks, the same everywhere calendars are listed (the
 * sidebar, the calendar pickers): 0 = the user's own (the Google primary, or
 * any iCloud, Outlook or local calendar), 1 = shared calendars the account
 * owns, 2 = meeting rooms, 3 = subscriptions it doesn't own (holidays, imports).
 * Bands 0–2 are the sidebar's "My calendars"; band 3 is "Other calendars".
 */
export function calendarBand(c: Calendar): 0 | 1 | 2 | 3 {
  if (c.is_owner === false) return 3
  if (isRoomCalendar(c)) return 2
  return c.provider !== "google" || c.is_primary === true ? 0 : 1
}

/** Sorted by band. The sort is stable, so the user's own order (sidebar drag)
 * holds inside each band. */
export const byCalendarPriority = (cals: Calendar[]) =>
  [...cals].sort((a, b) => calendarBand(a) - calendarBand(b))
