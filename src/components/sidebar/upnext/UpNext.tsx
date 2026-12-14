import { listen } from "@tauri-apps/api/event"
import { addDays, startOfDay } from "date-fns"
import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"

import { CALENDAR_DATA_CHANGED } from "@/rpc/events"

import { useCalEvents } from "@/contexts/CalEventsContext"
import { useCalendarNavigation, useCalendars } from "@/contexts/CalendarStateContext"
import { useSettings } from "@/contexts/SettingsContext"

import { eventKey, type CalendarEvent } from "@/lib/cal-events"
import { getCalendarEventsForRange } from "@/lib/cal-events-range"
import { getCalendarColor, solsticeCalendarColor } from "@/lib/calendar-styles"
import { formatTime, instantForOrdering, isAllDay } from "@/lib/event-time"
import { getUserResponseStatus } from "@/lib/event-utils"
import { findMeetingLink, joinLabel } from "@/lib/meeting-links"
import { reportFrontendError } from "@/lib/report-error"
import { cn } from "@/lib/utils"

import { MoonIcon } from "@/icons/moon"
import { SunIcon } from "@/icons/sun"
import { VideoIcon } from "@/icons/video"

/** How many of today's remaining events the block lists. */
const MAX_ITEMS = 4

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
  const upcoming = timed
    .filter((e) => e.dateInfo.startMs < tomorrowMs && endMs(e) > now)
    .slice(0, MAX_ITEMS)
  const tomorrowFirst = timed.find((e) => e.dateInfo.startMs >= tomorrowMs)
  const evening = new Date(now).getHours() >= 18

  const open = (e: CalendarEvent) => {
    void navigateToDate(new Date(e.dateInfo.startMs))
    setActiveEventKey(eventKey(e))
  }

  const [first, ...rest] = upcoming
  const firstLive = !!first && first.dateInfo.startMs <= now
  const meeting = first ? findMeetingLink(first) : null
  const color = (e: CalendarEvent) =>
    solsticeCalendarColor(getCalendarColor(calendars.find((c) => c.slug === e.calendar_slug)))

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
                  style={{ backgroundColor: color(tomorrowFirst) }}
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
              style={{ backgroundColor: color(first) }}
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
            <VideoIcon className="size-4" />
            {joinLabel(meeting)}
          </Button>
        )}

        {rest.length > 0 && (
          <>
            <div className="h-px bg-divider" />
            <ul className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
              {rest.map((e) => (
                <li key={eventKey(e)} className="contents">
                  <span className="text-muted-foreground numerical">
                    {formatTime(e.start, timeFormat)}
                  </span>
                  <button
                    type="button"
                    className="truncate text-left cursor-pointer hover:underline"
                    onClick={() => open(e)}
                  >
                    {e.summary || "(untitled)"}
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
