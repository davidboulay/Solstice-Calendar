import { useRef, useState } from "react"

import { EventContextMenu } from "@/components/EventContextMenu"
import { UntitledEventText } from "@/components/ui/untitled-event-text"

import { useSettings } from "@/contexts/SettingsContext"

import type { AllDayLaneItem } from "@/hooks/cal-events/useMonthEventLayout"
import { pointAnchorFromClick, setEventAnchor } from "@/lib/event-anchor"
import { getEventBlockClasses, getEventBlockColors, getEventBlockStyle } from "@/lib/event-styles"
import { formatTime } from "@/lib/event-time"
import { cn } from "@/lib/utils"

export function WeekAllDayBar({
  item,
  colOffset,
  rowOffset,
  gutterWidth,
  highlighted: highlightedByParent,
  isPending,
  isDeclined,
  declinedByGuest,
  isDraft,
  dimmed,
  onClick,
}: {
  item: AllDayLaneItem
  // Added to item.startCol/endCol so bar aligns with the parent grid's day columns:
  colOffset: number
  // Added to item.lane so bar lands on the right row in the parent grid:
  rowOffset: number
  // Left offset (px) where the sticky multi-day title should pin — the gutter width.
  gutterWidth: number
  highlighted: boolean
  isPending: boolean
  isDeclined: boolean
  /** A guest declined — strike the title (Google-style). */
  declinedByGuest: boolean
  isDraft: boolean
  dimmed: boolean
  onClick: () => void
}) {
  // Read here rather than threaded through every call site — the format is a
  // global preference, and this is the only place in the bar that needs it.
  const { timeFormat } = useSettings()
  const ref = useRef<HTMLDivElement>(null)
  const [contextOpen, setContextOpen] = useState(false)

  const highlighted = highlightedByParent || contextOpen
  const fillsRow = item.endCol - item.startCol >= 7

  const inner = (
    <div
      className="p-0.5 py-px pr-[3px]"
      style={{
        gridColumn: `${item.startCol + colOffset} / ${item.endCol + colOffset}`,
        gridRow: item.lane + 1 + rowOffset,
      }}
    >
      <div
        ref={ref}
        data-event-clickable={!isDraft || undefined}
        className={cn(
          getEventBlockClasses(highlighted, isDeclined),
          "relative flex items-center pl-2 pr-1 py-px leading-4 rounded-[4px]",
          !isDraft && dimmed && "opacity-50",
          isDraft && "font-medium",
        )}
        style={getEventBlockStyle({
          calendarColor: item.calendarColor,
          eventColor: item.event.color,
          highlighted,
          isDraft,
          isDeclined,
          isPending,
        })}
        onClick={
          isDraft
            ? undefined
            : (e) => {
                e.stopPropagation()
                setEventAnchor(fillsRow ? pointAnchorFromClick(e) : e.currentTarget)
                onClick()
              }
        }
      >
        {/* 3px accent bar in the calendar color (design §4 all-day banners). */}
        {!isDraft && (
          <span
            className="absolute left-0 top-0 bottom-0 w-[3px] rounded-l-[4px]"
            style={{
              backgroundColor: getEventBlockColors({
                calendarColor: item.calendarColor,
                eventColor: item.event.color,
              }).borderColor,
            }}
          />
        )}
        {/* Sticky so a multi-day banner's title stays visible while panning. */}
        <span
          className={cn(
            "sticky truncate min-w-0 text-[11px] font-medium",
            declinedByGuest && "line-through",
          )}
          style={{ left: gutterWidth + 6 }}
        >
          {/* A timed event in this bar keeps its start time: without it there's
              nothing to distinguish "Mon 14:00 → Wed 16:00" from an event that
              genuinely has no hours. Only where it starts, since that's the only
              column the time belongs to. */}
          {item.timedStart && item.isStart && (
            <span className="numerical mr-1 font-normal opacity-75">
              {formatTime(item.event.start, timeFormat)}
            </span>
          )}
          {item.event.summary || <UntitledEventText />}
        </span>
      </div>
    </div>
  )

  if (isDraft) return inner

  return (
    <EventContextMenu event={item.event} anchorRef={ref} onOpenChange={setContextOpen}>
      {inner}
    </EventContextMenu>
  )
}
