import { ReactNode, useEffect, useRef, useState } from "react"
import { RRule, RRuleSet } from "rrule"
import { toast } from "sonner"

import { DeleteConfirmDialog } from "@/components/event-parts/DeleteConfirmDialog"
import { EventInfo } from "@/components/event-parts/EventInfo"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import { rpc } from "@/rpc"
import type { ResponseStatus } from "@/rpc/bindings"

import { useCalEvents } from "@/contexts/CalEventsContext"
import { useCalendars } from "@/contexts/CalendarStateContext"
import { useSync } from "@/contexts/SyncContext"

import { useDeleteEvent } from "@/hooks/useDeleteEvent"
import { eventKey, rpcToCalendarEvent, withDates, type CalendarEvent } from "@/lib/cal-events"
import { getEventActiveSource, rsvpActiveSource } from "@/lib/cal-source"
import {
  addMinutes,
  DEFAULT_DURATION_MINS,
  isAllDay,
  normalizeAllDayRange,
  toAllDay,
  toTimedAtStartOfDay,
} from "@/lib/event-time"
import {
  calendarSelfEmails,
  getUserResponseStatus,
  isCalendarWritable,
  isEventReadonly,
} from "@/lib/event-utils"
import { recurrenceToRRuleSet, rruleToRecurrence } from "@/lib/rrule-utils"

