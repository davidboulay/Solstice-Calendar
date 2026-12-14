import { type CSSProperties, memo, useEffect, useRef, useState } from "react"
import { toast } from "sonner"

import { EventContextMenu } from "@/components/EventContextMenu"
import { UntitledEventText } from "@/components/ui/untitled-event-text"

import { useSettings } from "@/contexts/SettingsContext"

import type { WeekTimedEventLayout } from "@/hooks/cal-events/useDayRangeLayout"
import { eventKey, type CalendarEvent } from "@/lib/cal-events"
import { setEventAnchor } from "@/lib/event-anchor"
import { getEventBlockClasses, getEventBlockColors, getEventBlockStyle } from "@/lib/event-styles"
import { addMinutes, formatTime } from "@/lib/event-time"
import type { GuestAcceptance } from "@/lib/event-utils"
import { findMeetingLink } from "@/lib/meeting-links"
import { cn } from "@/lib/utils"

import { UserCheckIcon } from "@/icons/user-check"
import { UserQuestionIcon } from "@/icons/user-question"
import { VideoIcon } from "@/icons/video"

// The time always sits on its own line under the title (never inline). When a
// block is too short for title + time at the normal size we first drop to a
// smaller font, and only when even that doesn't fit do we hide the time and
// show the title alone (design feedback on cramped tiles).
const LINE_PX = 13.75 // title line height: 11px × 1.25
const SMALL_LINE_PX = 12.5 // compact title line height: 10px × 1.25
const PAD_PX = 4 // vertical padding inside the block
const MIN_BLOCK_PX = 16
const TWO_LINE_MIN_PX = 2 * LINE_PX + PAD_PX
const TWO_LINE_SMALL_MIN_PX = 2 * SMALL_LINE_PX + PAD_PX

const DAY_MIN = 24 * 60
const SNAP_MIN = 15

