import { listen } from "@tauri-apps/api/event"
import { addDays, startOfDay } from "date-fns"
import { useEffect, useState } from "react"

import { MeetingLogo } from "@/components/MeetingLogo"
import { Button } from "@/components/ui/button"

import { CALENDAR_DATA_CHANGED } from "@/rpc/events"

import { useCalEvents } from "@/contexts/CalEventsContext"
import { useCalendarNavigation, useCalendars } from "@/contexts/CalendarStateContext"
import { useSettings } from "@/contexts/SettingsContext"

import { eventKey, type CalendarEvent } from "@/lib/cal-events"
import { getCalendarEventsForRange } from "@/lib/cal-events-range"
import type { Calendar } from "@/lib/cal-source"
import { byCalendarPriority } from "@/lib/calendar-order"
import { getCalendarColor, solsticeCalendarColor } from "@/lib/calendar-styles"
import { formatTime, instantForOrdering, isAllDay } from "@/lib/event-time"
import { getUserResponseStatus } from "@/lib/event-utils"
import { findMeetingLink, joinLabel } from "@/lib/meeting-links"
import { reportFrontendError } from "@/lib/report-error"
import { cn } from "@/lib/utils"

import { MoonIcon } from "@/icons/moon"
import { SunIcon } from "@/icons/sun"

/** How many of today's remaining events the block lists. */
const MAX_ITEMS = 4

/** One row of the list: an event, and every calendar it appears on. */
type Entry = { event: CalendarEvent; calendars: Calendar[] }

/**
 * Merge copies of the same event on several calendars into one entry, as the
 * week grid merges them into one striped tile: "same" is the same title, start
 * and end. The kept copy (what a click opens) is a writable one if any, else
 * the first in calendar order; the calendars are listed in that order.
 */
function mergeDuplicates(events: CalendarEvent[], calendars: Calendar[]): Entry[] {
  const rank = new Map(byCalendarPriority(calendars).map((c, i) => [c.slug, i]))
  const rankOf = (e: CalendarEvent) => rank.get(e.calendar_slug) ?? Number.MAX_SAFE_INTEGER
  const bySlug = new Map(calendars.map((c) => [c.slug, c]))
  const groups = new Map<string, CalendarEvent[]>()
  for (const e of events) {
    const key = `${e.summary}|${e.dateInfo.startMs}|${instantForOrdering(e.end).epochMilliseconds}`
    const g = groups.get(key)
    if (g) g.push(e)
    else groups.set(key, [e])
  }
  // Map keeps insertion order, so entries stay in start-time order.
  return [...groups.values()].map((g) => {
    const ordered = [...g].sort((a, b) => rankOf(a) - rankOf(b))
    const writable = ordered.find((e) => !bySlug.get(e.calendar_slug)?.read_only)
    const cals: Calendar[] = []
    for (const e of ordered) {
      const c = bySlug.get(e.calendar_slug)
      if (c && !cals.includes(c)) cals.push(c)
    }
    return { event: writable ?? ordered[0], calendars: cals }
  })
}

/**
 * "What's next?" — the sidebar's first answer. Today's remaining timed events
 * (the one under way first, with its Join button), read straight from the store
 * for today so it stays right wherever the grid has scrolled to.
 */
