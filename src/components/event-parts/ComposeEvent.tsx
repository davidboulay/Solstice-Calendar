import { type Ref, useCallback, useEffect, useRef, useState } from "react"
import { rrulestr } from "rrule"

import { EventInfo } from "@/components/event-parts/EventInfo"
import { FindTimePanel } from "@/components/event-parts/FindTimePanel"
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

import { canAddTeams, meetingProviderFor } from "@/lib/cal-source"
import { byCalendarPriority } from "@/lib/calendar-order"
import {
  addMinutes,
  DEFAULT_DURATION_MINS,
  type EventTime,
  isAllDay,
  normalizeAllDayRange,
  toAllDay,
  toTimedAtStartOfDay,
  fromDate,
} from "@/lib/event-time"
import { alignStartToRecurrence, rruleToRecurrence } from "@/lib/rrule-utils"

export const ComposeEventInner = ({
  wide,
  summaryRef,
  onCreated,
  onBeforeCreate,
  onTabOut,
  onCancel,
}: {
  /** Two-column field layout, for the create modal. */
  wide?: boolean
  summaryRef?: Ref<HTMLTextAreaElement>
  onCreated: () => void
  onBeforeCreate?: (start: EventTime) => void
  onTabOut?: () => void
  /** Discard the in-progress event and close the composer. */
  onCancel?: () => void
}) => {
  const { calendars } = useCalendars()
  const { draftEvent, setDraftEvent, draftReminders, setDraftReminders, createDraftEvent } =
    useEventDraft()
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false)
  const [findingTime, setFindingTime] = useState(false)
  const [meetAvailable, setMeetAvailable] = useState(false)
  const [teamsEnabled, setTeamsEnabled] = useState(true)

  const { summary, description, start, end, location, calendarId, recurrence } = draftEvent
  const allDay = isAllDay(start)

  const recurrenceRRule = recurrence ? rrulestr(recurrence.rrule) : null

  const calendar = calendars.find((cal) => cal.slug === calendarId)
  // Meet needs the feature toggle + a Google account; Teams needs the toggle
  // and a calendar Microsoft can put a meeting on (not a birthday or
  // read-only one).
  const meetingKind = meetingProviderFor(calendar?.provider)
  const canCreateMeet =
    (meetingKind === "teams" && teamsEnabled && canAddTeams(calendar)) ||
    (meetingKind === "meet" && meetAvailable)

  // Default "add a meeting link" ON for a capable calendar — a new Google or
  // Outlook event gets a Meet/Teams link unless you toggle it off.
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
    // The engine mints Meet links for any connected Google account, gated by
    // the Meet feature toggle in Settings → Google Features.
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

  const onCreate = useCallback(async () => {
    // Google Meet auto-create: createDraftEvent carries the create_google_meet
    // flag straight through to the Google client.
    onBeforeCreate?.(draftEvent.start)
    await createDraftEvent()
    onCreated()
  }, [draftEvent, canCreateMeet, createDraftEvent, onCreated, onBeforeCreate])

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
  // the calendar can still be changed via the select field. With exactly one
  // writable calendar there is nothing to ask — use it.
  const editableCalendars = byCalendarPriority(calendars.filter((cal) => !cal.read_only))
  const onlyCalendar = editableCalendars.length === 1 ? editableCalendars[0] : null
  useEffect(() => {
    if (!calendarId && onlyCalendar) {
      setDraftEvent({ ...draftEvent, calendarId: onlyCalendar.slug })
    }
    // Only re-evaluate when the choice situation changes, not on every draft edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calendarId, onlyCalendar?.slug])
  if (!calendarId) {
    if (onlyCalendar) return null // effect above fills it in on the next tick
    return (
      <div className="flex flex-col gap-3 p-5">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-lg font-semibold">Add to which calendar?</h2>
          <p className="text-[13px] text-muted-foreground">You can change it later in the event.</p>
        </div>
        {editableCalendars.length === 0 ? (
          <div className="py-2 text-sm text-muted-foreground">No writable calendars.</div>
        ) : (
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {editableCalendars.map((cal) => (
              <button
                key={cal.slug}
                type="button"
                onClick={() => setDraftEvent({ ...draftEvent, calendarId: cal.slug })}
                className="flex min-w-0 items-center rounded-lg px-3 py-2.5 text-left shadow-input-border transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-today"
              >
                <CalendarItem calendar={cal} />
              </button>
            ))}
          </div>
        )}
        {onCancel && (
          <div className="flex justify-end pt-1">
            <Button variant="ghost" onClick={requestCancel}>
              Cancel
            </Button>
          </div>
        )}
      </div>
    )
  }

  if (findingTime) {
    return (
      <FindTimePanel
        calendarSlug={draftEvent.calendarId ?? ""}
        organizer={null}
        attendees={draftEvent.attendees}
        start={start}
        end={end}
        onPick={(pickedStart, pickedEnd) =>
          setDraftEvent({
            ...draftEvent,
            start: fromDate(new Date(pickedStart)),
            end: fromDate(new Date(pickedEnd)),
          })
        }
        onBack={() => setFindingTime(false)}
      />
    )
  }

  return (
    <>
      <div>
        <EventInfo
          wide={wide}
          onFindTime={() => setFindingTime(true)}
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
          busy={draftEvent.busy}
          onBusyChange={(busy) => setDraftEvent({ ...draftEvent, busy })}
          visibility={draftEvent.visibility}
          onVisibilityChange={(visibility) => setDraftEvent({ ...draftEvent, visibility })}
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
            // Move the event onto the rule's first real occurrence: DTSTART is
            // always part of a recurrence set (RFC 5545), so an unsynchronized
            // start would create an orphan event on the original date.
            const aligned = alignStartToRecurrence(draftEvent.start, draftEvent.end, rrule)
            setDraftEvent({
              ...draftEvent,
              ...aligned,
              recurrence: rruleToRecurrence(rrule),
            })
          }}
          reminders={draftReminders}
          onReminderAdd={(mins) => setDraftReminders([...draftReminders, mins])}
          onReminderRemove={(mins) => setDraftReminders(draftReminders.filter((m) => m !== mins))}
        />
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-divider px-4 py-3">
        {onCancel && (
          <Button variant="ghost" onClick={requestCancel}>
            Cancel
          </Button>
        )}
        <Button
          onClick={onCreate}
          onKeyDown={(e) => {
            if (e.key !== "Tab" || e.shiftKey || !onTabOut) return
            e.preventDefault()
            onTabOut()
          }}
          className="px-5"
        >
          Add event
        </Button>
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
