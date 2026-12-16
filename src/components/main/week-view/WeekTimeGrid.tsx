import { openUrl } from "@tauri-apps/plugin-opener"
import { format, startOfDay, startOfWeek } from "date-fns"
import {
  type ReactNode,
  RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"

import { WeekAllDayBar } from "@/components/events-blocks/week-view/AllDayEventBlock"
import { WeekTimedEvent } from "@/components/events-blocks/week-view/TimedEventBlock"
import { PanCursor } from "@/components/ui/pan-cursor"

import type { TimeFormat } from "@/rpc/bindings"

import { useCalEvents } from "@/contexts/CalEventsContext"
import { useCalendarNavigation, useCalendars } from "@/contexts/CalendarStateContext"
import { useCreateEventGate } from "@/contexts/CreateEventGateContext"
import { useEventDraft } from "@/contexts/EventDraftContext"
import { usePeopleBusy, usePeopleOverlay } from "@/contexts/PeopleOverlayContext"
import { useRecurrenceEdit } from "@/contexts/RecurrenceEditContext"
import { useSettings } from "@/contexts/SettingsContext"

import type { WeekTimedEventLayout } from "@/hooks/cal-events/useDayRangeLayout"
import type { AllDayLaneItem } from "@/hooks/cal-events/useMonthEventLayout"
import type { MonthDay } from "@/hooks/cal-events/useMonthGrid"
import { useMiddleClickPan } from "@/hooks/useMiddleClickPan"
import { useNowPulse } from "@/hooks/useNowPulse"
import { useWeather } from "@/hooks/useWeather"
import { eventKey, withDates, type CalendarEvent } from "@/lib/cal-events"
import { getCalendarColor, solsticeCalendarColor } from "@/lib/calendar-styles"
import { setDraftAnchor } from "@/lib/draft-anchor"
import {
  addDays,
  allDayFromLocalDate,
  formatDateKey,
  formatWallclockTime,
  fromDate,
  getLocalTzid,
  getZoneAbbr,
  withRangeEndWallclockTime,
  withRangeStartWallclockTime,
  type EventTime,
  formatTime,
  toInteropDate,
} from "@/lib/event-time"
import {
  guestAcceptance,
  hasDeclinedGuest,
  isSelfOrganized,
  isDeclinedEvent,
  organizerDeclined,
  roomsDeclined,
  isEventReadonly,
  isPendingEvent,
} from "@/lib/event-utils"
import { cn } from "@/lib/utils"
import { weatherCodeToLabel, weatherSiteUrl } from "@/lib/weather"

import { ChevronDownIcon } from "@/icons/chevron-down"
import { CloudIcon } from "@/icons/cloud"
import { SunIcon } from "@/icons/sun"

import { AllDayContextMenu } from "./AllDayContextMenu"
import { PeopleBusyLayer } from "./PeopleBusyLayer"
import { ScheduledDayContextMenu } from "./ScheduledDayContextMenu"

// Hour-row height adapts to the viewport: taller windows get roomy rows (up to
// MAX), shorter windows compress them (down to MIN) so more of the day fits
// before scrolling. Sized so ~TARGET_VISIBLE_HOURS fit in the viewport.
const MIN_HOUR_HEIGHT = 40
const MAX_HOUR_HEIGHT = 96
const TARGET_VISIBLE_HOURS = 12
export const GUTTER_WIDTH = 48
const DAY_WIDTH_MIN = 120

function computeHourHeight(viewportHeight: number): number {
  const h = Math.round(viewportHeight / TARGET_VISIBLE_HOURS)
  return Math.max(MIN_HOUR_HEIGHT, Math.min(MAX_HOUR_HEIGHT, h))
}

// The current-time line/dot/labels take the theme's --today red — the same
// accent the logo mark and today markers use.
const NOW_LINE_COLOR = "var(--today)"

const DAY_MINUTES = 24 * 60
// Default duration for an event created by clicking an empty time slot.
const DEFAULT_SLOT_MINUTES = 60

// How long to wait after a scroll event before considering the scroll "settled"
// and updating the activeDate based on the scroll position.
const SCROLL_SETTLE_MS = 300

// Column index of the Monday starting the week that contains days[idx]. The day
// array is Monday-aligned, so this is idx minus the Mon-based day-of-week
// (Mon=0 … Sun=6). Used to frame the wide week view as a clean Mon–Sun page with
// Monday flush to the left gutter.
function mondayColIndex(days: MonthDay[], idx: number): number {
  const d = days[idx]?.date
  if (!d) return Math.max(0, idx)
  const dowMon0 = (d.getDay() + 6) % 7
  return Math.max(0, idx - dowMon0)
}

type WeekTimeGridProps = {
  days: MonthDay[]
  timedByDay: Map<string, WeekTimedEventLayout[]>
  allDayItems: AllDayLaneItem[]
  activeEventKey: string | null
  selectedEventKey: string | null
  activeDateKey: string
  scrollContainerRef: RefObject<HTMLDivElement | null>
  onDayClick: (date: Date) => void
  onScrollActiveChange: (date: Date) => void
  onEventClick: (eventKey: string) => void
  draftEvent: CalendarEvent | null
  dimmed: boolean
  /** How many day columns fit in the viewport (Week = 7, 3-Day = 3). */
  visibleDays?: number
}

export function WeekTimeGrid({
  days,
  timedByDay,
  allDayItems,
  activeEventKey,
  selectedEventKey,
  activeDateKey,
  scrollContainerRef,
  onDayClick,
  onScrollActiveChange,
  onEventClick,
  draftEvent,
  dimmed,
  visibleDays = 7,
}: WeekTimeGridProps) {
  const { calendars } = useCalendars()
  const { registerScrollToNow, registerScrollToDate, setNowLineVisible } = useCalendarNavigation()
  const { activeEvent, setActiveEventKey } = useCalEvents()
  // Middle-mouse-button grab-pan (hold & drag, both axes) over the grid.
  const panning = useMiddleClickPan(scrollContainerRef)
  const {
    draftPopoverOpen,
    draftEvent: composeDraft,
    setDraftEvent,
    setDraftPopoverOpen,
    setIsDrafting,
    requestCloseDraft,
    defaultCalendarId,
  } = useEventDraft()
  const { canCreate, promptToConnect } = useCreateEventGate()
  const { requestSave } = useRecurrenceEdit()
  const { timeFormat, extraTimezones, timezoneLabels, allDayVisibleCount, defaultCalendar } =
    useSettings()

  // Free/busy is answered relative to whoever asks, and only Google answers at
  // all — so the question goes through your own Google calendar: your default
  // one if it is one, otherwise your main one.
  const askingSlug =
    calendars.find((c) => c.slug === defaultCalendar && c.provider === "google")?.slug ??
    calendars.find((c) => c.provider === "google" && c.is_primary !== false)?.slug ??
    null
  const { colorOf: overlayColorOf } = usePeopleOverlay()
  const peopleBusy = usePeopleBusy(
    askingSlug,
    days[0]?.date.getTime() ?? 0,
    (days[days.length - 1]?.date.getTime() ?? 0) + 24 * 60 * 60 * 1000,
  )

  // Commit a drag-move/resize: turn the new start/end minutes-of-day into the
  // event's local wallclock times and save (recurring events prompt this/all).
  const handleEventTimeChange = useCallback(
    (event: CalendarEvent, newStartMin: number, newEndMin: number, dayDelta: number) => {
      let range = { start: event.start, end: event.end }
      range = withRangeStartWallclockTime(range, Math.floor(newStartMin / 60), newStartMin % 60)
      range = withRangeEndWallclockTime(range, Math.floor(newEndMin / 60), newEndMin % 60)
      // Dragged onto another day column: shift both ends by that many days,
      // keeping the (possibly also-dragged) time of day.
      const start = dayDelta ? addDays(range.start, dayDelta) : range.start
      const end = dayDelta ? addDays(range.end, dayDelta) : range.end
      requestSave(withDates(event, start, end), event)
    },
    [requestSave],
  )

  // Same drag, but for the in-progress new-event draft tile: update the compose
  // draft's start/end (no save) so dragging/resizing it during creation works
  // and is reflected in the open popover's time pickers.
  const handleDraftTimeChange = useCallback(
    (event: CalendarEvent, newStartMin: number, newEndMin: number, dayDelta: number) => {
      let range = { start: event.start, end: event.end }
      range = withRangeStartWallclockTime(range, Math.floor(newStartMin / 60), newStartMin % 60)
      range = withRangeEndWallclockTime(range, Math.floor(newEndMin / 60), newEndMin % 60)
      const start = dayDelta ? addDays(range.start, dayDelta) : range.start
      const end = dayDelta ? addDays(range.end, dayDelta) : range.end
      setDraftEvent({ ...composeDraft, start, end })
    },
    [composeDraft, setDraftEvent],
  )

  // Gutter holds one hour-label column per zone: the extra zones first, then the
  // local zone closest to the grid (matches Google Calendar). Width scales with
  // the number of columns.
  // Local zone in the left gutter; extra zones in a right gutter (matches
  // Notion/Cron — secondary zones on the right edge).
  const leftZone = getLocalTzid()
  const rightZones = extraTimezones
  const leftGutterWidth = GUTTER_WIDTH
  const rightGutterWidth = GUTTER_WIDTH * rightZones.length

  const N = days.length
  const hasAllDay = allDayItems.length > 0
  const contextTargetRef = useRef<HTMLElement | null>(null)

  // Day-column index range currently scrolled into view (updated on scroll/
  // resize below). The all-day region only ever grows to fit these days, never
  // the taller stacks that may exist on off-screen days in the loaded range.
  const [visibleCols, setVisibleCols] = useState({ start: 0, end: N })

  // Collapse the all-day region when it stacks too many lanes. Collapsed, we
  // render the first few event lanes plus a final row of per-day "N more"
  // tiles, and hide the overflow (matches Google Calendar). Both the collapse
  // decision and the expanded height key off the tallest stack among *visible*
  // days, so a dense off-screen day can't balloon the region.
  const [allDayExpanded, setAllDayExpanded] = useState(false)
  // An item covers day indices [startCol-1, endCol-1); see useDayRangeLayout.
  let maxVisibleAllDayLane = -1
  for (const item of allDayItems) {
    if (item.startCol - 1 < visibleCols.end && item.endCol - 1 > visibleCols.start) {
      if (item.lane > maxVisibleAllDayLane) maxVisibleAllDayLane = item.lane
    }
  }
  const visibleAllDayLaneCount = maxVisibleAllDayLane + 1
  // How many all-day *event* lanes to show before collapsing (user-
  // configurable). The "N more" row doesn't count against this budget.
  const collapsedLanes = allDayVisibleCount
  const canCollapseAllDay = visibleAllDayLaneCount > collapsedLanes
  const allDayCollapsed = canCollapseAllDay && !allDayExpanded
  // Collapsed grid = (event lanes) + (1 extra "more" row). Expanded = all visible lanes.
  const visibleAllDayLanes = allDayCollapsed ? collapsedLanes + 1 : visibleAllDayLaneCount
  const hasVisibleAllDay = hasAllDay && visibleAllDayLanes > 0
  const eventLaneCutoff = allDayCollapsed ? collapsedLanes : visibleAllDayLaneCount
  // Filtering by lane also prevents off-screen items in taller lanes from
  // creating implicit grid rows that would stretch the region's height.
  const visibleAllDayItems = allDayItems.filter((item) => item.lane < eventLaneCutoff)

  // Per-day count of all-day items hidden under the collapsed region.
  const hiddenByDay = (() => {
    if (!allDayCollapsed) return null
    const counts = Array(N).fill(0) as number[]
    for (const item of allDayItems) {
      if (item.lane < eventLaneCutoff) continue
      for (let d = item.startCol - 1; d < item.endCol - 1; d++) {
        if (d >= 0 && d < N) counts[d]++
      }
    }
    return counts
  })()

  // Used to suppress the "update activeDate on scroll" logic during our own programmatic scrolls.
  const ignoreScrollUntilRef = useRef(0)
  const suppressScrollTracking = (durationMs = 500) => {
    ignoreScrollUntilRef.current = Date.now() + durationMs
  }

  // Day width is computed so 7 days fit in the viewport (min-floored).
  // The `ready` flag gates the initial-scroll effect until the width is measured against the real container.
  const [dayWidth, setDayWidth] = useState(180)
  const [dayWidthReady, setDayWidthReady] = useState(false)
  const [hourHeight, setHourHeight] = useState(MAX_HOUR_HEIGHT)
  const hourHeightRef = useRef(hourHeight)
  hourHeightRef.current = hourHeight
  useLayoutEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const update = () => {
      const w = Math.max(
        DAY_WIDTH_MIN,
        (el.clientWidth - leftGutterWidth - rightGutterWidth) / visibleDays,
      )
      setDayWidth(w)
      setHourHeight(computeHourHeight(el.clientHeight))
      setDayWidthReady(true)
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [scrollContainerRef, leftGutterWidth, rightGutterWidth, visibleDays])

  const gridHeight = 24 * hourHeight

  // Adjust scrollLeft when days are prepended, so the viewport stays over the same content.
  // Detect prepend: the previous firstKey must still be present at position `added` in the new array.
  const prevFirstKeyRef = useRef<string | undefined>(days[0]?.dateKey)
  const prevCountRef = useRef(days.length)
  useLayoutEffect(() => {
    const el = scrollContainerRef.current
    const curFirstKey = days[0]?.dateKey
    const prevFirstKey = prevFirstKeyRef.current
    const prevCount = prevCountRef.current
    prevFirstKeyRef.current = curFirstKey
    prevCountRef.current = days.length
    if (!el || !curFirstKey || !prevFirstKey) return
    if (curFirstKey === prevFirstKey) return
    const added = days.length - prevCount
    if (added > 0 && days[added]?.dateKey === prevFirstKey) {
      suppressScrollTracking()
      el.scrollLeft += added * dayWidth
    }
  })

  // Initial scroll (once dayWidth is measured): scrollTop to current time / 08:00, scrollLeft to Monday of activeDate's week.
  const didInitialScrollRef = useRef(false)
  useLayoutEffect(() => {
    if (!dayWidthReady || didInitialScrollRef.current) return
    const el = scrollContainerRef.current
    if (!el) return

    suppressScrollTracking()
    const hasToday = days.some((d) => d.isToday)
    const now = new Date()
    const targetHour = hasToday ? now.getHours() + now.getMinutes() / 60 : 8
    // When today is in view, center the now-line vertically; otherwise show
    // 8:00 near the top.
    el.scrollTop = hasToday
      ? Math.max(0, targetHour * hourHeightRef.current - el.clientHeight / 2)
      : Math.max(0, targetHour * hourHeightRef.current - 16)

    const activeIdx = days.findIndex((d) => d.dateKey === activeDateKey)
    if (activeIdx !== -1) {
      // Frame the wide week view as a clean Mon–Sun page (Monday flush left);
      // the narrow 3-Day view anchors directly on the active day.
      const targetIdx = visibleDays >= 7 ? mondayColIndex(days, activeIdx) : activeIdx
      el.scrollLeft = targetIdx * dayWidth
    }

    didInitialScrollRef.current = true
  }, [dayWidthReady, days, dayWidth, activeDateKey, scrollContainerRef, visibleDays])

  // Smooth-scroll the time grid so the current time sits centered vertically.
  // Registered with the navigation context so the "Today" button / "t" shortcut
  // can jump to now (they only handle horizontal date nav on their own).
  const scrollToNow = useCallback(() => {
    const apply = (behavior: ScrollBehavior) => {
      const el = scrollContainerRef.current
      if (!el) return
      const now = new Date()
      const targetHour = now.getHours() + now.getMinutes() / 60
      el.scrollTo({
        top: Math.max(0, targetHour * hourHeightRef.current - el.clientHeight / 2),
        behavior,
      })
    }
    apply("smooth")
    // Re-center after the all-day region / events reflow settles, so a single
    // click lands the now-line centered instead of low behind the fold.
    setTimeout(() => apply("auto"), 240)
  }, [scrollContainerRef])

  useEffect(() => {
    registerScrollToNow(scrollToNow)
    return () => registerScrollToNow(null)
  }, [registerScrollToNow, scrollToNow])

  // Imperative horizontal scroll to a date (Focus on Today / date navigation).
  // Forced even when the active date is unchanged — after grab-panning the
  // scroll-into-view effect wouldn't re-fire, so the button appeared to do
  // nothing. Frames the active day's Mon–Sun week (Monday flush left) in week view.
  const scrollToDate = useCallback(
    (date: Date) => {
      const key = formatDateKey(date)
      const apply = (behavior: ScrollBehavior) => {
        const el = scrollContainerRef.current
        if (!el) return
        // Re-read on each pass: loading events / infinite-scroll can reflow the
        // day array or nudge scrollLeft between passes, so a single early scroll
        // lands stale (today slipping under the left gutter).
        const currentDays = daysRef.current
        const w = dayWidthRef.current
        const idx = currentDays.findIndex((d) => d.dateKey === key)
        if (idx === -1) return
        const targetIdx = visibleDays >= 7 ? mondayColIndex(currentDays, idx) : idx
        suppressScrollTracking()
        el.scrollTo({ left: targetIdx * w, behavior })
      }
      apply("smooth")
      // Correct for any post-load reflow so a single click lands right.
      setTimeout(() => apply("auto"), 220)
    },
    [scrollContainerRef, visibleDays],
  )

  useEffect(() => {
    registerScrollToDate(scrollToDate)
  }, [registerScrollToDate, scrollToDate])

  // Report whether the current-time line is within the vertical viewport, so the
  // header's Today button can switch to "Focus on Now" when it's scrolled away.
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    const compute = () => {
      const hasToday = daysRef.current.some((d) => d.isToday)
      if (!hasToday) {
        setNowLineVisible(false)
        return
      }
      const now = new Date()
      const nowY = ((now.getHours() * 60 + now.getMinutes()) / 60) * hourHeightRef.current
      const visible = nowY >= el.scrollTop + 8 && nowY <= el.scrollTop + el.clientHeight - 8
      setNowLineVisible(visible)
    }
    compute()
    let raf = 0
    const onScroll = () => {
      if (!raf)
        raf = requestAnimationFrame(() => {
          raf = 0
          compute()
        })
    }
    el.addEventListener("scroll", onScroll, { passive: true })
    const ro = new ResizeObserver(compute)
    ro.observe(el)
    const interval = window.setInterval(compute, 60_000)
    return () => {
      el.removeEventListener("scroll", onScroll)
      ro.disconnect()
      window.clearInterval(interval)
      if (raf) cancelAnimationFrame(raf)
      setNowLineVisible(false)
    }
  }, [scrollContainerRef, setNowLineVisible])

  // NOTE: the now-line is intentionally NOT re-centered on window focus /
  // visibility changes. In the webview those events fire during ordinary use
  // (native chrome, popovers, app switches) and would yank the grid back to
  // "now", losing your scroll position. Only the "Focus on Today" button /
  // "t" shortcut recenter — that's the one intentional path.

  // After initial scroll, whenever activeDate changes to an off-screen day, smooth-scroll it into view.
  // Deps are intentionally only activeDateKey — if we include `days` / `dayWidth`, the effect
  // re-fires on edge-growth and snaps the scroll back to activeDate, breaking free pan.
  const daysRef = useRef(days)
  const dayWidthRef = useRef(dayWidth)
  daysRef.current = days
  dayWidthRef.current = dayWidth

  // Track which day columns are scrolled into view, so the all-day region can
  // size itself to the visible days only (rAF-throttled; also runs on resize).
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    let raf = 0
    const update = () => {
      raf = 0
      const w = dayWidthRef.current
      if (!w) return
      const start = Math.max(0, Math.floor(el.scrollLeft / w))
      const end = start + Math.ceil((el.clientWidth - leftGutterWidth - rightGutterWidth) / w)
      setVisibleCols((prev) => (prev.start === start && prev.end === end ? prev : { start, end }))
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update)
    }
    update()
    el.addEventListener("scroll", onScroll, { passive: true })
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => {
      el.removeEventListener("scroll", onScroll)
      ro.disconnect()
      if (raf) cancelAnimationFrame(raf)
    }
  }, [scrollContainerRef, leftGutterWidth, rightGutterWidth])

  useLayoutEffect(() => {
    if (!didInitialScrollRef.current) return
    const el = scrollContainerRef.current
    if (!el) return
    const currentDays = daysRef.current
    const currentDayWidth = dayWidthRef.current
    const idx = currentDays.findIndex((d) => d.dateKey === activeDateKey)
    if (idx === -1) return

    const columnLeft = leftGutterWidth + idx * currentDayWidth
    const columnRight = columnLeft + currentDayWidth
    const viewportLeft = el.scrollLeft + leftGutterWidth
    const viewportRight = el.scrollLeft + el.clientWidth

    if (columnLeft < viewportLeft - 1 || columnRight > viewportRight + 1) {
      // Bring it into view by framing its Mon–Sun week (Monday flush left) in
      // week view; the narrow 3-Day view pins the active day itself.
      const targetIdx = visibleDays >= 7 ? mondayColIndex(currentDays, idx) : idx
      suppressScrollTracking()
      el.scrollTo({ left: targetIdx * currentDayWidth, behavior: "smooth" })
    }
  }, [activeDateKey, scrollContainerRef, leftGutterWidth, visibleDays])

  // When user stops scrolling, set activeDate to whatever day is the leftmost fully-visible column.
  const activeDateKeyRef = useRef(activeDateKey)
  activeDateKeyRef.current = activeDateKey
  const onScrollActiveChangeRef = useRef(onScrollActiveChange)
  onScrollActiveChangeRef.current = onScrollActiveChange
  useEffect(() => {
    const el = scrollContainerRef.current
    if (!el) return
    let debounceTimer: number | null = null
    let lastScrollLeft = el.scrollLeft

    const onScroll = () => {
      if (Date.now() < ignoreScrollUntilRef.current) return
      if (el.scrollLeft === lastScrollLeft) return // vertical-only scroll
      lastScrollLeft = el.scrollLeft

      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
      debounceTimer = window.setTimeout(() => {
        const currentDays = daysRef.current
        const currentDayWidth = dayWidthRef.current
        if (currentDayWidth === 0 || currentDays.length === 0) return
        const idx = Math.min(
          currentDays.length - 1,
          Math.max(0, Math.ceil(el.scrollLeft / currentDayWidth)),
        )
        const day = currentDays[idx]
        if (!day || day.dateKey === activeDateKeyRef.current) return
        onScrollActiveChangeRef.current(day.date)
      }, SCROLL_SETTLE_MS)
    }

    el.addEventListener("scroll", onScroll, { passive: true })
    return () => {
      el.removeEventListener("scroll", onScroll)
      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
    }
  }, [scrollContainerRef])

  // Re-anchor on resize. When the window width changes, `dayWidth` changes but
  // `scrollLeft` (a pixel offset) does not — so the same offset would land on a
  // different day, shifting "today" rightward or jumping to another week. After
  // each width change we re-pin the viewport to the active day (Monday of its
  // week in week view), suppressing scroll tracking so activeDate doesn't drift.
  const prevAnchorDayWidthRef = useRef(dayWidth)
  useLayoutEffect(() => {
    if (prevAnchorDayWidthRef.current === dayWidth) return
    prevAnchorDayWidthRef.current = dayWidth
    if (!didInitialScrollRef.current) return
    const el = scrollContainerRef.current
    if (!el) return

    const currentDays = daysRef.current
    const activeIdx = currentDays.findIndex((d) => d.dateKey === activeDateKeyRef.current)
    if (activeIdx === -1) return

    // Same anchoring as focus/navigation: Monday flush left in week view, the
    // active day itself in the narrow 3-Day view.
    const idx = visibleDays >= 7 ? mondayColIndex(currentDays, activeIdx) : activeIdx
    suppressScrollTracking()
    el.scrollLeft = idx * dayWidth
  }, [dayWidth, visibleDays, scrollContainerRef])

  const openCreatePopover = (
    day: Date,
    el: HTMLElement,
    opts: { allDay: boolean; startMinutes?: number; endMinutes?: number },
  ) => {
    if (!canCreate) {
      promptToConnect()
      return
    }
    const tzid = getLocalTzid()
    let start: EventTime
    let end: EventTime
    if (opts.allDay) {
      start = allDayFromLocalDate(day)
      end = addDays(start, 1)
    } else {
      const startMin = opts.startMinutes ?? 0
      const endMin = opts.endMinutes ?? startMin + DEFAULT_SLOT_MINUTES
      const dayStartMs = startOfDay(day).getTime()
      start = fromDate(new Date(dayStartMs + startMin * 60_000), tzid)
      end = fromDate(new Date(dayStartMs + endMin * 60_000), tzid)
    }

    setActiveEventKey(null)
    setIsDrafting(false)
    setDraftEvent({
      summary: "",
      description: null,
      start,
      end,
      // The default calendar (Settings, else the primary): the form opens
      // straight away and the calendar can still be changed there.
      calendarId: defaultCalendarId,
      location: null,
      recurrence: null,
      attendees: [],
      busy: true,
      visibility: "default",
    })

    if (!opts.allDay) {
      // Anchor the quick-create card to the SLOT's real rect (the column's
      // width, the slot's top and height) — never a zero-height point at the
      // pointer, which defeats Radix's collision logic and lands the card on
      // top of the slot it just made.
      const rect = el.getBoundingClientRect()
      const startMin = opts.startMinutes ?? 0
      const endMin = opts.endMinutes ?? startMin + DEFAULT_SLOT_MINUTES
      const top = rect.top + (startMin / 60) * hourHeight
      const height = Math.max(8, ((endMin - startMin) / 60) * hourHeight)
      setDraftAnchor({
        getBoundingClientRect: () => new DOMRect(rect.left, top, rect.width, height),
      })
    } else {
      setDraftAnchor(el)
    }
    setDraftPopoverOpen(true)
  }

  // Minutes-from-midnight for a pointer position in a day column, snapped to
  // 15-minute increments and clamped to [0, max].
  const snapMinutesAtY = (el: HTMLElement, clientY: number, max = DAY_MINUTES) => {
    const rect = el.getBoundingClientRect()
    const fraction = (clientY - rect.top) / rect.height
    const snapped = Math.round((fraction * DAY_MINUTES) / 15) * 15
    return Math.max(0, Math.min(max, snapped))
  }

  // Live preview while click-dragging to create an event. `null` when idle.
  const [dragCreate, setDragCreate] = useState<{
    dayKey: string
    startMin: number
    endMin: number
  } | null>(null)
  const dragRef = useRef<{
    el: HTMLElement
    day: Date
    anchorMin: number
    startMin: number
    endMin: number
    clickY: number
    moved: boolean
  } | null>(null)

  // Was a popover open when the current press started? Captured on a window
  // capture-phase pointerdown — which runs *before* Radix dismisses the popover
  // (Radix closes on pointerdown, and React flushes that synchronously, so by
  // the time `mousedown` fires `draftPopoverOpen` already reads false). Reading
  // it here, earliest, lets the first click outside cancel instead of creating.
  const popoverOpenRef = useRef(false)
  popoverOpenRef.current = draftPopoverOpen || !!activeEvent
  // Track the draft separately so a click-away can route through its
  // Add/Discard confirm instead of silently dropping it.
  const draftOpenRef = useRef(false)
  draftOpenRef.current = draftPopoverOpen
  const popoverOpenAtPressRef = useRef(false)
  const draftOpenAtPressRef = useRef(false)
  useEffect(() => {
    const onPointerDown = () => {
      popoverOpenAtPressRef.current = popoverOpenRef.current
      draftOpenAtPressRef.current = draftOpenRef.current
    }
    window.addEventListener("pointerdown", onPointerDown, { capture: true })
    return () => window.removeEventListener("pointerdown", onPointerDown, { capture: true })
  }, [])

  // Mouse-down on an empty slot: begin a draft sized to the default slot, then
  // let dragging grow/shrink it in 15-minute steps. A plain click (no drag)
  // keeps the default length. The editor popover opens on release.
  const startDragCreate = (day: Date, e: React.MouseEvent<HTMLElement>) => {
    // Consume the "was a popover open at press" flags captured at pointerdown.
    const wasPopoverOpen = popoverOpenAtPressRef.current
    const wasDraftOpen = draftOpenAtPressRef.current
    popoverOpenAtPressRef.current = false
    draftOpenAtPressRef.current = false

    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest("[data-event-clickable]")) return
    // First click outside an open popover just dismisses it — don't also start
    // creating another event. A new-event draft routes through its Add/Discard
    // confirm rather than being dropped silently.
    if (wasPopoverOpen) {
      if (wasDraftOpen) {
        requestCloseDraft()
      } else {
        setActiveEventKey(null)
      }
      return
    }
    if (!canCreate) {
      promptToConnect()
      return
    }
    e.preventDefault()

    const el = e.currentTarget
    const anchorMin = snapMinutesAtY(el, e.clientY, DAY_MINUTES - DEFAULT_SLOT_MINUTES)
    dragRef.current = {
      el,
      day,
      anchorMin,
      startMin: anchorMin,
      endMin: anchorMin + DEFAULT_SLOT_MINUTES,
      clickY: e.clientY,
      moved: false,
    }
    document.body.style.userSelect = "none"

    const onMove = (ev: MouseEvent) => {
      const d = dragRef.current
      if (!d) return
      const cur = snapMinutesAtY(d.el, ev.clientY)
      if (cur === d.anchorMin && !d.moved) return // not a drag yet
      const startMin = Math.min(d.anchorMin, cur)
      let endMin = Math.max(d.anchorMin, cur)
      if (endMin - startMin < 15) endMin = startMin + 15
      d.startMin = startMin
      d.endMin = endMin
      d.moved = true
      // The dragged selection preview only appears once an actual drag starts.
      setDragCreate({ dayKey: formatDateKey(d.day), startMin, endMin })
    }

    const onUp = () => {
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
      document.body.style.userSelect = ""
      const d = dragRef.current
      dragRef.current = null
      setDragCreate(null)
      // Only a real drag creates here; a plain single click does nothing
      // (double-click creates a default slot — see onDoubleClick below).
      if (!d || !d.moved) return
      openCreatePopover(d.day, d.el, {
        allDay: false,
        startMinutes: d.startMin,
        endMinutes: d.endMin,
      })
    }

    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
  }

  // Double-click an empty slot to create a default-length event there.
  const handleDoubleClickCreate = (day: Date, e: React.MouseEvent<HTMLElement>) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest("[data-event-clickable]")) return
    if (!canCreate) {
      promptToConnect()
      return
    }
    const el = e.currentTarget
    const startMinutes = snapMinutesAtY(el, e.clientY, DAY_MINUTES - DEFAULT_SLOT_MINUTES)
    openCreatePopover(day, el, { allDay: false, startMinutes })
  }

  const totalContentWidth = leftGutterWidth + N * dayWidth + rightGutterWidth
  const dayGridCols = `${leftGutterWidth}px repeat(${N}, ${dayWidth}px) ${rightGutterWidth}px`

  return (
    // `isolate`: the grid's own z-ladder (tiles ≤40, now-line 41–42, gutters 45,
    // header 60) stays inside this box and never rises above sheets or dialogs.
    <div ref={scrollContainerRef} className="isolate h-full w-full min-w-0 overflow-auto">
      <PanCursor active={panning} />
      <div style={{ width: totalContentWidth, minHeight: "100%" }}>
        {/* Zone 1+2: Day headers + all-day bars share one grid so column tracks
            line up exactly with the time grid below. */}
        <div
          className="group sticky top-0 z-[60] bg-surface-grid grid"
          style={{
            gridTemplateColumns: dayGridCols,
            // When expanded, an extra row holds the per-column "Show less".
            gridTemplateRows: hasVisibleAllDay
              ? `auto repeat(${visibleAllDayLanes}, minmax(18px, auto))${
                  canCollapseAllDay && allDayExpanded ? " minmax(18px, auto)" : ""
                }`
              : "auto",
          }}
        >
          {/* Gutter spacer — sticky left, spans all rows. Holds the all-day
              expand/collapse toggle when the region overflows. */}
          <div
            className="sticky left-0 z-30 bg-surface-grid border-r border-b border-divider relative"
            style={{ gridColumn: 1, gridRow: "1 / -1" }}
          >
            {/* Local zone label, aligned to the bottom of the day-header strip. */}
            <div className="absolute bottom-1 inset-x-0 flex">
              <span
                className="text-[9px] tracking-[0.08em] uppercase text-muted-foreground text-right pr-1.5 truncate"
                style={{ width: GUTTER_WIDTH }}
                title={leftZone}
              >
                {timezoneLabels[leftZone] || getZoneAbbr(leftZone)}
              </span>
            </div>
          </div>
          <DayHeaders
            days={days}
            activeDateKey={activeDateKey}
            dimmed={dimmed}
            onDayClick={onDayClick}
          />
          {rightZones.length > 0 && (
            <div
              className="sticky right-0 z-30 bg-surface-grid border-l border-b border-divider relative"
              style={{ gridColumn: N + 2, gridRow: "1 / -1" }}
            >
              <div className="absolute bottom-1 inset-x-0 flex">
                {rightZones.map((tz) => (
                  <span
                    key={tz}
                    className="text-[9px] tracking-[0.08em] uppercase text-muted-foreground text-left pl-1.5 truncate"
                    style={{ width: GUTTER_WIDTH }}
                    title={tz}
                  >
                    {timezoneLabels[tz] || getZoneAbbr(tz)}
                  </span>
                ))}
              </div>
            </div>
          )}
          {hasVisibleAllDay && (
            <>
              {/* Per-day backgrounds for the all-day region */}
              {days.map((day, i) => (
                <AllDayContextMenu
                  key={`${day.dateKey}-allday-bg`}
                  onCreateEvent={() =>
                    openCreatePopover(day.date, contextTargetRef.current!, { allDay: true })
                  }
                >
                  <div
                    className={cn(
                      "border-r border-b border-divider",
                      day.isWeekend && "bg-weekend",
                    )}
                    style={{ gridColumn: i + 2, gridRow: "2 / -1" }}
                    onContextMenu={(e) => {
                      contextTargetRef.current = e.currentTarget
                    }}
                  />
                </AllDayContextMenu>
              ))}
              {visibleAllDayItems.map((item) => {
                const key = eventKey(item.event)

                return (
                  <WeekAllDayBar
                    key={key}
                    item={item}
                    colOffset={1}
                    rowOffset={1}
                    gutterWidth={leftGutterWidth}
                    highlighted={key === activeEventKey || key === selectedEventKey}
                    isPending={isPendingEvent(item.event, calendars)}
                    isDeclined={isDeclinedEvent(item.event, calendars)}
                    declinedByGuest={hasDeclinedGuest(item.event) || roomsDeclined(item.event)}
                    isDraft={item.event === draftEvent}
                    dimmed={dimmed}
                    onClick={() => onEventClick(key)}
                  />
                )
              })}
              {/* Per-day "N more" tiles fill the final lane when collapsed.
                  Clicking any of them expands the whole all-day region. */}
              {hiddenByDay?.map((count, i) =>
                count > 0 ? (
                  <button
                    key={`${days[i].dateKey}-more`}
                    type="button"
                    onClick={() => setAllDayExpanded(true)}
                    className={cn(
                      "flex items-center px-1.5 text-[10px] text-muted-foreground numerical",
                      "truncate text-left rounded cursor-default hover:bg-secondary-hover",
                    )}
                    style={{ gridColumn: i + 2, gridRow: eventLaneCutoff + 2 }}
                  >
                    {count} more
                  </button>
                ) : null,
              )}
              {/* Expanded: a "Show less" control in every day column (not just a
                  single gutter arrow), matching the per-column "N more". */}
              {canCollapseAllDay &&
                allDayExpanded &&
                days.map((day, i) => (
                  <button
                    key={`${day.dateKey}-less`}
                    type="button"
                    onClick={() => setAllDayExpanded(false)}
                    title="Show less"
                    className={cn(
                      "flex items-center gap-1 px-1.5 text-[10px] text-muted-foreground",
                      "text-left rounded cursor-default hover:bg-secondary-hover",
                    )}
                    style={{ gridColumn: i + 2, gridRow: visibleAllDayLaneCount + 2 }}
                  >
                    <ChevronDownIcon className="size-3 rotate-180 shrink-0" />
                    <span className="truncate">Show less</span>
                  </button>
                ))}
            </>
          )}
        </div>

        {/* Zone 3: Time grid (horizontally and vertically scrollable) */}
        <div
          className="grid relative"
          style={{ gridTemplateColumns: dayGridCols, height: gridHeight }}
        >
          <div className="sticky left-0 z-[45] bg-surface-grid border-r border-divider flex">
            <TimeGutter
              timeFormat={timeFormat}
              tzid={leftZone}
              hourHeight={hourHeight}
              gridHeight={gridHeight}
              align="right"
            />
          </div>
          {days.map((day) => (
            <ScheduledDayContextMenu
              key={day.dateKey}
              onCreateEvent={(el, clickY) => {
                const startMinutes = snapMinutesAtY(el, clickY, DAY_MINUTES - DEFAULT_SLOT_MINUTES)
                openCreatePopover(day.date, el, { allDay: false, startMinutes })
              }}
            >
              <div
                className={cn(
                  "relative border-r border-divider cursor-default",
                  // No fill for the selected day: its header carries a red top
                  // line and a red date instead (see the day header).
                  day.isWeekend && "bg-weekend",
                )}
                style={
                  {
                    "--day-bg": day.isWeekend ? "var(--weekend)" : "var(--background)",
                    // Solid hour lines, plus a lighter line at each half hour.
                    backgroundImage: [
                      `repeating-linear-gradient(to bottom, transparent 0, transparent ${hourHeight - 1}px, var(--divider) ${hourHeight - 1}px, var(--divider) ${hourHeight}px)`,
                      `repeating-linear-gradient(to bottom, transparent 0, transparent ${hourHeight / 2 - 0.5}px, color-mix(in srgb, var(--divider) 22%, transparent) ${hourHeight / 2 - 0.5}px, color-mix(in srgb, var(--divider) 22%, transparent) ${hourHeight / 2 + 0.5}px, transparent ${hourHeight / 2 + 0.5}px, transparent ${hourHeight}px)`,
                    ].join(", "),
                  } as React.CSSProperties
                }
                onMouseDown={(e) => startDragCreate(day.date, e)}
                onDoubleClick={(e) => handleDoubleClickCreate(day.date, e)}
              >
                {/* Somebody else's commitments, if you're looking at anyone —
                    behind your own events, and never clickable. */}
                <PeopleBusyLayer
                  people={peopleBusy}
                  colorOf={overlayColorOf}
                  dayStartMs={day.date.getTime()}
                  hourHeight={hourHeight}
                  timeFormat={timeFormat}
                />
                {dragCreate?.dayKey === day.dateKey && (
                  <DragCreatePreview
                    startMin={dragCreate.startMin}
                    endMin={dragCreate.endMin}
                    timeFormat={timeFormat}
                    hourHeight={hourHeight}
                    color={solsticeCalendarColor(
                      getCalendarColor(calendars.find((c) => c.slug === defaultCalendarId)),
                    )}
                  />
                )}
                {day.isToday && <NowDot hourHeight={hourHeight} />}
                {(timedByDay.get(day.dateKey) ?? []).map((layout) => {
                  const key = eventKey(layout.event)

                  return (
                    <WeekTimedEvent
                      key={key}
                      layout={layout}
                      hourHeight={hourHeight}
                      highlighted={key === activeEventKey || key === selectedEventKey}
                      isPending={isPendingEvent(layout.event, calendars)}
                      isDeclined={isDeclinedEvent(layout.event, calendars)}
                      declinedByGuest={
                        hasDeclinedGuest(layout.event) || roomsDeclined(layout.event)
                      }
                      organizerDeclined={organizerDeclined(layout.event)}
                      acceptance={
                        isSelfOrganized(layout.event, calendars)
                          ? guestAcceptance(layout.event)
                          : "none"
                      }
                      isDraft={layout.event === draftEvent}
                      dimmed={dimmed}
                      dayWidth={dayWidth}
                      onEventClick={onEventClick}
                      onTimeChange={
                        layout.event === draftEvent
                          ? handleDraftTimeChange
                          : isEventReadonly(layout.event, calendars)
                            ? undefined
                            : handleEventTimeChange
                      }
                    />
                  )
                })}
              </div>
            </ScheduledDayContextMenu>
          ))}

          {/* Right gutter: extra-zone hour labels, sticky to the right edge. */}
          {rightZones.length > 0 && (
            <div
              className="sticky right-0 z-[45] bg-surface-grid border-l border-divider flex"
              style={{ gridColumn: N + 2 }}
            >
              {rightZones.map((tz) => (
                <TimeGutter
                  key={tz}
                  timeFormat={timeFormat}
                  tzid={tz}
                  hourHeight={hourHeight}
                  gridHeight={gridHeight}
                  align="left"
                />
              ))}
            </div>
          )}

          {/* One continuous now-line across all day columns, with the current
              time in the left gutter (local) and right gutter (extra zones). */}
          <NowLine
            timeFormat={timeFormat}
            leftZone={leftZone}
            rightZones={rightZones}
            leftGutterWidth={leftGutterWidth}
            rightGutterWidth={rightGutterWidth}
            hourHeight={hourHeight}
          />
        </div>
      </div>
    </div>
  )
}

