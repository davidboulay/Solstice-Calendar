import type { CalendarEvent, Recurrence } from "@/lib/cal-events"
import { computeEventDateInfo, type EventTime } from "@/lib/event-time"

interface DraftEvent {
  summary: string
  description: string | null
  start: EventTime
  end: EventTime
  calendarId: string | null
  location: string | null
  recurrence: Recurrence | null
  attendees?: CalendarEvent["attendees"]
}

/** Gray shown for a draft that hasn't been assigned to a calendar yet, so the
 * temporary slot reads as "pick a calendar" rather than borrowing the default
 * calendar's color. */
const UNASSIGNED_DRAFT_COLOR = "var(--muted-foreground)"

export function draftToCalendarEvent(draft: DraftEvent): CalendarEvent | null {
  // A draft with no calendar still previews on the grid, but neutral/gray until
  // the user chooses one (its calendar_slug is "" so no real calendar matches).
  const unassigned = draft.calendarId == null
  return {
    id: "",
    recurring_event_id: null,
    summary: draft.summary,
    description: draft.description,
    location: draft.location,
    start: draft.start,
    end: draft.end,
    dateInfo: computeEventDateInfo(draft.start, draft.end),
    status: "confirmed",
    recurrence: draft.recurrence,
    master_recurrence: null,
    reminders: [],
    organizer: null,
    attendees: draft.attendees ?? [],
    conference_url: null,
    // A draft you're creating is yours: you are its organizer.
    guests_can_modify: true,
    guests_can_invite_others: true,
    moved_occurrence: false,
    busy: true,
    visibility: "default",
    calendar_slug: draft.calendarId ?? "",
    color: unassigned ? UNASSIGNED_DRAFT_COLOR : null,
    updated: null,
  }
}