function WeekTimedEventImpl({
  layout,
  hourHeight,
  highlighted: highlightedByParent,
  isPending,
  isDeclined,
  declinedByGuest,
  organizerDeclined,
  acceptance,
  isDraft,
  dimmed,
  dayWidth,
  onEventClick,
  onTimeChange,
}: {
  layout: WeekTimedEventLayout
  hourHeight: number
  highlighted: boolean
  isPending: boolean
  isDeclined: boolean
  /** A guest declined — strike the title (Google-style). */
  declinedByGuest: boolean
  /** The organizer backed out — outline-only tile + ⚠️ before the title. */
  organizerDeclined: boolean
  /** Guest-RSVP state → person indicator: none (hidden) / pending (?) / accepted (✓). */
  acceptance: GuestAcceptance
  isDraft: boolean
  dimmed: boolean
  /** Pixel width of one day column — lets a move-drag translate the block
   * horizontally and resolve how many days it was dragged across. */
  dayWidth: number
  onEventClick: (eventKey: string) => void
  /** When provided, the block can be dragged to move (vertically for time and
   * horizontally across days) and its edge dragged to resize; reports the new
   * start/end minutes-of-day plus how many whole days it moved. Omitted for
   * events that can't be edited (read-only calendars, invites you don't
   * organize). */
  onTimeChange?: (
    event: CalendarEvent,
    newStartMin: number,
    newEndMin: number,
    dayDelta: number,
  ) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [contextOpen, setContextOpen] = useState(false)
  const { timeFormat } = useSettings()

  // Live drag offsets while dragging (null when idle): start/end in minutes,
  // days = whole columns moved horizontally.
  const [dragDelta, setDragDelta] = useState<{ start: number; end: number; days: number } | null>(
    null,
  )
  const dragRef = useRef<{ start: number; end: number; days: number; moved: boolean } | null>(null)
  const justDraggedRef = useRef(false)
  // Detaches the window listeners of an in-flight drag. A reload can unmount
  // the block mid-drag; without this the listeners (and the body's
  // user-select: none) would outlive it.
  const dragCleanupRef = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      dragCleanupRef.current?.()
    },
    [],
  )

  const baseStartMin = Math.round((layout.top / 100) * DAY_MIN)
  const baseEndMin = baseStartMin + layout.durationMinutes

  const beginDrag = (mode: "move" | "resize", e: React.MouseEvent) => {
    if (!onTimeChange || e.button !== 0) return
    e.stopPropagation()
    const startY = e.clientY
    const startX = e.clientX
    const pxPerMin = hourHeight / 60
    dragRef.current = { start: 0, end: 0, days: 0, moved: false }

    const onMove = (ev: MouseEvent) => {
      const st = dragRef.current
      if (!st) return
      const dyMin = Math.round((ev.clientY - startY) / pxPerMin / SNAP_MIN) * SNAP_MIN
      // Horizontal: whole day columns moved (move-mode only). Day columns are
      // uniform and consecutive, so column delta maps straight to a day delta.
      const dxDays =
        mode === "move" && dayWidth > 0 ? Math.round((ev.clientX - startX) / dayWidth) : 0
      if (dyMin !== 0 || dxDays !== 0) st.moved = true
      if (mode === "move") {
        // Clamp so the block stays within the day, keeping its duration.
        const delta = Math.max(-baseStartMin, Math.min(dyMin, DAY_MIN - baseEndMin))
        st.start = delta
        st.end = delta
        st.days = dxDays
      } else {
        // Resize the end; never shorter than one snap step or past midnight.
        const delta = Math.max(
          SNAP_MIN - layout.durationMinutes,
          Math.min(dyMin, DAY_MIN - baseEndMin),
        )
        st.start = 0
        st.end = delta
        st.days = 0
      }
      setDragDelta({ start: st.start, end: st.end, days: st.days })
    }

    const detach = () => {
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
      document.body.style.userSelect = ""
      dragCleanupRef.current = null
    }

    const onUp = () => {
      detach()
      const st = dragRef.current
      dragRef.current = null
      setDragDelta(null)
      if (st && st.moved) {
        justDraggedRef.current = true // suppress the click that follows mouseup
        onTimeChange(layout.event, baseStartMin + st.start, baseEndMin + st.end, st.days)
      }
    }

    dragCleanupRef.current?.()
    dragCleanupRef.current = detach
    document.body.style.userSelect = "none"
    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
  }

  // For events that can't be rescheduled (read-only calendars, invites you
  // don't organize), a drag attempt should leave the event in place but tell
  // the user why — like Google Calendar's "You can't reschedule this event".
  const beginBlockedDrag = (e: React.MouseEvent) => {
    if (e.button !== 0) return
    const startX = e.clientX
    const startY = e.clientY
    let notified = false
    const onMove = (ev: MouseEvent) => {
      if (notified) return
      if (Math.abs(ev.clientX - startX) < 5 && Math.abs(ev.clientY - startY) < 5) return
      notified = true
      // Stable id so repeated drag attempts refresh one toast instead of stacking.
      toast("⚠️ You can't reschedule this event", { id: "cant-reschedule" })
    }
    const onUp = () => {
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
      dragCleanupRef.current = null
    }
    dragCleanupRef.current?.()
    dragCleanupRef.current = onUp
    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
  }

  // Overlap layout (Google Calendar style): a few concurrent events sit
  // side-by-side in equal columns, but once a slot would get too thin the
  // group cascades — each tile keeps a readable width and staggers to the
  // right, layered by column (later columns on top) so earlier events peek out
  // on the left and stay clickable. `column` is this event's slot;
  // `totalColumns` is how many slots its collision group needs.
  const cols = Math.max(1, layout.totalColumns)
  const span = Math.max(1, layout.span)
  // Column layout: each event sits in its column and expands into free columns
  // to its right (Google-style — a tile with empty space beside it uses it).
  const colStep = 100 / cols
  const leftPercent = layout.column * colStep
  // Once crowded (more than this many columns), let a tile overlap an occupied
  // right neighbour by ~25% so titles stay readable instead of shrinking to
  // slivers. The RIGHT column draws on top, covering the left tile's right
  // edge — so every title's left side (where it starts) stays visible.
  const MAX_SIDE_BY_SIDE = 2
  // Overlap is clamped in PIXELS so the covered (left) tile always keeps a
  // visible strip, whatever the column pitch — percent-only overlap buried
  // tiles in 3-Day view and narrow windows.
  const MIN_VISIBLE_PX = 30
  const hasRightNeighbor = layout.column + span < cols
  const colPx = dayWidth / cols
  const overlapPx = Math.min(colPx * 0.3, Math.max(0, colPx - MIN_VISIBLE_PX))
  const overlapBonus =
    cols > MAX_SIDE_BY_SIDE && hasRightNeighbor && dayWidth > 0 ? (overlapPx / dayWidth) * 100 : 0
  const widthPercent = span * colStep + overlapBonus
  const stackZ = layout.column + 1

  const highlighted = highlightedByParent || contextOpen

  const colors = getEventBlockColors({
    calendarColor: layout.calendarColor,
    eventColor: layout.event.color,
    highlighted,
    isDraft,
  })

  // Struck through (you declined, every guest declined, or a booked room
  // declined): faded fill + strikethrough. Distinct from an organizer backing
  // out, which is outline-only with a ⚠️ and no strikethrough.
  const struck = isDeclined || declinedByGuest
  const hasStripe = !isDraft

  // A draft with no calendar chosen yet renders as a neutral, theme-aware ghost:
  // semi-transparent white on dark themes, semi-transparent dark on light ones
  // (var(--foreground) inverts with the theme). Otherwise the faint calendar
  // tint made the temporary tile nearly invisible.
  const unassignedDraft = isDraft && !layout.event.calendar_slug
  const unassignedStyle: CSSProperties = unassignedDraft
    ? {
        backgroundColor: "color-mix(in srgb, var(--foreground) 14%, transparent)",
        backgroundImage: "none",
        border: "1px dashed color-mix(in srgb, var(--foreground) 45%, transparent)",
        color: "var(--foreground)",
      }
    : {}

  // When the same event lives on multiple calendars it's collapsed into one
  // tile, marked with a diagonal zebra in the other calendar's color so it reads
  // as "on more than one calendar" (Fantastical-style).
  const mergedColors =
    layout.mergedColors && layout.mergedColors.length > 1 ? layout.mergedColors : null
  const zebraColor = mergedColors?.[1]
  // Multi-calendar: equal-width diagonal bands of the *other* calendar's color.
  // The same 45° geometry runs across the fill and the accent bar, so the accent
  // (left border) becomes bicolor too. `Z` is the band width (equal for both).
  const Z = 6
  const mergedZebra: CSSProperties = zebraColor
    ? {
        backgroundImage: `repeating-linear-gradient(45deg, color-mix(in srgb, ${zebraColor} 45%, var(--background)) 0, color-mix(in srgb, ${zebraColor} 45%, var(--background)) ${Z}px, transparent ${Z}px, transparent ${2 * Z}px)`,
      }
    : {}
  // Accent bar: calendar-1 fill with calendar-2 bands over it (aligned to the
  // fill zebra) → a bicolor left border.
  const stripeStyle: CSSProperties = zebraColor
    ? {
        backgroundColor: colors.borderColor,
        backgroundImage: `repeating-linear-gradient(45deg, ${zebraColor} 0, ${zebraColor} ${Z}px, transparent ${Z}px, transparent ${2 * Z}px)`,
      }
    : { backgroundColor: colors.borderColor }

  const summary = layout.event.summary || <UntitledEventText />
  // Show the live (dragged) start time as a preview while moving, so the label
  // tracks the block instead of waiting for the save to commit.
  const startDelta = dragDelta?.start ?? 0
  const previewStart =
    startDelta !== 0 ? addMinutes(layout.event.start, startDelta) : layout.event.start
  const startTime = formatTime(previewStart, timeFormat)

  // Decide the layout from the block's actual rendered height (duration × the
  // current hour height), not just its duration — so a short block at any zoom
  // never clips text mid-line. Ladder: normal type → smaller type → title only.
  const blockPx = Math.max(MIN_BLOCK_PX, (layout.durationMinutes / 60) * hourHeight)
  const sizeMode: "normal" | "small" | "titleOnly" =
    blockPx >= TWO_LINE_MIN_PX ? "normal" : blockPx >= TWO_LINE_SMALL_MIN_PX ? "small" : "titleOnly"
  const linePx = sizeMode === "normal" ? LINE_PX : SMALL_LINE_PX
  const titleLines = Math.max(1, Math.floor((blockPx - PAD_PX - linePx) / linePx))

  const draggable = !!onTimeChange
  // Not just `conference_url`: a forwarded Zoom or an external Teams invite
  // only has its link in the location or the notes (see lib/meeting-links).
  const hasConference = !!findMeetingLink(layout.event)
  // Icon budget scales with the tile's actual rendered width. A roomy tile
  // shows everything; a mid-width one keeps only the Meet icon; a narrow one
  // shows none.
  const showConferenceIcon = hasConference && widthPercent >= 35
  // The RSVP person badge only fits on a near-full-width tile.
  const showBadge = acceptance !== "none" && widthPercent >= 85 && sizeMode === "normal"
  const effStartMin = baseStartMin + (dragDelta?.start ?? 0)
  const effEndMin = baseEndMin + (dragDelta?.end ?? 0)
  const topPct = (effStartMin / DAY_MIN) * 100
  const heightPct = ((effEndMin - effStartMin) / DAY_MIN) * 100

  // A draggable draft is also marked clickable so a press on it doesn't register
  // as "outside" and dismiss the compose popover mid-drag.
  const inner = (
    <div
      ref={ref}
      data-event-clickable={!isDraft || draggable || undefined}
      className={cn(
        getEventBlockClasses(highlighted, struck),
        "absolute overflow-hidden rounded-[4px] px-1",
        hasStripe && "pl-2",
        !isDraft && dimmed && "opacity-50",
        isDraft && "font-medium",
        dragDelta && "cursor-grabbing",
        dragDelta && "shadow-lg ring-1 ring-black/10 z-50",
      )}
      style={{
        top: `${topPct}%`,
        height: `max(${heightPct}%, 1rem)`,
        left: `${leftPercent}%`,
        width: `${widthPercent}%`,
        // Horizontal preview while dragging across days.
        transform: dragDelta?.days ? `translateX(${dragDelta.days * dayWidth}px)` : undefined,
        // A selected/hovered tile lifts above its neighbours so a partially
        // covered one pops fully into view when clicked; dragging wins over all.
        // Tiles stay below the now-line/dot band (41/42).
        zIndex: dragDelta ? 40 : highlighted ? 39 : Math.min(stackZ, 38),
        border: "1px solid transparent",
        ...getEventBlockStyle({
          calendarColor: layout.calendarColor,
          eventColor: layout.event.color,
          highlighted,
          isDraft,
          isDeclined: struck,
          isPending,
          organizerDeclined,
        }),
        // Multi-calendar zebra paints over the fill (behind the text).
        ...mergedZebra,
        // Unassigned draft ghost wins over the faint calendar-tint draft style.
        ...unassignedStyle,
      }}
      onMouseDown={draggable ? (e) => beginDrag("move", e) : isDraft ? undefined : beginBlockedDrag}
      onClick={
        isDraft
          ? undefined
          : (e) => {
              e.stopPropagation()
              // Don't open the editor when the press was a drag.
              if (justDraggedRef.current) {
                justDraggedRef.current = false
                return
              }
              setEventAnchor(e.currentTarget)
              onEventClick(eventKey(layout.event))
            }
      }
    >
      {hasStripe && (
        <div
          title={mergedColors ? "On multiple calendars" : undefined}
          className="absolute left-0 top-0 bottom-0 w-[3px]"
          style={stripeStyle}
        />
      )}

      {draggable && (
        // Bottom-edge grab zone to resize the event's duration.
        <div
          className="absolute left-0 right-0 bottom-0 h-2 cursor-ns-resize"
          onMouseDown={(e) => beginDrag("resize", e)}
        />
      )}

      {showBadge && (
        // Guest RSVP state, top-right: check once anyone's accepted, else "?".
        <span
          className="absolute right-0.5 top-0.5 opacity-80"
          title={acceptance === "accepted" ? "A guest has accepted" : "No responses yet"}
        >
          {acceptance === "accepted" ? (
            <UserCheckIcon className="size-4" />
          ) : (
            <UserQuestionIcon className="size-4" />
          )}
        </span>
      )}

      {sizeMode === "titleOnly" ? (
        // No room for a time line even at the small size: title alone — no
        // icons, the title gets every pixel.
        <div className="flex items-center overflow-hidden text-[10px] leading-[1.25] h-full">
          <span className={cn("truncate font-semibold", declinedByGuest && "line-through")}>
            {organizerDeclined && "⚠️ "}
            {summary}
          </span>
        </div>
      ) : (
        // Title first — bold, filling as many lines as fit (breaking mid-word),
        // ellipsised at the last line — then the time on the line beneath,
        // sharing the title's exact left edge (padding lives on the tile).
        // The "small" mode is the same layout one font step down.
        <div
          className={cn(
            "py-0.5 overflow-hidden",
            sizeMode === "normal" ? "text-[11px] leading-[1.25]" : "text-[10px] leading-[1.25]",
            // The absolute badge reserves its corner so text never runs under it.
            showBadge && "pr-4",
          )}
        >
          <div
            className={cn("font-semibold overflow-hidden", declinedByGuest && "line-through")}
            style={{
              display: "-webkit-box",
              WebkitBoxOrient: "vertical",
              WebkitLineClamp: titleLines,
              overflowWrap: "anywhere",
            }}
          >
            {organizerDeclined && "⚠️ "}
            {summary}
          </div>
          <div
            className={cn(
              "flex items-center gap-1 font-normal opacity-75",
              sizeMode === "normal" ? "text-[10px]" : "text-[9px] leading-[12px]",
            )}
          >
            <span className="numerical">{startTime}</span>
            {showConferenceIcon && <VideoIcon className="size-3.5 shrink-0 opacity-90" />}
          </div>
        </div>
      )}
    </div>
  )

  if (isDraft) return inner

  return (
    <EventContextMenu event={layout.event} anchorRef={ref} onOpenChange={setContextOpen}>
      {inner}
    </EventContextMenu>
  )
}

export const WeekTimedEvent = memo(WeekTimedEventImpl)
