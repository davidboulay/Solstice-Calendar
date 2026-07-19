import { useRef, useState } from "react"

import { EventContextMenu } from "@/components/EventContextMenu"
import { UntitledEventText } from "@/components/ui/untitled-event-text"

import type { AllDayLaneItem } from "@/hooks/cal-events/useMonthEventLayout"
import { pointAnchorFromClick, setEventAnchor } from "@/lib/event-anchor"
import { getEventBlockClasses, getEventBlockStyle } from "@/lib/event-styles"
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
          "flex items-center px-1 py-px leading-4 rounded",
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
        {/* Make title in multi-day event sticky so it stays visible when user scrolls.
            font-semibold matches the timed event tiles. */}
        <span
          className={cn("sticky truncate min-w-0 font-semibold", declinedByGuest && "line-through")}
          style={{ left: gutterWidth + 4 }}
        >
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
