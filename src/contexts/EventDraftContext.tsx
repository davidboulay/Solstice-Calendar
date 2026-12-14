import {
  ReactNode,
  createContext,
  startTransition,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react"
import { toast } from "sonner"

import { rpc } from "@/rpc"
import type { EventAttendee, EventVisibility } from "@/rpc/bindings"

import {
  type CalendarEvent,
  type Recurrence,
  recurrenceToRpc,
  rpcToCalendarEvent,
} from "@/lib/cal-events"
import { createEventActiveSource } from "@/lib/cal-source"
import {
  addMinutes,
  computeEventDateInfo,
  DEFAULT_DURATION_MINS,
  formatDateKey,
  isAllDay,
  nowZoned,
  toInteropDate,
  type EventTime,
} from "@/lib/event-time"
import { toRpcEventTime } from "@/lib/event-time/rpc"
import { logger } from "@/lib/logger"
import { parseEventText } from "@/lib/magic-parser"
import { normalizeConferenceUrl } from "@/lib/meeting-links"

import { useCalEvents } from "./CalEventsContext"
import { useCalendars } from "./CalendarStateContext"
import { useSettings } from "./SettingsContext"
import { useSync } from "./SyncContext"

interface DraftEvent {
  summary: string
  description: string | null
  start: EventTime
  end: EventTime
  calendarId: string | null
  location: string | null
  recurrence: Recurrence | null
  attendees: EventAttendee[]
  conferenceUrl?: string | null
  /** Auto-create a Google Meet link on save (via the Calendar REST API). */
  createGoogleMeet?: boolean
  /** Whether the event makes you look busy. Busy is every provider's default. */
  busy: boolean
  visibility: EventVisibility
}

interface EventTextContextType {
  text: string
  setText: (text: string) => void
}

interface EventDraftContextType {
  isDrafting: boolean
  setIsDrafting: (isDrafting: boolean) => void

  draftPopoverOpen: boolean
  setDraftPopoverOpen: (open: boolean) => void
  /** True while the "Add or discard?" confirmation is showing. */
  confirmDiscardOpen: boolean
  /** Close the draft, prompting first if it has content. */
  requestCloseDraft: () => void
  /** Discard the draft (used by the confirmation dialog). */
  discardDraft: () => void
  /** Whether the draft has anything the user typed and would mind losing. */
  draftHasContent: () => boolean
  /** Create the draft event then close (used by the confirmation dialog). */
  confirmAddDraft: () => void

  defaultCalendarId: string | null

  draftEvent: DraftEvent
  setDraftEvent: (event: DraftEvent) => void

  draftReminders: number[]
  setDraftReminders: (reminders: number[]) => void

  setDefaultDraftEvent: () => void
  /** Open the new-event dialog on a fresh draft, filled from a natural-language
   * phrase ("Lunch with Ana fri 12:30 at Café Lisboa"). An empty phrase opens a
   * blank draft at the next hour. Used by the command bar and "New event". */
  openDraftFromText: (text: string) => void
  createDraftEvent: () => Promise<void>
  /** Like {@link createDraftEvent} but mints a Google Meet link via the Calendar
   * REST API. Shows the event optimistically and reconciles via sync. */
}

const EventTextContext = createContext({} as EventTextContextType)
const EventDraftContext = createContext({} as EventDraftContextType)

export function useEventText() {
  return useContext(EventTextContext)
}

export function useEventDraft() {
  return useContext(EventDraftContext)
}

/** ZonedDateTime in viewer's local zone, rounded up to the next whole hour. */
function getClosestNextHour(): EventTime {
  const now = nowZoned()
  // Add 1 hour, then round down to the start of that hour.
  const advanced = addMinutes(now, 60)
  if (advanced.kind !== "datetime_zoned") return advanced
  const z = advanced.value.with({
    minute: 0,
    second: 0,
    millisecond: 0,
    microsecond: 0,
    nanosecond: 0,
  })
  return { kind: "datetime_zoned", value: z }
}

export function EventDraftProvider({ children }: { children: ReactNode }) {
  const { calendars, revealCalendar } = useCalendars()
  const { defaultCalendar, defaultReminders } = useSettings()
  const [isDrafting, setIsDrafting] = useState(false)
  const [draftPopoverOpen, _setDraftPopoverOpen] = useState(false)
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false)

  // The Settings default if it still exists and takes writes; else the
  // account's primary calendar; else any writable one. Never a read-only
  // subscription (holidays, imports), which would refuse the new event.
  const writable = calendars.filter((c) => !c.read_only)
  const defaultCalendarId =
    (
      writable.find((c) => c.slug === defaultCalendar) ??
      writable.find((c) => c.is_primary === true) ??
      writable[0]
    )?.slug ?? null

  const [text, _setText] = useState("")
  const [draftReminders, setDraftReminders] = useState<number[]>([])
  const parseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hasParsedTimeRef = useRef(false)

  const generateDefaultDraftEvent = useCallback((): DraftEvent => {
    const start = getClosestNextHour()
    return {
      summary: "",
      description: null,
      start,
      end: addMinutes(start, DEFAULT_DURATION_MINS),
      calendarId: defaultCalendarId,
      location: null,
      recurrence: null,
      attendees: [],
      busy: true,
      visibility: "default",
      conferenceUrl: null,
    }
  }, [defaultCalendarId])

  const [draftEvent, setDraftEvent] = useState<DraftEvent>(generateDefaultDraftEvent())

  const setText = useCallback((newText: string) => {
    _setText(newText)

    if (!hasParsedTimeRef.current) {
      startTransition(() => {
        setDraftEvent((prev) => ({ ...prev, summary: newText }))
      })
    }

    if (parseTimerRef.current) clearTimeout(parseTimerRef.current)

    parseTimerRef.current = setTimeout(() => {
      const parsed = parseEventText(newText)

      hasParsedTimeRef.current =
        parsed.start !== null || parsed.recurrence !== null || parsed.location !== null

      startTransition(() => {
        setDraftEvent((prev) => {
          const updates: Partial<DraftEvent> = {
            summary: parsed.summary,
            recurrence: parsed.recurrence,
            location: parsed.location,
          }
          if (parsed.start) {
            updates.start = parsed.start
            updates.end = parsed.end ?? addMinutes(parsed.start, DEFAULT_DURATION_MINS)
          }
          return { ...prev, ...updates }
        })
      })
    }, 300)
  }, [])

  const setDefaultDraftEvent = useCallback(() => {
    if (parseTimerRef.current) clearTimeout(parseTimerRef.current)
    hasParsedTimeRef.current = false
    // Resetting the draft means we're no longer drafting. Clear it *before*
    // reseeding so the freshly-defaulted draft (today, next hour) can't render
    // as a preview for a frame — e.g. during the async create, which resets the
    // draft up front but only clears `isDrafting` once the request resolves.
    setIsDrafting(false)
    setDraftEvent(generateDefaultDraftEvent())
    setDraftReminders(defaultReminders)
  }, [generateDefaultDraftEvent, defaultReminders])

  const setDraftPopoverOpen = useCallback(
    (open: boolean) => {
      _setDraftPopoverOpen(open)
      if (open) setDraftReminders(defaultReminders)
      else setDefaultDraftEvent()
    },
    [setDefaultDraftEvent, defaultReminders],
  )

  const openDraftFromText = useCallback(
    (input: string) => {
      if (parseTimerRef.current) clearTimeout(parseTimerRef.current)
      hasParsedTimeRef.current = false
      setIsDrafting(false)
      _setText("")
      const base = generateDefaultDraftEvent()
      const phrase = input.trim()
      if (phrase) {
        const parsed = parseEventText(phrase)
        base.summary = parsed.summary || phrase
        base.recurrence = parsed.recurrence
        base.location = parsed.location
        if (parsed.start) {
          base.start = parsed.start
          base.end = parsed.end ?? addMinutes(parsed.start, DEFAULT_DURATION_MINS)
        }
      }
      setDraftEvent(base)
      setDraftReminders(defaultReminders)
      _setDraftPopoverOpen(true)
    },
    [generateDefaultDraftEvent, defaultReminders],
  )

  const { setCalendarEvents, reloadEvents, addOptimisticEvent, resolveOptimisticEvent } =
    useCalEvents()
  const { syncCalendars } = useSync()

  const createDraftEvent = useCallback(async () => {
    if (!draftEvent.calendarId) return

    const optimisticId = crypto.randomUUID()

    const optimisticEvent: CalendarEvent = {
      id: optimisticId,
      recurring_event_id: null,
      summary: draftEvent.summary ?? "",
      description: draftEvent.description,
      location: draftEvent.location ?? null,
      start: draftEvent.start,
      end: draftEvent.end,
      dateInfo: computeEventDateInfo(draftEvent.start, draftEvent.end),
      status: "confirmed",
      recurrence: draftEvent.recurrence,
      master_recurrence: null,
      reminders: draftReminders,
      organizer: null,
      attendees: draftEvent.attendees,
      conference_url: normalizeConferenceUrl(draftEvent.conferenceUrl),
      // A draft you're creating is yours: you are its organizer.
      guests_can_modify: true,
      guests_can_invite_others: true,
      moved_occurrence: false,
      busy: draftEvent.busy,
      visibility: draftEvent.visibility,
      calendar_slug: draftEvent.calendarId,
      color: null,
      updated: null,
    }
    setCalendarEvents((prev) => [...prev, optimisticEvent])

    // Creating on a calendar you had unchecked used to save correctly and show
    // nothing — indistinguishable from the save failing. Reveal it, and say so,
    // since the left panel changing on its own needs explaining.
    if (revealCalendar(draftEvent.calendarId)) {
      const name = calendars.find((c) => c.slug === draftEvent.calendarId)?.name
      toast.info(name ? `Showing “${name}” — it was hidden` : "Showing the event's calendar")
    }

    logger.info("Create event:", draftEvent)
    // Close the compose popover *before* reseeding the default draft, so the
    // reset draft (today, next hour) can't render for a frame during the async
    // create — the popover branch keys off draftPopoverOpen, not isDrafting.
    _setDraftPopoverOpen(false)
    setDefaultDraftEvent()
    _setText("")

    const created = await createEventActiveSource({
      calendar_slug: draftEvent.calendarId,
      summary: draftEvent.summary ?? "",
      description: draftEvent.description,
      location: draftEvent.location ?? null,
      start: toRpcEventTime(draftEvent.start),
      end: toRpcEventTime(draftEvent.end),
      recurrence: draftEvent.recurrence ? recurrenceToRpc(draftEvent.recurrence) : null,
      reminders: draftReminders,
      attendees: draftEvent.attendees,
      // Absolute, so the provider gets a URI and the join button works.
      conference_url: normalizeConferenceUrl(draftEvent.conferenceUrl),
      // The engine mints a Meet link when set (through the owning account, so
      // dedicated create_event_with_meet call instead).
      create_google_meet: !!draftEvent.createGoogleMeet,
      busy: draftEvent.busy,
      visibility: draftEvent.visibility,
    })

    if (draftEvent.recurrence) {
      // create_event returns only the master VEVENT; refetch so the range is
      // expanded into individual instances on the calendar grid.
      await reloadEvents()
    } else {
      setCalendarEvents((prev) =>
        prev.map((e) => (e.id === optimisticId ? rpcToCalendarEvent(created) : e)),
      )
    }
    void syncCalendars([draftEvent.calendarId])
  }, [
    draftEvent,
    draftReminders,
    syncCalendars,
    setDefaultDraftEvent,
    setCalendarEvents,
    reloadEvents,
  ])

  // Closing a draft that has content asks first (Add / Discard) instead of
  // silently dropping it. Routed through the context so both the popover and
  // the calendar-grid click-away use the same prompt.
  const draftHasContent = useCallback(
    () =>
      !!(
        draftEvent.summary?.trim() ||
        draftEvent.location?.trim() ||
        draftEvent.description?.trim() ||
        draftEvent.attendees.length
      ),
    [draftEvent],
  )
  const requestCloseDraft = useCallback(() => {
    if (draftHasContent()) {
      // Hide the compose popover but KEEP the draft data, then show the
      // Add/Discard prompt as a standalone dialog. We close the popover with the
      // raw setter (not the wrapper) so the draft isn't reset — the dialog still
      // needs the summary, and "Add" still needs the full draft to create it.
      _setDraftPopoverOpen(false)
      setConfirmDiscardOpen(true)
    } else {
      setDraftPopoverOpen(false)
    }
  }, [draftHasContent, setDraftPopoverOpen])
  const discardDraft = useCallback(() => {
    setConfirmDiscardOpen(false)
    _setDraftPopoverOpen(false)
    setDefaultDraftEvent()
  }, [setDefaultDraftEvent])
  const confirmAddDraft = useCallback(() => {
    setConfirmDiscardOpen(false)
    // createDraftEvent resets the draft and closes via setDefaultDraftEvent.
    void createDraftEvent()
  }, [createDraftEvent])

  const textValue = useMemo<EventTextContextType>(() => ({ text, setText }), [text, setText])

  const draftValue = useMemo<EventDraftContextType>(
    () => ({
      isDrafting,
      setIsDrafting,
      draftPopoverOpen,
      setDraftPopoverOpen,
      confirmDiscardOpen,
      requestCloseDraft,
      discardDraft,
      draftHasContent,
      confirmAddDraft,
      defaultCalendarId,
      draftEvent,
      setDraftEvent,
      draftReminders,
      setDraftReminders,
      setDefaultDraftEvent,
      openDraftFromText,
      createDraftEvent,
    }),
    [
      isDrafting,
      draftPopoverOpen,
      confirmDiscardOpen,
      requestCloseDraft,
      discardDraft,
      draftHasContent,
      confirmAddDraft,
      defaultCalendarId,
      draftEvent,
      draftReminders,
      setDefaultDraftEvent,
      setDraftPopoverOpen,
      openDraftFromText,
      createDraftEvent,
    ],
  )

  return (
    <EventTextContext.Provider value={textValue}>
      <EventDraftContext.Provider value={draftValue}>{children}</EventDraftContext.Provider>
    </EventTextContext.Provider>
  )
}
