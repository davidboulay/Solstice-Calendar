import type { Dispatch, SetStateAction } from "react"
import { toast } from "sonner"

import { eventKey, recurrenceToRpc, type CalendarEvent } from "@/lib/cal-events"
import { updateEventActiveSource } from "@/lib/cal-source"
import { toRpcEventTime } from "@/lib/event-time/rpc"
import { normalizeConferenceUrl } from "@/lib/meeting-links"

export type SyncCalendars = (slugs: string[]) => Promise<void>
export type SetCalendarEvents = Dispatch<SetStateAction<CalendarEvent[]>>

export async function updateAndSyncEvent(
  current: CalendarEvent,
  original: CalendarEvent,
  setCalendarEvents: SetCalendarEvents,
  syncCalendars: SyncCalendars,
  opts?: { createGoogleMeet?: boolean; clearRecurrence?: boolean },
): Promise<void> {
  // Match on the original identity: an edit may move the event to a different
  // calendar (new_calendar_slug), changing its eventKey from under us.
  setCalendarEvents((prev) => prev.map((e) => (eventKey(e) === eventKey(original) ? current : e)))

  try {
    await updateEventActiveSource({
      id: current.id,
      calendar_slug: original.calendar_slug,
      new_calendar_slug:
        current.calendar_slug !== original.calendar_slug ? current.calendar_slug : null,
      summary: current.summary,
      description: current.description,
      location: current.location,
      start: toRpcEventTime(current.start),
      end: toRpcEventTime(current.end),
      recurrence: current.recurrence ? recurrenceToRpc(current.recurrence) : null,
      // Explicit, because a missing `recurrence` also describes an ordinary
      // single-occurrence edit — see the engine's google_patch_body.
      clear_recurrence: !!opts?.clearRecurrence,
      // A removal, not merely "this event has no link": the engine only writes
      // the pasted-link property back when a link is actually being taken away.
      clear_conference: !!original.conference_url && !current.conference_url,
      reminders: current.reminders,
      attendees: current.attendees,
      // Absolute form, so what reaches the provider is a URI (a CalDAV
      // CONFERENCE property demands one) and not "meet.jit.si/abc".
      conference_url: normalizeConferenceUrl(current.conference_url),
      create_google_meet: !!opts?.createGoogleMeet,
      busy: current.busy,
      visibility: current.visibility,
    })
    // Sync just the affected calendar(s) — both for a move.
    await syncCalendars([original.calendar_slug, current.calendar_slug])
  } catch (err) {
    // Roll back: the optimistic pass replaced the row with `current`, so find it
    // by `current`'s key and restore the original.
    setCalendarEvents((prev) => prev.map((e) => (eventKey(e) === eventKey(current) ? original : e)))
    const message = err instanceof Error ? err.message : String(err)
    toast.error("Failed to save event", { description: message })
    console.error("update_event failed:", err)
  }
}