export const EditEvent = ({
  event,
  onRequestSave,
  children,
}: {
  event: CalendarEvent | null
  onRequestSave: (
    current: CalendarEvent,
    original: CalendarEvent,
    opts?: { createGoogleMeet?: boolean },
  ) => void
  children?: ReactNode
}) => {
  const { calendars } = useCalendars()
  const { setActiveEventKey, setCalendarEvents } = useCalEvents()
  const { syncCalendars } = useSync()

  const [dirtyEvent, setDirtyEvent] = useState<CalendarEvent | null>(null)
  const originalEventRef = useRef<CalendarEvent | null>(null)
  // "Add a Google Meet link on save" — transient (not part of the event), so
  // tracked separately and read from a ref by the save-on-close effect.
  const [createGoogleMeet, setCreateGoogleMeet] = useState(false)
  const createMeetRef = useRef(false)
  const [meetAvailable, setMeetAvailable] = useState(false)
  // Optimistic RSVP selection for the buttons. Kept separate from dirtyEvent so
  // it doesn't count as an edit (which would save on close and recreate a
  // stuck push); RSVP goes to the server on its own path.
  const [rsvpOverride, setRsvpOverride] = useState<ResponseStatus | null>(null)
  // Holds the chosen response while we ask "this event vs all events" for a
  // recurring RSVP.
  const [pendingRsvp, setPendingRsvp] = useState<ResponseStatus | null>(null)

  const { triggerDelete, deleteDialogProps } = useDeleteEvent()

  useEffect(() => {
    if (event) {
      setDirtyEvent(event)
      originalEventRef.current = event
      setRsvpOverride(null)
      setCreateGoogleMeet(false)
    }
  }, [event?.id])

  // Occurrences of a recurring series don't carry the RRULE inline, so the
  // "repeats / until" info is missing from the details. Fetch the master's
  // recurrence on open and surface it (display only — mirrored into
  // originalEventRef so it doesn't count as an edit).
  useEffect(() => {
    if (!event?.recurring_event_id || event.recurrence || event.master_recurrence) return
    let cancelled = false
    void getEventActiveSource(event.calendar_slug, event.recurring_event_id).then((masterRpc) => {
      if (cancelled || !masterRpc) return
      const master = rpcToCalendarEvent(masterRpc)
      const rec = master.recurrence ?? master.master_recurrence
      if (!rec) return
      setDirtyEvent((prev) => (prev ? { ...prev, master_recurrence: rec } : prev))
      if (originalEventRef.current) {
        originalEventRef.current = { ...originalEventRef.current, master_recurrence: rec }
      }
    })
    return () => {
      cancelled = true
    }
  }, [
    event?.id,
    event?.recurring_event_id,
    event?.recurrence,
    event?.master_recurrence,
    event?.calendar_slug,
  ])

  useEffect(() => {
    createMeetRef.current = createGoogleMeet
  }, [createGoogleMeet])

  useEffect(() => {
    void (async () => {
      try {
        const [accts, status] = await Promise.all([
          rpc.engine.list_accounts(),
          rpc.google.meet_status(),
        ])
        setMeetAvailable(status.meet_enabled && accts.some((a) => a.provider === "google"))
      } catch {
        setMeetAvailable(false)
      }
    })()
  }, [])

  // Delete key shortcut: open delete dialog when no field is focused
  useEffect(() => {
    if (!dirtyEvent) return
    // Deleting is allowed whenever the calendar is writable (even for invites
    // you don't organize) — not tied to the content-readonly check.
    if (!isCalendarWritable(dirtyEvent, calendars)) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Delete" && e.key !== "Backspace") return
      if (deleteDialogProps.open) return

      const active = document.activeElement
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return
      }

      e.preventDefault()
      triggerDelete(dirtyEvent)
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [dirtyEvent, calendars, deleteDialogProps.open, triggerDelete])

  // Keep refs so the unmount cleanup always has the latest values
  const dirtyEventRef = useRef<CalendarEvent | null>(null)
  const onRequestSaveRef = useRef(onRequestSave)

  useEffect(() => {
    dirtyEventRef.current = dirtyEvent
  }, [dirtyEvent])

  useEffect(() => {
    onRequestSaveRef.current = onRequestSave
  })

  // Save only when the popover/sheet closes (component unmounts)
  useEffect(() => {
    return () => {
      const current = dirtyEventRef.current
      const original = originalEventRef.current
      if (!current || !original) return
      const wantMeet = createMeetRef.current
      // Save when something changed, OR when the only change is "add a Meet
      // link" (which lives outside the event object).
      if (!wantMeet && JSON.stringify(current) === JSON.stringify(original)) return

      onRequestSaveRef.current(current, original, { createGoogleMeet: wantMeet })
    }
  }, [])

  const handleRecurrenceChange = (rrule: RRule | RRuleSet | null) => {
    if (!dirtyEvent) return
    setDirtyEvent({ ...dirtyEvent, recurrence: rruleToRecurrence(rrule) })
  }

  const handleReminderAdd = (mins: number) => {
    if (!dirtyEvent) return
    if (dirtyEvent.reminders.includes(mins)) return

    setDirtyEvent({ ...dirtyEvent, reminders: [...dirtyEvent.reminders, mins] })
  }

  const handleReminderRemove = (mins: number) => {
    if (!dirtyEvent) return

    setDirtyEvent({ ...dirtyEvent, reminders: dirtyEvent.reminders.filter((m) => m !== mins) })
  }

  if (!dirtyEvent) return null

  const { summary, description, start, end, location, calendar_slug, recurrence } = dirtyEvent
  const all_day = isAllDay(start)

  const effectiveRecurrence = recurrence ?? dirtyEvent.master_recurrence
  const recurrenceRRule = effectiveRecurrence ? recurrenceToRRuleSet(effectiveRecurrence) : null
  const calendar = calendars.find((c) => c.slug === calendar_slug)

  const baseResponseStatus = getUserResponseStatus(dirtyEvent, calendars)
  // Show the optimistic selection if the user just RSVP'd, else the real status.
  const userResponseStatus = rsvpOverride ?? baseResponseStatus
  const isAttendee = baseResponseStatus !== null
  const isPendingInvite = userResponseStatus === "needs-action"
  const isReadonly = isEventReadonly(dirtyEvent, calendars)

  // Recurring events ask whether to respond to just this occurrence or the
  // whole series (like Google); single events respond directly.
  const handleRsvp = (response: ResponseStatus) => {
    if (!dirtyEvent) return
    if (dirtyEvent.recurring_event_id !== null) {
      setPendingRsvp(response)
      return
    }
    void doRsvp(response, "instance")
  }

  // The engine's RSVP always applies to the whole invitation (the series for a
  // recurring event) — the second arg only names the caller's intent.
  const doRsvp = async (response: ResponseStatus, _scope: "instance" | "all") => {
    if (!dirtyEvent) return

    // Optimistically reflect the new response on this event so the grid updates
    // immediately instead of after the next sync pull (the RSVP itself goes to
    // the server in the background).
    const selfEmails = calendarSelfEmails(
      calendars.find((c) => c.slug === dirtyEvent.calendar_slug),
    )
    if (selfEmails.length > 0) {
      setCalendarEvents((prev) =>
        prev.map((e) =>
          eventKey(e) === eventKey(dirtyEvent)
            ? {
                ...e,
                attendees: e.attendees.map((a) =>
                  selfEmails.includes(a.email.toLowerCase())
                    ? { ...a, response_status: response }
                    : a,
                ),
              }
            : e,
        ),
      )
    }
    // Color the RSVP buttons immediately; leave the editor open so the change
    // is visible (no auto-close).
    setRsvpOverride(response)

    try {
      await rsvpActiveSource(dirtyEvent.calendar_slug, dirtyEvent.id, response)
      void syncCalendars([dirtyEvent.calendar_slug])
    } catch (err) {
      setRsvpOverride(null)
      const message = err instanceof Error ? err.message : String(err)
      toast.error("Failed to respond to invite", { description: message })
      console.error("rsvp failed:", err)
    }
  }

  return (
    <div className="px-2 pt-2 pb-2 flex flex-col grow">
      {/* Delete lives in the right-click menu + the Delete/Backspace shortcut. */}
      {children && <div className="flex justify-end px-1 pb-1">{children}</div>}

      <EventInfo
        readonly={isReadonly}
        // Allow moving the event to another calendar even when its content is
        // read-only (e.g. an invitation), as long as the source calendar is
        // writable so the event can actually be removed from it.
        calendarReadonly={!!calendar?.read_only}
        summary={summary}
        onChangeSummary={(newSummary) => {
          setDirtyEvent({ ...dirtyEvent, summary: newSummary })
        }}
        description={description}
        onDescriptionChange={(newDescription) => {
          setDirtyEvent({ ...dirtyEvent, description: newDescription || null })
        }}
        start={start}
        end={end}
        onChangeDateTime={({ start: newStart, end: newEnd }) => {
          setDirtyEvent(withDates(dirtyEvent, newStart, newEnd))
        }}
        allDay={all_day}
        onAllDayChange={(checked) => {
          if (checked) {
            const allDayStart = toAllDay(start)
            const { end: allDayEnd } = normalizeAllDayRange(allDayStart, toAllDay(end))
            setDirtyEvent(withDates(dirtyEvent, allDayStart, allDayEnd))
          } else {
            const timedStart = isAllDay(start) ? toTimedAtStartOfDay(start) : start
            setDirtyEvent(
              withDates(dirtyEvent, timedStart, addMinutes(timedStart, DEFAULT_DURATION_MINS)),
            )
          }
        }}
        showTime={!all_day}
        location={location}
        onLocationChange={(newLocation) => {
          setDirtyEvent({ ...dirtyEvent, location: newLocation || null })
        }}
        calendar={calendar}
        onCalendarChange={(newCalendarId) => {
          setDirtyEvent({ ...dirtyEvent, calendar_slug: newCalendarId })
        }}
        organizer={dirtyEvent.organizer}
        attendees={dirtyEvent.attendees}
        onAttendeesChange={(newAttendees) => {
          setDirtyEvent({ ...dirtyEvent, attendees: newAttendees })
        }}
        conferenceUrl={dirtyEvent.conference_url}
        onConferenceUrlChange={(url) => {
          setDirtyEvent({ ...dirtyEvent, conference_url: url.trim() || null })
        }}
        createGoogleMeet={createGoogleMeet}
        onCreateGoogleMeetChange={setCreateGoogleMeet}
        canCreateMeet={!isReadonly && calendar?.provider === "google" && meetAvailable}
        recurrence={recurrenceRRule}
        onRecurrenceChange={handleRecurrenceChange}
        reminders={dirtyEvent.reminders}
        onReminderAdd={handleReminderAdd}
        onReminderRemove={handleReminderRemove}
        onRsvp={isAttendee ? handleRsvp : undefined}
        userResponseStatus={userResponseStatus}
        isPendingInvite={isPendingInvite}
        onClose={() => setActiveEventKey(null)}
      />

      <DeleteConfirmDialog {...deleteDialogProps} />

      <Dialog open={pendingRsvp !== null} onOpenChange={(o) => !o && setPendingRsvp(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Respond to recurring event</DialogTitle>
            <DialogDescription>
              This is a repeating event. Apply your response to just this event or the whole series?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                const r = pendingRsvp
                setPendingRsvp(null)
                if (r) void doRsvp(r, "instance")
              }}
            >
              This event
            </Button>
            <Button
              onClick={() => {
                const r = pendingRsvp
                setPendingRsvp(null)
                if (r) void doRsvp(r, "all")
              }}
            >
              All events
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