// Live block shown while click-dragging to create an event.
function DragCreatePreview({
  startMin,
  endMin,
  timeFormat,
  hourHeight,
  color,
}: {
  startMin: number
  endMin: number
  timeFormat: TimeFormat
  hourHeight: number
  /** The default calendar's color: the preview looks like the event to be. */
  color: string
}) {
  const top = (startMin / DAY_MINUTES) * 100
  const height = ((endMin - startMin) / DAY_MINUTES) * 100
  const mins = endMin - startMin
  const label =
    `${formatWallclockTime(Math.floor(startMin / 60), startMin % 60, timeFormat)} – ` +
    `${formatWallclockTime(Math.floor(endMin / 60) % 24, endMin % 60, timeFormat)}`
  const duration =
    mins < 60
      ? `${mins} min`
      : mins % 60 === 0
        ? `${mins / 60} h`
        : `${Math.floor(mins / 60)} h ${mins % 60} min`
  const px = (mins / 60) * hourHeight
  return (
    <div
      className="absolute left-0.5 right-1 z-30 flex flex-col overflow-hidden rounded-[7px] px-2 py-1 pointer-events-none"
      style={{
        top: `${top}%`,
        height: `${height}%`,
        backgroundColor: `color-mix(in srgb, ${color} 22%, var(--event-surface))`,
        boxShadow: `inset 0 0 0 1.5px ${color}, 0 6px 18px rgb(0 0 0 / 0.12)`,
        color: `color-mix(in srgb, ${color} 55%, var(--event-ink))`,
      }}
    >
      {px >= 34 && <span className="text-xs font-semibold leading-4 truncate">New event</span>}
      <span className="text-[11px] font-medium leading-4 numerical opacity-80 truncate">
        {label}
      </span>
      {px >= 56 && (
        <span className="text-[11px] leading-4 numerical opacity-60 truncate">{duration}</span>
      )}
    </div>
  )
}

