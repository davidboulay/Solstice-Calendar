import { startOfDay } from "date-fns"
import { useMemo } from "react"

import { eventKey, type CalendarEvent } from "@/lib/cal-events"
import type { Calendar } from "@/lib/cal-source"
import { getCalendarColor } from "@/lib/calendar-styles"
import { isAllDay } from "@/lib/event-time"
import { DAY_MINUTES, daysDiff, MS_PER_DAY } from "@/lib/time"

import type { AllDayLaneItem } from "./useMonthEventLayout"
import type { MonthDay } from "./useMonthGrid"

export type WeekEventDisplayMode = "xs" | "sm" | "md" | "lg"

export type WeekTimedEventLayout = {
  event: CalendarEvent
  calendarColor: string | null
  top: number
  height: number
  column: number
  totalColumns: number
  /** How many columns (including its own) the event may span to the right —
   * i.e. free adjacent columns it can expand into (Google-style). */
  span: number
  durationMinutes: number
  displayMode: WeekEventDisplayMode
  /** When the same event exists on 2+ calendars it's collapsed into one tile;
   * these are the per-calendar accent colors (display order) for a split accent.
   * Undefined/absent for a normal single-calendar event. */
  mergedColors?: string[]
}

export type DayRangeLayout = {
  allDayItems: AllDayLaneItem[]
  maxAllDayLane: number
  timedByDay: Map<string, WeekTimedEventLayout[]>
}

/** Returns top and height as percentages (0–100) of the visible range */
function computeTimedPosition(
  event: CalendarEvent,
  rangeStartMin: number,
  rangeMinutes: number,
): { top: number; height: number; durationMinutes: number } {
  // Pre-computed at the EventTime → CalendarEvent boundary; expressed in
  // the viewer's local zone (matches Google/Apple calendar UIs).
  const { startLocalMinutes, endLocalMinutes, firstDayMs, endDayMs } = event.dateInfo

  // If event spans midnight, clamp end to end of day
  const durationMinutes =
    endDayMs > firstDayMs ? DAY_MINUTES - startLocalMinutes : endLocalMinutes - startLocalMinutes

  const top = ((startLocalMinutes - rangeStartMin) / rangeMinutes) * 100
  const height = (durationMinutes / rangeMinutes) * 100

  return { top, height, durationMinutes }
}

// Pick how much of the event's text fits given its rendered height. As an
// event gets shorter we degrade gracefully: full title + time at normal size →
// title + time at a smaller size → title only. Heights here track HOUR_HEIGHT
// (72px): e.g. a 30-min event is 36px tall, a 50-min one is 60px.
function displayModeFor(durationMinutes: number): WeekEventDisplayMode {
  if (durationMinutes < 30) return "xs" // title only
  if (durationMinutes < 50) return "sm" // title + time, smaller font
  if (durationMinutes < 90) return "md" // title + time, normal font
  return "lg" // title (up to 2 lines) + time
}

/** Tolerance for float precision when comparing positions derived from minute-based math */
const OVERLAP_EPS = 1e-5

/** Assign overlap columns using a greedy sweep-line algorithm */
function assignOverlapColumns(events: WeekTimedEventLayout[]) {
  if (events.length === 0) return

  // Sort by top, then by height descending, then by a stable event-identity
  // key. The identity tiebreaker is essential: without it, two events with the
  // same start and duration compared equal, so their column order followed the
  // input array order — and when a reload returned them in a different order
  // they'd swap columns, causing the visible "flip-flopping" every sync.
  events.sort(
    (a, b) =>
      a.top - b.top || b.height - a.height || eventKey(a.event).localeCompare(eventKey(b.event)),
  )

  // Build collision groups: events that transitively overlap
  const groups: WeekTimedEventLayout[][] = []
  let currentGroup: WeekTimedEventLayout[] = [events[0]]
  let groupEnd = events[0].top + events[0].height

  for (let i = 1; i < events.length; i++) {
    const ev = events[i]
    if (ev.top + OVERLAP_EPS < groupEnd) {
      // Overlaps with current group
      currentGroup.push(ev)
      groupEnd = Math.max(groupEnd, ev.top + ev.height)
    } else {
      groups.push(currentGroup)
      currentGroup = [ev]
      groupEnd = ev.top + ev.height
    }
  }
  groups.push(currentGroup)

  // For each group, pack events into columns, then let each expand into free
  // columns to its right (so a tile with empty space beside it uses it).
  for (const group of groups) {
    const colEvents: WeekTimedEventLayout[][] = [] // events per column
    for (const ev of group) {
      let col = 0
      // Find the first column whose events have all ended by ev.top.
      while (
        col < colEvents.length &&
        colEvents[col].some((o) => o.top + o.height > ev.top + OVERLAP_EPS)
      ) {
        col++
      }
      ev.column = col
      if (col >= colEvents.length) colEvents.push([])
      colEvents[col].push(ev)
    }
    const totalColumns = colEvents.length
    const overlaps = (a: WeekTimedEventLayout, b: WeekTimedEventLayout) =>
      a.top < b.top + b.height - OVERLAP_EPS && a.top + a.height > b.top + OVERLAP_EPS
    for (const ev of group) {
      ev.totalColumns = totalColumns
      // Expand right until a column holds an event overlapping this one in time.
      let span = 1
      for (let c = ev.column + 1; c < totalColumns; c++) {
        if (colEvents[c].some((o) => overlaps(o, ev))) break
        span++
      }
      ev.span = span
    }
  }
}

