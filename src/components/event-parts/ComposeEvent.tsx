import { type Ref, useCallback, useEffect, useRef, useState } from "react"
import { rrulestr } from "rrule"

import { EventInfo } from "@/components/event-parts/EventInfo"
import { CalendarItem } from "@/components/event-parts/inputs/CalendarSelect"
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

import { useCalendars } from "@/contexts/CalendarStateContext"
import { useEventDraft } from "@/contexts/EventDraftContext"

import { isEngineEnabled } from "@/lib/cal-source"
import {
  addMinutes,
  DEFAULT_DURATION_MINS,
  type EventTime,
  isAllDay,
  normalizeAllDayRange,
  toAllDay,
  toTimedAtStartOfDay,
} from "@/lib/event-time"
import { rruleToRecurrence } from "@/lib/rrule-utils"

export const ComposeEventInner = ({
  summaryRef,
  onCreated,
  onBeforeCreate,
  onTabOut,
  onCancel,
}: {
  summaryRef?: Ref<HTMLTextAreaElement>
  onCreated: () => void
  onBeforeCreate?: (start: EventTime) => void
  onTabOut?: () => void
  /** Discard the in-progress event and close the composer. */
  onCancel?: () => void
}) => {
  const { calendars } = useCalendars()
  const {
    draftEvent,
    setDraftEvent,
    draftReminders,
    setDraftReminders,
    createDraftEvent,
    createDraftEventWithMeet,
  } = useEventDraft()
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false)
  const [meetAvailable, setMeetAvailable] = useState(false)

  const { summary, description, start, end, location, calendarId, recurrence } = draftEvent
  const allDay = isAllDay(start)

  const recurrenceRRule = recurrence ? rrulestr(recurrence.rrule) : null

  const calendar = calendars.find((cal) => cal.slug === calendarId)
  const canCreateMeet = calendar?.provider === "google" && meetAvailable

  // Default "add Google Meet" ON for a Google calendar (once Meet is known
  // available) — a new Google event gets a Meet link unless you toggle it off.
  // Switching calendars re-evaluates the default; a manual toggle sticks.
  const meetTouchedRef = useRef(false)
  useEffect(() => {
    meetTouchedRef.current = false
  }, [calendarId])
  useEffect(() => {
    if (meetTouchedRef.current) return
    if (!!draftEvent.createGoogleMeet === canCreateMeet) return
    setDraftEvent({ ...draftEvent, createGoogleMeet: canCreateMeet })
    // Intentionally not depending on draftEvent — only re-default when the
    // target calendar or Meet availability changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calendarId, canCreateMeet])

  useEffect(() => {
    if (isEngineEnabled()) {
      // The engine mints Meet links for any connected Google account.
      rpc.engine
        .list_accounts()
        .then((accts) => setMeetAvailable(accts.some((a) => a.provider === "google")))
        .catch(() => setMeetAvailable(false))
      return
    }
    rpc.caldir
      .google_meet_status()
      // Connected AND the Meet feature isn't disabled in Settings → Google Features.
      .then((s) => setMeetAvailable(s.connected && s.meet_enabled))
      .catch(() => setMeetAvailable(false))
  }, [])

  const onCreate = useCallback(async () => {
    // Google Meet auto-create. On the engine, createDraftEvent carries the
    // create_google_meet flag straight through to the Google client. On caldir,
    // the Meet link is minted via a dedicated REST call, then synced in.
    if (
      draftEvent.createGoogleMeet &&
      canCreateMeet &&
      draftEvent.calendarId &&
      !isEngineEnabled()
    ) {
      onBeforeCreate?.(draftEvent.start)
      createDraftEventWithMeet()
      onCreated()
      return
    }

    onBeforeCreate?.(draftEvent.start)
    await createDraftEvent()
    onCreated()
  }, [
    draftEvent,
    canCreateMeet,
    createDraftEvent,
    createDraftEventWithMeet,
    onCreated,
    onBeforeCreate,
  ])

  // Anything worth confirming before discarding?
  const hasContent = !!(
    draftEvent.summary?.trim() ||
    draftEvent.description?.trim() ||
    draftEvent.location?.trim() ||
    draftEvent.attendees.length ||
    draftEvent.conferenceUrl
  )

  const requestCancel = () => {
    if (!onCancel) return
    if (hasContent) setConfirmCancelOpen(true)
    else onCancel()
  }

  // Step 1 (only when no calendar chosen yet, i.e. events created directly on
  // the grid): pick a calendar first, so the user isn't hunting for that field
  // amongst the full editor. Choosing one drops straight into the editor, where
  // the calendar can still be changed via the select field.
  const editableCalendars = calendars.filter((cal) => !cal.read_only)
  if (!calendarId) {
    return (
      <div className="flex flex-col gap-1 p-2">
        <div className="px-2 pb-1 pt-1 text-sm font-medium">Add to calendar</div>
        {editableCalendars.length === 0 ? (
          <div className="px-2 py-2 text-sm text-muted-foreground">No writable calendars.</div>
        ) : (
          editableCalendars.map((cal) => (
            <button
              key={cal.slug}
              type="button"
              onClick={() => setDraftEvent({ ...draftEvent, calendarId: cal.slug })}
              className="flex items-center rounded-md px-2 py-2 text-left transition-colors hover:bg-hover"
            >
              <CalendarItem calendar={cal} />
            </button>
          ))
        )}
        {onCancel && (
          <Button variant="secondary" className="mt-1 w-full" onClick={requestCancel}>
            Cancel
          </Button>
        )}
      </div>
    )
  }

  return (
    <>
      <div className="p-2">
        <EventInfo
          summaryRef={summaryRef}
          summary={summary}
          onClose={onCreate}
          description={description}
          start={start}
          end={end}
          allDay={allDay}
          location={location}
          conferenceUrl={draftEvent.conferenceUrl}
          onConferenceUrlChange={(url) => {
            setDraftEvent({ ...draftEvent, conferenceUrl: url.trim() || null })
          }}
          createGoogleMeet={draftEvent.createGoogleMeet}
          onCreateGoogleMeetChange={(create) => {
            meetTouchedRef.current = true
            setDraftEvent({ ...draftEvent, createGoogleMeet: create })
          }}
          canCreateMeet={canCreateMeet}
          calendar={calendar}
          onDescriptionChange={(newDescription) => {
            setDraftEvent({ ...draftEvent, description: newDescription || null })
          }}
          onLocationChange={(newLocation) => {
            setDraftEvent({ ...draftEvent, location: newLocation || null })
          }}
          onChangeSummary={(newSummary) => {
            setDraftEvent({ ...draftEvent, summary: newSummary })
          }}
          onAllDayChange={(checked) => {
            if (checked) {
              const allDayStart = toAllDay(start)
              const { end: allDayEnd } = normalizeAllDayRange(allDayStart, toAllDay(end))
              setDraftEvent({ ...draftEvent, start: allDayStart, end: allDayEnd })
            } else {
              const timedStart = isAllDay(start) ? toTimedAtStartOfDay(start) : start
              setDraftEvent({
                ...draftEvent,
                start: timedStart,
                end: addMinutes(timedStart, DEFAULT_DURATION_MINS),
              })
            }
          }}
          onChangeDateTime={({ start: newStart, end: newEnd }) => {
            setDraftEvent({ ...draftEvent, start: newStart, end: newEnd })
          }}
          onCalendarChange={(newCalendarId) => {
            setDraftEvent({ ...draftEvent, calendarId: newCalendarId })
          }}
          recurrence={recurrenceRRule}
          attendees={draftEvent.attendees}
          onAttendeesChange={(newAttendees) => {
            setDraftEvent({ ...draftEvent, attendees: newAttendees })
          }}
          onRecurrenceChange={(rrule) => {
            setDraftEvent({ ...draftEvent, recurrence: rruleToRecurrence(rrule) })
          }}
          reminders={draftReminders}
          onReminderAdd={(mins) => setDraftReminders([...draftReminders, mins])}
          onReminderRemove={(mins) => setDraftReminders(draftReminders.filter((m) => m !== mins))}
        />
      </div>

      <div className="p-4 pt-0 flex flex-col gap-2">
        <Button
          onClick={onCreate}
          onKeyDown={(e) => {
            if (e.key !== "Tab" || e.shiftKey || !onTabOut) return
            e.preventDefault()
            onTabOut()
          }}
          className="w-full"
        >
          Add Event
        </Button>
        {onCancel && (
          <Button variant="secondary" className="w-full" onClick={requestCancel}>
            Cancel
          </Button>
        )}
      </div>

      <Dialog open={confirmCancelOpen} onOpenChange={setConfirmCancelOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Discard event?</DialogTitle>
            <DialogDescription>
              This event hasn't been created yet. Your changes will be lost.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex gap-2">
            <Button variant="secondary" autoFocus onClick={() => setConfirmCancelOpen(false)}>
              Keep editing
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmCancelOpen(false)
                onCancel?.()
              }}
            >
              Discard
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