// One continuous current-time line spanning all day columns. The time shows in
// the left gutter (local zone) and, when present, the right gutter (extra zones).
function NowLine({
  timeFormat,
  leftZone,
  rightZones,
  leftGutterWidth,
  rightGutterWidth,
  hourHeight,
}: {
  timeFormat: TimeFormat
  leftZone: string
  rightZones: string[]
  leftGutterWidth: number
  rightGutterWidth: number
  hourHeight: number
}) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(id)
  }, [])

  // Pixel-exact: the same coordinate system as the hour rules.
  const lineTop = ((now.getHours() * 60 + now.getMinutes()) / 60) * hourHeight
  // Live time keeps the minutes (e.g. "12:46").
  const fmt = (tz: string) =>
    new Intl.DateTimeFormat("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: timeFormat === "12h" ? "h12" : "h23",
      timeZone: tz,
    })
      .format(now)
      .replace(/^0(\d)/, "$1")

  return (
    <>
      {/* The 1px rule lives in the same layer/box as the day columns (the
          gutters and rails are excluded via left/right), pixel-positioned in
          the hour-rule coordinate system. z-[41]: above the whole tile cascade (capped at 40), below
          the sticky gutters (z-45) so, when the days scroll sideways, the
          line passes under the time column instead of crossing it. The dot is
          NOT here — it's a child of today's column (see NowDot). */}
      <div
        className="absolute z-[41] pointer-events-none border-t"
        style={{
          top: lineTop,
          height: 1,
          left: leftGutterWidth,
          right: rightGutterWidth,
          borderColor: NOW_LINE_COLOR,
        }}
      />

      {/* Live time labels in the gutters (sticky, above the gutter surface at
          z-45 but below the sticky header band at z-60, so they slide under
          the all-day section instead of drawing over it). */}
      <div
        className="absolute inset-x-0 z-[46] flex items-center pointer-events-none"
        style={{ top: lineTop, height: 1 }}
      >
        {/* The time as a solid pill on the line, white on the now-line red,
            4px in from the grid (the design's week view). The 1px row's
            items-center already centres it on the line: no translate, or it
            rides half its height above. */}
        <span
          className="sticky left-0 flex shrink-0 justify-end pr-1"
          style={{ width: leftGutterWidth }}
        >
          <NowPill color={NOW_LINE_COLOR}>{fmt(leftZone)}</NowPill>
        </span>
        <div className="grow" />
        {rightZones.length > 0 && (
          <div className="sticky right-0 flex shrink-0" style={{ width: rightGutterWidth }}>
            {rightZones.map((tz) => (
              <span key={tz} className="flex pl-1" style={{ width: GUTTER_WIDTH }}>
                <NowPill color={NOW_LINE_COLOR}>{fmt(tz)}</NowPill>
              </span>
            ))}
          </div>
        )}
      </div>
    </>
  )
}

