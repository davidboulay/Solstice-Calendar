import { listen } from "@tauri-apps/api/event"
import {
  Dispatch,
  ReactNode,
  RefObject,
  SetStateAction,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react"

import { CALENDAR_DATA_CHANGED } from "@/rpc/events"

import { useCalendarNavigation, useCalendars } from "@/contexts/CalendarStateContext"

import { eventKey, type CalendarEvent } from "@/lib/cal-events"
import { getCalendarEventsForRange, getStartRangeForDate } from "@/lib/cal-events-range"
import { DateRange } from "@/lib/types"

// Cheap identity check used to skip no-op state updates after a reload. The
// previous JSON.stringify-based dedup was correct but cost tens of ms per call
// at thousands-of-events scale (see CalEventsContext list_events flow).
// Both arrays come back sorted by start time from the backend, so we can scan
// position-by-position. `updated` is RFC 3339 of DTSTAMP/LAST-MODIFIED — bumps
// on any real edit, so different content yields a different tuple.
function sameEventList(a: CalendarEvent[], b: CalendarEvent[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (eventKey(a[i]) !== eventKey(b[i]) || a[i].updated !== b[i].updated) return false
  }
  return true
}

// An optimistic (pending) event is considered "resolved" once a real synced
// event with the same calendar/summary/start shows up — at which point we drop
// the placeholder and let the real one (which carries the proper id, conference
// link, etc.) take over.
function pendingResolvedBy(real: CalendarEvent, pending: CalendarEvent): boolean {
  return (
    real.id !== pending.id &&
    real.calendar_slug === pending.calendar_slug &&
    (real.summary ?? "") === (pending.summary ?? "") &&
    real.dateInfo.startMs === pending.dateInfo.startMs
  )
}

interface CalEventsContextType {
  calendarEvents: CalendarEvent[]
  setCalendarEvents: Dispatch<SetStateAction<CalendarEvent[]>>
  currentDateRangeRef: RefObject<DateRange | null>
  activeEvent: CalendarEvent | null
  setActiveEventKey: Dispatch<SetStateAction<string | null>>
  toggleActiveEventKey: (key: string) => void
  isInitialLoading: boolean
  reloadEvents: () => Promise<void>
  /** Show an event immediately and keep it across reloads until a matching
   * synced event arrives (then it's dropped automatically). */
  addOptimisticEvent: (event: CalendarEvent) => void
  /** Remove a pending optimistic event (e.g. on create failure). */
  resolveOptimisticEvent: (id: string) => void
}

const CalEventsContext = createContext({} as CalEventsContextType)

export function useCalEvents() {
  return useContext(CalEventsContext)
}

interface CalEventsProviderProps {
  children: ReactNode
  initialEvents?: CalendarEvent[]
  initialRange?: DateRange
}

export function CalEventsProvider({
  children,
  initialEvents,
  initialRange,
}: CalEventsProviderProps) {
  const { calendars, isLoadingCalendars, hiddenCalendarSlugs } = useCalendars()
  const { activeDate } = useCalendarNavigation()

  const visibleCalendarIds = calendars
    .filter((c) => !hiddenCalendarSlugs.has(c.slug))
    .map((c) => c.slug)

  const currentDateRangeRef = useRef<DateRange | null>(initialRange ?? null)

  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>(() => initialEvents ?? [])
  // Holds the active event's `eventKey` (calendar_slug + id), not the raw `id` —
  // the same event can exist in two calendars, so `id` alone isn't unique.
  const [activeEventKey, setActiveEventKey] = useState<string | null>(null)
  const [isInitialLoading, setIsInitialLoading] = useState(() => initialEvents === undefined)
  const skipNextEffectRef = useRef(initialEvents !== undefined)

  const activeEvent = calendarEvents.find((e) => eventKey(e) === activeEventKey) || null

  const toggleActiveEventKey = useCallback((key: string) => {
    setActiveEventKey((prev) => (prev === key ? null : key))
  }, [])

  // Single-in-flight + loop-on-stale-range. Without this, two failure modes appear:
  //   (1) Multiple concurrent reloads (e.g. CALENDAR_DATA_CHANGED fires several times during startup,
  //       plus the visibleCalendarKey effect) each await independently and each unconditionally
  //       replaces calendarEvents at the end — clobbering each other.
  //   (2) A reload captures `range` before its await, then onNearTop/onNearBottom extends
  //       currentDateRangeRef.current during the await. The resolve then replaces the merged
  //       (extended) state with events for the *old* range, removing the prepended/appended
  //       events. The user sees the EventList drift as the prepend-shift effect reacts.
  // Optimistic events awaiting their real synced counterpart. Re-merged into
  // every reload so intermediate reloads (mid-sync CALENDAR_DATA_CHANGED, focus, range
  // changes) never make a just-created event flicker out of existence.
  const pendingEventsRef = useRef<CalendarEvent[]>([])

  const addOptimisticEvent = useCallback((event: CalendarEvent) => {
    pendingEventsRef.current = [...pendingEventsRef.current, event]
    setCalendarEvents((prev) => [...prev, event])
  }, [])

  const resolveOptimisticEvent = useCallback((id: string) => {
    pendingEventsRef.current = pendingEventsRef.current.filter((e) => e.id !== id)
    setCalendarEvents((prev) => prev.filter((e) => e.id !== id))
  }, [])

  const isReloadingRef = useRef(false)
  const reloadPendingRef = useRef(false)
  const reloadEvents = useEffectEvent(async () => {
    if (!visibleCalendarIds.length || !activeDate) return

    if (isReloadingRef.current) {
      reloadPendingRef.current = true
      return
    }
    isReloadingRef.current = true

    try {
      while (true) {
        reloadPendingRef.current = false
        const range = currentDateRangeRef.current ?? getStartRangeForDate(activeDate)
        currentDateRangeRef.current = range

        const events = await getCalendarEventsForRange(visibleCalendarIds, range.start, range.end)

        // If the range was extended during the await, our fetched events are a stale subset.
        // Don't apply them — refetch with the latest range instead.
        const latest = currentDateRangeRef.current!
        const rangeChanged =
          latest.start.getTime() !== range.start.getTime() ||
          latest.end.getTime() !== range.end.getTime()
        if (rangeChanged) continue

        // Re-merge any still-unresolved optimistic events: drop the ones the
        // backend now returns (matched by calendar/summary/start), and keep
        // showing the rest if they fall in the current range.
        const pending = pendingEventsRef.current
        if (pending.length) {
          const stillPending = pending.filter((p) => !events.some((e) => pendingResolvedBy(e, p)))
          pendingEventsRef.current = stillPending
          const inRange = stillPending.filter(
            (p) =>
              p.dateInfo.startMs >= range.start.getTime() &&
              p.dateInfo.startMs <= range.end.getTime(),
          )
          const finalEvents = inRange.length ? [...events, ...inRange] : events
          setCalendarEvents((prev) => (sameEventList(prev, finalEvents) ? prev : finalEvents))
        } else {
          setCalendarEvents((prev) => (sameEventList(prev, events) ? prev : events))
        }

        if (!reloadPendingRef.current) break
      }
    } finally {
      isReloadingRef.current = false
    }
  })

  const visibleCalendarKey = visibleCalendarIds.join("|")
  useEffect(() => {
    if (skipNextEffectRef.current) {
      skipNextEffectRef.current = false
      return
    }
    if (visibleCalendarKey) {
      reloadEvents().then(() => setIsInitialLoading(false))
    } else if (!isLoadingCalendars) {
      setCalendarEvents([])
      setIsInitialLoading(false)
    }
  }, [visibleCalendarKey, isLoadingCalendars])

  useEffect(() => {
    const unlisten = listen(CALENDAR_DATA_CHANGED, () => {
      void reloadEvents()
    })
    return () => {
      unlisten.then((fn) => fn())
    }
  }, [])

  const reloadEventsStable = useCallback(() => reloadEvents(), [])

  const value = useMemo<CalEventsContextType>(
    () => ({
      calendarEvents,
      setCalendarEvents,
      currentDateRangeRef,
      activeEvent,
      setActiveEventKey,
      toggleActiveEventKey,
      isInitialLoading,
      reloadEvents: reloadEventsStable,
      addOptimisticEvent,
      resolveOptimisticEvent,
    }),
    [
      calendarEvents,
      activeEvent,
      toggleActiveEventKey,
      isInitialLoading,
      reloadEventsStable,
      addOptimisticEvent,
      resolveOptimisticEvent,
    ],
  )

  return <CalEventsContext.Provider value={value}>{children}</CalEventsContext.Provider>
}