/** Collapse duplicates of the same event on different calendars into a single
 * tile (a shared meeting synced to two of your calendars shouldn't render as two
 * identical side-by-side tiles). "Same" = identical summary + top + height. The
 * kept "primary" — what a click/edit targets — is the writable copy if any,
 * else the earliest in calendar/display order. `mergedColors` carries each
 * calendar's accent color so the tile can show a split accent. */
function collapseDuplicateEvents(
  layouts: WeekTimedEventLayout[],
  calMap: Map<string, Calendar>,
  orderIndex: Map<string, number>,
): WeekTimedEventLayout[] {
  const groups = new Map<string, WeekTimedEventLayout[]>()
  for (const l of layouts) {
    const key = `${l.event.summary}|${Math.round(l.top * 1000)}|${Math.round(l.height * 1000)}`
    const g = groups.get(key)
    if (g) g.push(l)
    else groups.set(key, [l])
  }

  const rank = (l: WeekTimedEventLayout) =>
    orderIndex.get(l.event.calendar_slug) ?? Number.MAX_SAFE_INTEGER
  const isWritable = (l: WeekTimedEventLayout) => !calMap.get(l.event.calendar_slug)?.read_only

  const out: WeekTimedEventLayout[] = []
  for (const g of groups.values()) {
    if (g.length < 2) {
      out.push(...g)
      continue
    }
    // 2+ visually-identical events (same summary + start + duration): the same
    // meeting reaching you through multiple calendars/rooms, or duplicate
    // recurring series. Collapse to one tile so it never renders twice — even
    // on a single calendar (e.g. a stale + live series both booking the room).
    // Primary: prefer a writable copy, then the earliest display order.
    const primary = [...g].sort((a, b) => {
      const w = Number(isWritable(b)) - Number(isWritable(a))
      return w !== 0 ? w : rank(a) - rank(b)
    })[0]
    // Accent colors, one per distinct calendar color, in display order. Only a
    // genuine multi-calendar overlap gets the split accent; a same-calendar
    // duplicate keeps its single color.
    const seen = new Set<string>()
    const mergedColors: string[] = []
    for (const l of [...g].sort((a, b) => rank(a) - rank(b))) {
      const c = l.calendarColor ?? "var(--primary)"
      if (!seen.has(c)) {
        seen.add(c)
        mergedColors.push(c)
      }
    }
    out.push(mergedColors.length > 1 ? { ...primary, mergedColors } : primary)
  }
  return out
}