export function UpNext() {
  const { calendars, hiddenCalendarSlugs } = useCalendars()
  const { setActiveEventKey } = useCalEvents()
  const { navigateToDate } = useCalendarNavigation()
  const { timeFormat } = useSettings()

  const [events, setEvents] = useState<CalendarEvent[]>([])
  const [now, setNow] = useState(() => Date.now())
  const [reloadTick, setReloadTick] = useState(0)

  const slugs = calendars.filter((c) => !hiddenCalendarSlugs.has(c.slug)).map((c) => c.slug)
  const slugKey = slugs.join("|")
  const dayKey = startOfDay(new Date(now)).getTime()

  // Minute-level freshness: "now" moves, events end and drop off the list.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    const unlisten = listen(CALENDAR_DATA_CHANGED, () => setReloadTick((t) => t + 1))
    return () => {
      void unlisten.then((fn) => fn())
    }
  }, [])

  useEffect(() => {
    if (!slugKey) {
      setEvents([])
      return
    }
    let cancelled = false
    const start = new Date(dayKey)
    getCalendarEventsForRange(slugKey.split("|"), start, addDays(start, 2))
      .then((found) => {
        if (!cancelled) setEvents(found)
      })
      .catch((e: unknown) => {
        if (!cancelled) reportFrontendError("loading up next", e)
      })
    return () => {
      cancelled = true
    }
  }, [slugKey, dayKey, reloadTick])

  const endMs = (e: CalendarEvent) => instantForOrdering(e.end).epochMilliseconds
  // Today and tomorrow are loaded: tomorrow feeds the empty state's preview.
  const tomorrowMs = addDays(new Date(dayKey), 1).getTime()
  const timed = events
    .filter((e) => !isAllDay(e.start))
    .filter((e) => getUserResponseStatus(e, calendars) !== "declined")
    .sort((a, b) => a.dateInfo.startMs - b.dateInfo.startMs)
  const upcoming = mergeDuplicates(
    timed.filter((e) => e.dateInfo.startMs < tomorrowMs && endMs(e) > now),
    calendars,
  ).slice(0, MAX_ITEMS)
  const tomorrowFirst = timed.find((e) => e.dateInfo.startMs >= tomorrowMs)
  const evening = new Date(now).getHours() >= 18

  const open = (e: CalendarEvent) => {
    void navigateToDate(new Date(e.dateInfo.startMs))
    setActiveEventKey(eventKey(e))
  }

  const [firstEntry, ...rest] = upcoming
  const first = firstEntry?.event
  const firstLive = !!first && first.dateInfo.startMs <= now
  const meeting = first ? findMeetingLink(first) : null
  // The dot: the color the grid gives the event's tile. That is the event's
  // own color when it has one, else its calendar's, split between each
  // calendar's color for an event on several (the grid's striped tile).
  const dotStyle = (event: CalendarEvent, cals: Calendar[]) => {
    const colors = event.color
      ? [solsticeCalendarColor(event.color)]
      : [...new Set(cals.map((c) => solsticeCalendarColor(getCalendarColor(c))))]
    if (colors.length < 2) return { backgroundColor: colors[0] ?? "var(--primary)" }
    const step = 100 / colors.length
    const stops = colors.map((c, i) => `${c} ${i * step}% ${(i + 1) * step}%`).join(", ")
    return { background: `conic-gradient(${stops})` }
  }
  // Where it comes from: "Work", "Work + Team", "Work + 2 more".
  const calendarNames = (cals: Calendar[]) => {
    const names = cals.map((c) => c.name).filter((n): n is string => !!n)
    if (names.length <= 2) return names.join(" + ") || null
    return `${names[0]} + ${names.length - 1} more`
  }

  return (
    <section aria-labelledby="up-next-heading" className="flex flex-col gap-2 px-5">
      {/* The empty card speaks for itself ("Free for the rest of today"), so the
          heading only shows when there is something to list. */}
      <h2
        id="up-next-heading"
        className={cn(
          "text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground",
          !first && "sr-only",
        )}
      >
        Up next
      </h2>
      <div className="flex flex-col gap-2.5 rounded-xl bg-background p-3 shadow-button-border">
        {!first && (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center gap-2.5">
              <span
                className={
                  evening
                    ? "grid size-8 shrink-0 place-items-center rounded-full bg-[#7a8cf0]/15 text-[#7a8cf0]"
                    : "grid size-8 shrink-0 place-items-center rounded-full bg-[#f2a516]/15 text-[#f2a516]"
                }
              >
                {evening ? (
                  <MoonIcon className="size-4 fill-current" />
                ) : (
                  <SunIcon className="size-4 fill-current" />
                )}
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-semibold">Free for the rest of today</span>
                <span className="text-xs text-muted-foreground">
                  {evening ? "Enjoy your evening." : "No more meetings."}
                </span>
              </span>
            </div>
            <div className="h-px bg-divider" />
            {tomorrowFirst ? (
              <button
                type="button"
                className="group flex items-center gap-2 text-left text-[13px] cursor-pointer"
                onClick={() => open(tomorrowFirst)}
              >
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={dotStyle(
                    tomorrowFirst,
                    calendars.filter((c) => c.slug === tomorrowFirst.calendar_slug),
                  )}
                />
                <span className="shrink-0 text-muted-foreground numerical">
                  Tomorrow {formatTime(tomorrowFirst.start, timeFormat)}
                </span>
                <span className="truncate font-medium group-hover:underline">
                  {tomorrowFirst.summary || "(untitled)"}
                </span>
              </button>
            ) : (
              <span className="text-[13px] text-muted-foreground">Nothing on tomorrow either.</span>
            )}
          </div>
        )}

        {first && (
          <button
            type="button"
            className="flex items-start gap-2.5 text-left cursor-pointer"
            onClick={() => open(first)}
          >
            <span
              className="mt-1.5 size-2 shrink-0 rounded-full"
              style={dotStyle(first, firstEntry.calendars)}
            />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-semibold">
                {first.summary || "(untitled)"}
              </span>
              <span
                className={
                  firstLive
                    ? "text-xs font-medium text-today numerical"
                    : "text-xs text-muted-foreground numerical"
                }
              >
                {firstLive
                  ? `Now · until ${formatTime(first.end, timeFormat)}`
                  : `${formatTime(first.start, timeFormat)} – ${formatTime(first.end, timeFormat)}`}
              </span>
              {calendarNames(firstEntry.calendars) && (
                <span className="truncate text-xs text-muted-foreground">
                  {calendarNames(firstEntry.calendars)}
                </span>
              )}
            </span>
          </button>
        )}

        {first && meeting && (
          <Button
            className="w-full gap-1.5 text-xs font-semibold"
            onClick={() =>
              void import("@tauri-apps/plugin-opener").then((m) => m.openUrl(meeting.url))
            }
          >
            <MeetingLogo url={meeting.url} />
            {joinLabel(meeting)}
          </Button>
        )}

        {rest.length > 0 && (
          <>
            <div className="h-px bg-divider" />
            {/* Each row is laid out like the event above: the dot, then the
                title over its time range and calendar's name. */}
            <ul className="flex flex-col gap-1.5">
              {rest.map(({ event: e, calendars: cals }) => (
                <li key={eventKey(e)}>
                  <button
                    type="button"
                    className="group flex w-full cursor-pointer items-start gap-2.5 text-left leading-tight"
                    onClick={() => open(e)}
                  >
                    <span className="mt-1 size-2 shrink-0 rounded-full" style={dotStyle(e, cals)} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-xs font-medium group-hover:underline">
                        {e.summary || "(untitled)"}
                      </span>
                      {/* Time and calendar share one line to keep the list short. */}
                      <span className="truncate text-[11px] text-muted-foreground">
                        <span className="numerical">
                          {`${formatTime(e.start, timeFormat)} – ${formatTime(e.end, timeFormat)}`}
                        </span>
                        {calendarNames(cals) && ` · ${calendarNames(cals)}`}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  )
}
