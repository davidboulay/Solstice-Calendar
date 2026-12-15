import { ReactNode, useEffect, useRef, useState } from "react"
import { RRule, RRuleSet } from "rrule"
import { toast } from "sonner"

import { DeleteConfirmDialog } from "@/components/event-parts/DeleteConfirmDialog"
import { EventDetails } from "@/components/event-parts/EventDetails"
import { EventInfo } from "@/components/event-parts/EventInfo"
import { FindTimePanel } from "@/components/event-parts/FindTimePanel"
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
import {
  canAddTeams,
  getEventActiveSource,
  meetingProviderFor,
  rsvpActiveSource,
} from "@/lib/cal-source"
import {
  addMinutes,
  DEFAULT_DURATION_MINS,
  isAllDay,
  normalizeAllDayRange,
  toAllDay,
  toTimedAtStartOfDay,
  fromDate,
} from "@/lib/event-time"
import { eventGuests } from "@/lib/event-utils"
import {
  calendarSelfEmails,
  getUserResponseStatus,
  eventPermissions,
  isCalendarWritable,
} from "@/lib/event-utils"
import { alignStartToRecurrence, recurrenceToRRuleSet, rruleToRecurrence } from "@/lib/rrule-utils"

export const EditEvent = ({
  event,
  onRequestSave,
  children,
}: {
  event: CalendarEvent | null
  onRequestSave: (
    current: CalendarEvent,
    original: CalendarEvent,
    opts?: { createGoogleMeet?: boolean; skipConfirm?: boolean },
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
  const [teamsEnabled, setTeamsEnabled] = useState(true)
  // Optimistic RSVP selection for the buttons. Kept separate from dirtyEvent so
  // it doesn't count as an edit (which would save on close and recreate a
  // stuck push); RSVP goes to the server on its own path.
  const [rsvpOverride, setRsvpOverride] = useState<ResponseStatus | null>(null)
  // Holds the chosen response while we ask "this event vs all events" for a
  // recurring RSVP.
  const [pendingRsvp, setPendingRsvp] = useState<ResponseStatus | null>(null)
  // The panel opens as a composed read view; the pencil switches to the form.
  const [editing, setEditing] = useState(false)
  // Find-a-time replaces the panel's contents; leaving it returns you here.
  const [findingTime, setFindingTime] = useState(false)

  const { triggerDelete, deleteDialogProps } = useDeleteEvent()

  useEffect(() => {
    if (event) {
      setDirtyEvent(event)
      originalEventRef.current = event
      setRsvpOverride(null)
      setCreateGoogleMeet(false)
      setEditing(false)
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
        const [accts, status, [teams]] = await Promise.all([
          rpc.engine.list_accounts(),
          rpc.google.meet_status(),
          rpc.google.outlook_features(),
        ])
        setMeetAvailable(status.meet_enabled && accts.some((a) => a.provider === "google"))
        setTeamsEnabled(teams)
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
    // Keep DTSTART synchronized with the rule — an unsynchronized start is a
    // valid occurrence per RFC 5545 and shows up as an orphan event.
    const aligned = alignStartToRecurrence(dirtyEvent.start, dirtyEvent.end, rrule)
    // master_recurrence goes too. An occurrence of a series carries no rule of
    // its own — the picker reads the master's — so setting only `recurrence` to
    // null on "Does not repeat" changed nothing at all: the picker kept showing
    // the old rule and the save-on-close diff came out empty.
    setDirtyEvent({
      ...dirtyEvent,
      ...aligned,
      recurrence: rruleToRecurrence(rrule),
      master_recurrence: rrule ? dirtyEvent.master_recurrence : null,
    })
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
  // Per capability, not one bit: an invitation may still allow adding guests
  // (guestsCanInviteOthers defaults to true) or full edits (guestsCanModify).
  const rights = eventPermissions(dirtyEvent, calendars)
  const isReadonly = !rights.canEditContent

  // Recurring events ask whether to respond to just this occurrence or the
  // whole series (like Google); single events respond directly.
  const handleRsvp = (response: ResponseStatus) => {
    if (!dirtyEvent) return
    // Only ask about scope when there's a real choice. An occurrence the
    // organizer moved on its own is no longer where the pattern puts it, so a
    // response to it can only mean this one — being asked "this event or all?"
    // about a change that was only ever about one event is nonsense.
    if (dirtyEvent.recurring_event_id !== null && !dirtyEvent.moved_occurrence) {
      setPendingRsvp(response)
      return
    }
    void doRsvp(response, "instance")
  }

  // The engine's RSVP always applies to the whole invitation (the series for a
  // recurring event) — the second arg only names the caller's intent.
  const doRsvp = async (response: ResponseStatus, _scope: "instance" | "all") => {
    if (!dirtyEvent) return

    // Optimistically reflect the new response so the UI updates immediately
    // instead of after the next sync pull (the RSVP itself goes to the server in
    // the background).
    const selfEmails = calendarSelfEmails(
      calendars.find((c) => c.slug === dirtyEvent.calendar_slug),
    )
    const withSelfResponse = (e: CalendarEvent, status: ResponseStatus): CalendarEvent => ({
      ...e,
      attendees: e.attendees.map((a) =>
        selfEmails.includes(a.email.toLowerCase()) ? { ...a, response_status: status } : a,
      ),
    })
    // Patch the grid AND this panel's own copy: the guest list, its
    // "1 yes · 2 no" summary and the ✓/✕ notches all read the event's attendee
    // list, so patching only the shared list left the open panel showing the
    // previous answer until a reload.
    const applyLocally = (status: ResponseStatus) => {
      if (selfEmails.length === 0) return
      setCalendarEvents((prev) =>
        prev.map((e) => (eventKey(e) === eventKey(dirtyEvent) ? withSelfResponse(e, status) : e)),
      )
      setDirtyEvent((prev) => (prev ? withSelfResponse(prev, status) : prev))
      // Mirrored into the baseline too (as the master-recurrence fetch does):
      // an RSVP is not an edit, and a diff here would make the save-on-close
      // path push the whole event again.
      if (originalEventRef.current) {
        originalEventRef.current = withSelfResponse(originalEventRef.current, status)
      }
    }
    applyLocally(response)
    // Color the RSVP buttons immediately; leave the editor open so the change
    // is visible (no auto-close).
    setRsvpOverride(response)

    try {
      await rsvpActiveSource(dirtyEvent.calendar_slug, dirtyEvent.id, response)
      void syncCalendars([dirtyEvent.calendar_slug])
    } catch (err) {
      // Put the previous answer back everywhere, not just on the buttons — a
      // failed RSVP used to keep showing as though it had gone through.
      setRsvpOverride(null)
      if (baseResponseStatus) applyLocally(baseResponseStatus)
      const message = err instanceof Error ? err.message : String(err)
      toast.error("Failed to respond to invite", { description: message })
      console.error("rsvp failed:", err)
    }
  }

  // Rsvp dialogs shared by both the read view and the form.
  const dialogs = (
    <>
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
    </>
  )

  // Cancel: revert every pending change and drop back to the read view.
  const cancelEditing = () => {
    if (originalEventRef.current) setDirtyEvent(originalEventRef.current)
    setCreateGoogleMeet(false)
    setEditing(false)
  }

  // Save: commit now (recurring events still ask this/future/all), mark the
  // current state as the new baseline so closing doesn't save twice, and
  // return to the read view.
  const saveEditing = () => {
    const current = dirtyEventRef.current
    const original = originalEventRef.current
    if (!current || !original) return
    const wantMeet = createMeetRef.current
    const changed = wantMeet || JSON.stringify(current) !== JSON.stringify(original)
    originalEventRef.current = current
    setCreateGoogleMeet(false)
    setEditing(false)
    if (changed) {
      onRequestSaveRef.current(current, original, { createGoogleMeet: wantMeet, skipConfirm: true })
    }
  }

  if (!editing) {
    return (
      <>
        <EventDetails
          event={dirtyEvent}
          calendar={calendar}
          onEdit={isReadonly && !!calendar?.read_only ? undefined : () => setEditing(true)}
          onDelete={calendar?.read_only ? undefined : () => triggerDelete(dirtyEvent)}
          onClose={() => setActiveEventKey(null)}
          onRsvp={isAttendee ? handleRsvp : undefined}
          userResponseStatus={userResponseStatus}
          isPendingInvite={isPendingInvite}
        />
        {dialogs}
      </>
    )
  }

  // Find-a-time takes the whole panel, so it's a mode rather than a section.
  if (findingTime) {
    return (
      <>
        <FindTimePanel
          calendarSlug={dirtyEvent.calendar_slug}
          organizer={dirtyEvent.organizer}
          attendees={eventGuests(dirtyEvent)}
          start={start}
          end={end}
          onPick={
            isReadonly
              ? undefined
              : (pickedStart, pickedEnd) =>
                  setDirtyEvent(
                    withDates(
                      dirtyEvent,
                      fromDate(new Date(pickedStart)),
                      fromDate(new Date(pickedEnd)),
                    ),
                  )
          }
          onBack={() => setFindingTime(false)}
        />
        {dialogs}
      </>
    )
  }

  return (
    // min-h-0 so EventInfo's field area can shrink below its content height and
    // actually scroll; the padding now lives on that scroll area.
    <div className="flex flex-col grow min-h-0">
      {/* Delete lives in the right-click menu + the Delete/Backspace shortcut. */}
      {children && <div className="flex justify-end px-3 pt-2">{children}</div>}

      <EventInfo
        readonly={isReadonly}
        rights={rights}
        // Locked for an invitation too. There is no such thing as moving
        // someone else's event between your calendars: Google's move changes the
        // organizer, and ours recreates the event with its guest list and
        // sendUpdates=all — which would invite everyone again from a copy you
        // then own.
        calendarReadonly={!rights.canMoveCalendar}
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
        canCreateMeet={
          !isReadonly &&
          ((meetingProviderFor(calendar?.provider) === "teams" &&
            teamsEnabled &&
            canAddTeams(calendar)) ||
            (meetingProviderFor(calendar?.provider) === "meet" && meetAvailable))
        }
        recurrence={recurrenceRRule}
        onRecurrenceChange={handleRecurrenceChange}
        reminders={dirtyEvent.reminders}
        onReminderAdd={handleReminderAdd}
        onReminderRemove={handleReminderRemove}
        onFindTime={() => setFindingTime(true)}
        busy={dirtyEvent.busy}
        onBusyChange={(busy) => setDirtyEvent({ ...dirtyEvent, busy })}
        visibility={dirtyEvent.visibility}
        onVisibilityChange={(visibility) => setDirtyEvent({ ...dirtyEvent, visibility })}
        onRsvp={isAttendee ? handleRsvp : undefined}
        userResponseStatus={userResponseStatus}
        isPendingInvite={isPendingInvite}
        onClose={() => setActiveEventKey(null)}
      />

      {/* Deliberate exits from edit mode — closing the popover still saves. */}
      <div className="sticky bottom-0 -mx-2 -mb-2 mt-2 flex justify-end gap-2 border-t border-divider bg-surface-toolbar px-3 py-2">
        <Button variant="secondary" size="sm" onClick={cancelEditing}>
          Cancel
        </Button>
        <Button size="sm" onClick={saveEditing}>
          Save
        </Button>
      </div>

      {dialogs}
    </div>
  )
}
