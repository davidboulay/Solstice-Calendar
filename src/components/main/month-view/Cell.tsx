import { addHours, getHours, setHours, startOfDay, startOfHour } from "date-fns"
import { useRef } from "react"

import { MonthTimedEvent } from "@/components/events-blocks/month-view/TimedEventBlock"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"

import { useCalEvents } from "@/contexts/CalEventsContext"
import { useCalendars } from "@/contexts/CalendarStateContext"
import { useCreateEventGate } from "@/contexts/CreateEventGateContext"
import { useEventDraft } from "@/contexts/EventDraftContext"

import type { TimedEventItem } from "@/hooks/cal-events/useMonthEventLayout"
import type { MonthDay } from "@/hooks/cal-events/useMonthGrid"
import { useNowPulse } from "@/hooks/useNowPulse"
import { eventKey, type CalendarEvent } from "@/lib/cal-events"
import { setDraftAnchor } from "@/lib/draft-anchor"
import { fromDate, getLocalTzid, toViewerZonedDateTime } from "@/lib/event-time"
import { isDeclinedEvent, isPendingEvent } from "@/lib/event-utils"
import { cn } from "@/lib/utils"

// A timed event line (text-xs) plus the cell's gap-1 before it.
const TIMED_LINE_HEIGHT = 20
const CELL_GAP = 4
const CELL_PADDING_BOTTOM = 4

type MonthDayCellProps = {
  day: MonthDay
  timedEvents: TimedEventItem[]
  hiddenAllDayCount: number
  cellHeight: number
  reservedAllDayHeight: number
  activeEventKey: string | null
  selectedEventKey: string | null
  onClick: () => void
  onEventClick: (eventKey: string) => void
  draftEvent: CalendarEvent | null
  dimmed: boolean
}

export function MonthDayCell({
  day,
  timedEvents,
  hiddenAllDayCount,
  cellHeight,
  reservedAllDayHeight,
  activeEventKey,
  selectedEventKey,
  onClick,
  onEventClick,
  draftEvent,
  dimmed,
}: MonthDayCellProps) {
  const { calendars } = useCalendars()
  const { setActiveEventKey } = useCalEvents()
  const { setDraftEvent, setDraftPopoverOpen, setIsDrafting, defaultCalendarId } = useEventDraft()
  const { canCreate, promptToConnect } = useCreateEventGate()
  const contextTargetRef = useRef<HTMLElement | null>(null)
  // "Today" feedback: tilt this cell with a red tint (twice) when it's today.
  const nowPulse = useNowPulse(day.isToday)

  // Show as many timed events as the cell has room for, keeping one line for
  // "+N more" whenever something doesn't fit, so nothing is cut off mid-line.
  const free =
    cellHeight -
    CELL_PADDING_BOTTOM -
    (reservedAllDayHeight > 0 ? reservedAllDayHeight + CELL_GAP : 0) +
    CELL_GAP
  const lines = Math.max(0, Math.floor(free / TIMED_LINE_HEIGHT))
  const allFit = hiddenAllDayCount === 0 && timedEvents.length <= lines
  const visibleTimed = timedEvents.slice(0, allFit ? lines : Math.max(0, lines - 1))
  const hiddenTimedCount = timedEvents.length - visibleTimed.length
  const totalHidden = hiddenAllDayCount + hiddenTimedCount

  const getStartHour = () => {
    const lastEvent = timedEvents.at(-1)
    if (lastEvent) return toViewerZonedDateTime(lastEvent.event.end).hour
    return getHours(startOfHour(new Date()))
  }

  const handleCreateEvent = (el: HTMLElement) => {
    if (!canCreate) {
      promptToConnect()
      return
    }
    const startHour = getStartHour()
    const startJs = setHours(startOfDay(day.date), startHour)
    const endJs = addHours(startJs, 1)
    const tzid = getLocalTzid()
    const start = fromDate(startJs, tzid)
    const end = fromDate(endJs, tzid)

    setActiveEventKey(null)
    setIsDrafting(false)
    setDraftEvent({
      summary: "",
      description: null,
      start,
      end,
      // The default calendar; the form lets the user change it.
      calendarId: defaultCalendarId,
      location: null,
      recurrence: null,
      attendees: [],
      busy: true,
      visibility: "default",
    })
    setDraftAnchor(el)
    setDraftPopoverOpen(true)
  }

  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            "flex flex-col gap-1 px-1 pb-1 min-h-0 overflow-hidden cursor-default border-r border-divider last:border-r-0",
            day.isWeekend && "bg-weekend",
          )}
          key={nowPulse > 0 ? nowPulse : undefined}
          style={nowPulse > 0 ? { animation: "today-tilt 650ms ease-in-out 2" } : undefined}
          onClick={onClick}
          onContextMenu={(e) => {
            contextTargetRef.current = e.currentTarget
          }}
        >
          {reservedAllDayHeight > 0 && (
            <div style={{ height: `${reservedAllDayHeight}px`, flexShrink: 0 }} />
          )}
          {visibleTimed.map((item) => {
            const key = eventKey(item.event)

            return (
              <MonthTimedEvent
                key={key}
                item={item}
                highlighted={key === activeEventKey || key === selectedEventKey}
                isPending={isPendingEvent(item.event, calendars)}
                isDeclined={isDeclinedEvent(item.event, calendars)}
                isDraft={item.event === draftEvent}
                dimmed={dimmed}
                onClick={() => onEventClick(key)}
              />
            )
          })}

          {totalHidden > 0 && (
            <div className="text-xs text-muted-foreground px-0.5 truncate shrink-0">
              +{totalHidden} more
            </div>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          onClick={() => {
            setTimeout(() => {
              handleCreateEvent(contextTargetRef.current!)
            })
          }}
        >
          Create event
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