/** The 11px disc marking "now" — rendered INSIDE today's column (which is
 * position: relative), sitting 65% inside today and 35% over
 * yesterday's edge, stable no matter how the column pitch rounds. Vertically it centres on the 1px now-line:
 * top = lineTop - (D - 1) / 2. Same z band as the line, below sticky chrome. */
function NowDot({ hourHeight }: { hourHeight: number }) {
  const D = 11
  const [minutes, setMinutes] = useState(() => {
    const d = new Date()
    return d.getHours() * 60 + d.getMinutes()
  })
  useEffect(() => {
    const id = setInterval(() => {
      const d = new Date()
      setMinutes(d.getHours() * 60 + d.getMinutes())
    }, 60_000)
    return () => clearInterval(id)
  }, [])
  // Ripple for ~2s when the toolbar's "Now" recenters the view.
  const pulse = useNowPulse()
  const lineTop = (minutes / 60) * hourHeight
  const box = {
    top: lineTop - (D - 1) / 2,
    // 65% of the disc inside today's column, 35% over yesterday's edge.
    left: -(D * 0.35),
    width: D,
    height: D,
    borderRadius: "50%",
  }
  return (
    <>
      {pulse > 0 &&
        [0, 650, 1300].map((delay) => (
          <span
            key={`${pulse}-${delay}`}
            className="absolute z-[47] pointer-events-none"
            style={{
              ...box,
              backgroundColor: NOW_LINE_COLOR,
              opacity: 0,
              animation: `now-ripple 900ms ease-out ${delay}ms forwards`,
            }}
          />
        ))}
      {/* Above the 1px rule (41) and the sticky gutters (45), so the disc
          bleeds over the time column's edge while the line stays under it;
          below the header/all-day band (60), so it hides when the current
          time scrolls under the header. */}
      <span
        className="absolute z-[47] pointer-events-none"
        style={{ ...box, backgroundColor: NOW_LINE_COLOR }}
      />
    </>
  )
}