export function useDayRangeLayout(
  days: MonthDay[],
  events: CalendarEvent[],
  calendars: Calendar[],
): DayRangeLayout {
  return useMemo(() => {
    const calMap = new Map<string, Calendar>()
    for (const cal of calendars) {
      calMap.set(cal.slug, cal)
    }

    const N = days.length
    if (N === 0) {
      return { allDayItems: [], maxAllDayLane: -1, timedByDay: new Map() }
    }

    const rangeStartMs = startOfDay(days[0].date).getTime()
    const rangeLastDayMs = startOfDay(days[N - 1].date).getTime()
    const rangeExclEndMs = rangeLastDayMs + MS_PER_DAY

    const rangeStartMin = 0
    const rangeMinutes = DAY_MINUTES

    const allDayItems: AllDayLaneItem[] = []
    const timedByDay = new Map<string, WeekTimedEventLayout[]>()
    for (const day of days) {
      timedByDay.set(day.dateKey, [])
    }

    for (const event of events) {
      const { firstDayMs: firstMs, lastDayMs: lastMs } = event.dateInfo
      const calendarColor = getCalendarColor(calMap.get(event.calendar_slug))

      if (isAllDay(event.start)) {
        // Check overlap with range
        if (firstMs > rangeLastDayMs || lastMs < rangeStartMs) continue

        const clampedFirstMs = Math.max(firstMs, rangeStartMs)
        const clampedLastMs = Math.min(lastMs, rangeLastDayMs)

        const startCol = daysDiff(clampedFirstMs, rangeStartMs) + 1
        const endCol = daysDiff(clampedLastMs, rangeStartMs) + 2

        allDayItems.push({
          event,
          calendarColor,
          startCol,
          endCol,
          lane: 0,
          isStart: firstMs >= rangeStartMs,
          isEnd: lastMs <= rangeLastDayMs,
        })
      } else {
        const spanning = lastMs - firstMs >= MS_PER_DAY

        if (spanning) {
          // Multi-day timed events ride in the all-day bar. They were drawn as a
          // band across the grid for a while, which was honest about their hours
          // and too loud to live with — a three-day event painted over three
          // columns buries the meetings inside it. The bar keeps them out of the
          // way; `timedStart` keeps them honest by showing when they begin.
          if (firstMs > rangeLastDayMs || lastMs < rangeStartMs) continue

          const clampedFirstMs = Math.max(firstMs, rangeStartMs)
          const clampedLastMs = Math.min(lastMs, rangeLastDayMs)

          allDayItems.push({
            event,
            calendarColor,
            startCol: daysDiff(clampedFirstMs, rangeStartMs) + 1,
            endCol: daysDiff(clampedLastMs, rangeStartMs) + 2,
            lane: 0,
            isStart: firstMs >= rangeStartMs,
            isEnd: lastMs <= rangeLastDayMs,
            timedStart: true,
          })
        } else {
          // Single-day timed event
          if (firstMs < rangeStartMs || firstMs >= rangeExclEndMs) continue

          const colIndex = daysDiff(firstMs, rangeStartMs)
          if (colIndex >= 0 && colIndex < N) {
            const dateKey = days[colIndex].dateKey
            const { top, height, durationMinutes } = computeTimedPosition(
              event,
              rangeStartMin,
              rangeMinutes,
            )
            timedByDay.get(dateKey)!.push({
              event,
              calendarColor,
              top,
              height,
              column: 0,
              totalColumns: 1,
              span: 1,
              durationMinutes,
              displayMode: displayModeFor(durationMinutes),
            })
          }
        }
      }
    }

    // Collapse cross-calendar duplicates, then assign overlap columns per day.
    const orderIndex = new Map(calendars.map((c, i) => [c.slug, i]))
    for (const [dateKey, layouts] of timedByDay) {
      const collapsed = collapseDuplicateEvents(layouts, calMap, orderIndex)
      assignOverlapColumns(collapsed)
      timedByDay.set(dateKey, collapsed)
    }

    // Sort and assign lanes for all-day items
    // Lane order, and the first key is whose calendar it is. Your own main
    // calendar goes on top: the bar fills with holidays, birthdays and
    // subscribed feeds, and the thing you actually blocked out shouldn't be
    // pushed under them by being shorter.
    const isPrimary = (item: AllDayLaneItem) =>
      calMap.get(item.event.calendar_slug)?.is_primary !== false
    allDayItems.sort((a, b) => {
      const mine = Number(isPrimary(b)) - Number(isPrimary(a))
      if (mine !== 0) return mine
      const spanDiff = b.endCol - b.startCol - (a.endCol - a.startCol)
      if (spanDiff !== 0) return spanDiff
      return a.startCol - b.startCol
    })

    const laneOccupied: boolean[][] = []
    let maxAllDayLane = -1

    for (const item of allDayItems) {
      let lane = 0
      while (true) {
        if (!laneOccupied[lane]) laneOccupied[lane] = Array(N).fill(false) as boolean[]
        let fits = true
        for (let c = item.startCol - 1; c < item.endCol - 1; c++) {
          if (laneOccupied[lane][c]) {
            fits = false
            break
          }
        }
        if (fits) break
        lane++
      }
      if (!laneOccupied[lane]) laneOccupied[lane] = Array(N).fill(false) as boolean[]
      for (let c = item.startCol - 1; c < item.endCol - 1; c++) {
        laneOccupied[lane][c] = true
      }
      item.lane = lane
      maxAllDayLane = Math.max(maxAllDayLane, lane)
    }

    return { allDayItems, maxAllDayLane, timedByDay }
  }, [days, events, calendars])
}