// One hour-label column for a single zone. Each gridline `h` marks local hour
// `h`; the label is that instant rendered in `tzid`, so other zones show their
// own (possibly offset/half-hour) wall-clock time.
function TimeGutter({
  timeFormat,
  tzid,
  hourHeight,
  gridHeight,
  align = "right",
}: {
  timeFormat: TimeFormat
  tzid: string
  hourHeight: number
  gridHeight: number
  align?: "left" | "right"
}) {
  // The gridline label nearest the now-line is suppressed so the red live time
  // never collides with an hour label in the same gutter.
  const [nowMinutes, setNowMinutes] = useState(() => {
    const d = new Date()
    return d.getHours() * 60 + d.getMinutes()
  })
  useEffect(() => {
    const id = setInterval(() => {
      const d = new Date()
      setNowMinutes(d.getHours() * 60 + d.getMinutes())
    }, 60_000)
    return () => clearInterval(id)
  }, [])
  const fmt = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hourCycle: timeFormat === "12h" ? "h12" : "h23",
    timeZone: tzid,
  })
  // Gridlines are on the hour, so drop ":00" and show just the hour (e.g. "14",
  // "2 PM"). Half-hour-offset zones still show minutes (e.g. "14:30").
  const labelFor = (d: Date) => {
    const parts = fmt.formatToParts(d)
    const hour = parts.find((p) => p.type === "hour")?.value ?? ""
    const minute = parts.find((p) => p.type === "minute")?.value ?? "00"
    const period = parts.find((p) => p.type === "dayPeriod")?.value
    const suffix = period ? ` ${period}` : ""
    return minute === "00" ? `${hour}${suffix}` : `${hour}:${minute}${suffix}`
  }
  return (
    <div className="relative shrink-0" style={{ height: gridHeight, width: GUTTER_WIDTH }}>
      {Array.from({ length: 23 }, (_, i) => i + 1).map((h) => {
        const d = new Date()
        d.setHours(h, 0, 0, 0)
        // Hide any label near the now-line: the red live time is ~10px tall
        // centred on the line, so a label is only shown once it clears the
        // red pill entirely plus breathing room — a half-covered gray label
        // peeking out reads as a glitch.
        if (Math.abs(h * 60 - nowMinutes) * (hourHeight / 60) < 22) return null
        return (
          <span
            key={h}
            className={cn(
              "absolute text-[10px] text-muted-foreground numerical leading-none -translate-y-1/2 select-none",
              align === "left" ? "left-1.5" : "right-1.5",
            )}
            style={{ top: h * hourHeight }}
          >
            {labelFor(d)}
          </span>
        )
      })}
    </div>
  )
}

const DayHeaders = ({
  days,
  activeDateKey,
  dimmed,
  onDayClick,
}: {
  days: MonthDay[]
  activeDateKey: string
  dimmed: boolean
  onDayClick: (date: Date) => void
}) => {
  const { forecast, location } = useWeather()
  const { weatherUnit } = useSettings()

  return days.map((day) => {
    const w = forecast.get(day.dateKey)
    return (
      <div
        key={day.dateKey}
        className={cn(
          "flex items-start justify-between border-r border-divider px-2 pt-1.5 pb-1 cursor-default numerical",
          day.isWeekend && "bg-weekend",
          // The selected day: a thin ink line across the top of its column (red is
          // kept for today and the now line).
          day.dateKey === activeDateKey && "shadow-[inset_0_2px_0_var(--foreground)]",
        )}
        style={{ gridRow: 1 }}
        onClick={() => onDayClick(day.date)}
      >
        <div className="flex flex-col">
          <span
            className={cn(
              "text-[11px] font-semibold tracking-[0.06em] uppercase leading-4",
              day.isToday
                ? "text-today"
                : day.dateKey === activeDateKey
                  ? "text-foreground"
                  : "text-muted-foreground",
            )}
          >
            {format(day.date, "EEE")}
          </span>
          {/* Today's number sits in a filled clay square (same 24px line, so
              the header keeps its height). */}
          <span
            className={cn(
              "leading-6 tracking-[-0.02em] self-start",
              day.isToday
                ? "text-[19px] font-semibold bg-today text-white rounded-[7px] min-w-[30px] px-1 text-center -ml-px"
                : day.dateKey === activeDateKey
                  ? "text-[22px] font-bold text-foreground"
                  : "text-[22px] font-medium",
              dimmed && "opacity-50",
            )}
          >
            {format(day.date, "d")}
          </span>
        </div>

        {w && (
          <button
            type="button"
            className="flex items-center gap-1 text-[10px] text-muted-foreground leading-none cursor-pointer hover:text-foreground transition-colors"
            title={`${weatherCodeToLabel(w.code)}${location ? ` in ${location.label}` : ""} — open forecast`}
            onClick={(e) => {
              e.stopPropagation()
              void openUrl(weatherSiteUrl(location, weatherUnit))
            }}
          >
            {w.code <= 1 ? (
              <SunIcon className="size-3.5 shrink-0" />
            ) : (
              <CloudIcon className="size-3.5 shrink-0" />
            )}
            <span>
              {w.tempMax}° / {w.tempMin}°
            </span>
          </button>
        )}
      </div>
    )
  })
}

/** The current time in a gutter: white bold figures on a small solid pill. */
function NowPill({ color, children }: { color: string; children: ReactNode }) {
  return (
    <span
      className="rounded-[5px] px-[5px] py-px text-[11px] font-semibold leading-[15px] text-white numerical whitespace-nowrap"
      style={{ backgroundColor: color }}
    >
      {children}
    </span>
  )
}
