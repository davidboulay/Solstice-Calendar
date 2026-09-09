import {
  addDays,
  addMonths,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfWeek,
} from "date-fns"

import { WindowCloseButton } from "@/components/chrome/WindowCloseButton"
import { InvitesBadge } from "@/components/toolbar/InvitesBadge"
import { SettingsButton } from "@/components/toolbar/SettingsButton"
import { SyncStatus } from "@/components/toolbar/SyncStatus"
import { SearchBar } from "@/components/toolbar/search/SearchBar"
import { Button } from "@/components/ui/button"
import { DragRegion } from "@/components/ui/drag-region"
import { ShortcutTooltip } from "@/components/ui/shortcut-tooltip"

import { useCalendarNavigation } from "@/contexts/CalendarStateContext"
import { useCreateEventGate } from "@/contexts/CreateEventGateContext"
import { useEventDraft } from "@/contexts/EventDraftContext"

import { NOW_PULSE_EVENT } from "@/hooks/useNowPulse"
import { useTheme } from "@/hooks/useTheme"
import { CalendarView } from "@/lib/calendar-view"
import { cn } from "@/lib/utils"

import { ChevronLeftIcon } from "@/icons/chevron-left"
import { ChevronRightIcon } from "@/icons/chevron-right"
import { MoonIcon } from "@/icons/moon"
import { PlusIcon } from "@/icons/plus"
import { SunIcon } from "@/icons/sun"
import { TargetIcon } from "@/icons/target"

import { SolsticeMark } from "./SolsticeMark"

// Shift `date` by one window of the active view (used by the prev/next arrows).
function shiftByView(date: Date, view: CalendarView, dir: 1 | -1): Date {
  switch (view) {
    case "month":
      return addMonths(date, dir)
    case "3day":
      // One day per click — the 3-day window slides rather than pages.
      return addDays(date, dir)
    case "week":
    default:
      return addDays(date, dir * 7)
  }
}

/**
 * The 56px toolbar (design handoff §2), split in two by a 1px divider that
 * continues the sidebar divider. Left block — exactly the sidebar width — the
 * mark, the month title, then the invites badge and sync button at its right
 * edge. Right block: navigation, Today, the period label, the view switcher,
 * search, settings, and the filled "New event" button.
 */
export function AppToolbar({
  calendarView,
  onChangeCalendarView,
}: {
  calendarView: CalendarView
  onChangeCalendarView: (view: CalendarView) => void
}) {
  const { activeDate, navigateToDate, scrollToNow, nowLineVisible } = useCalendarNavigation()

  // In 3-Day, "Now" centres today (yesterday | today | tomorrow), so the view
  // counts as on-today when today is any of its three columns.
  const today = new Date()
  const onToday =
    calendarView === "3day"
      ? [0, 1, 2].some((d) => isSameDay(addDays(activeDate, d), today))
      : isSameDay(activeDate, today)
  // "Focused" (resting outline style) only when nothing needs re-centering: in
  // week/3-Day that also requires the now-line to be in view. Out of focus the
  // button fills --today red — the standing invitation back to now.
  const focused = calendarView === "month" ? onToday : onToday && nowLineVisible

  return (
    <div className="h-14 shrink-0 flex items-stretch bg-surface-toolbar border-b border-divider">
      {/* Left block — exactly the sidebar width (300px). */}
      <div className="w-[300px] shrink-0 flex items-center gap-2 pl-4 pr-3 border-r border-divider">
        <SolsticeMark className="size-7" />
        <h1 className="text-[19px] font-semibold tracking-[-0.01em] leading-none whitespace-nowrap heading">
          {format(activeDate, "MMMM")}{" "}
          <span className="text-muted-foreground font-medium">{format(activeDate, "yyyy")}</span>
        </h1>
        <DragRegion className="grow h-full" />
        <InvitesBadge persistent />
        <SyncStatus />
      </div>

      {/* Right block — starts flush with the grid. */}
      <div className="flex grow min-w-0 items-center gap-2 px-3">
        <Button
          tabIndex={-1}
          variant="ghost"
          size="icon"
          aria-label="Previous"
          onClick={() => void navigateToDate(shiftByView(activeDate, calendarView, -1))}
        >
          <ChevronLeftIcon className="size-4" />
        </Button>
        <Button
          tabIndex={-1}
          variant="ghost"
          size="icon"
          aria-label="Next"
          onClick={() => void navigateToDate(shiftByView(activeDate, calendarView, 1))}
        >
          <ChevronRightIcon className="size-4" />
        </Button>

        <ShortcutTooltip text={calendarView === "month" ? "Go to today" : "Go to now"} shortcut="t">
          <Button
            tabIndex={-1}
            onClick={() => {
              // 3-Day: land with today as the middle column.
              const target = calendarView === "3day" ? addDays(new Date(), -1) : new Date()
              void navigateToDate(target)
              scrollToNow()
              // …and the now-dot answers with a 2s ripple (see NowDot).
              window.dispatchEvent(new CustomEvent(NOW_PULSE_EVENT))
            }}
            className={cn(
              "px-3 gap-1.5 text-xs font-semibold tracking-[0.04em]",
              focused
                ? "bg-background text-muted-foreground shadow-button-border hover:bg-secondary"
                : "bg-today text-white hover:bg-today/90",
            )}
          >
            <TargetIcon className="size-3.5" />
            {calendarView === "month" ? "Today" : "Now"}
          </Button>
        </ShortcutTooltip>

        <span className="text-xs font-normal text-muted-foreground numerical whitespace-nowrap px-1">
          {periodLabel(activeDate, calendarView)}
        </span>

        <DragRegion className="grow h-full min-w-2" />

        <ViewSwitcher value={calendarView} onChange={onChangeCalendarView} />

        <SearchBar className="w-[230px] starting:w-[230px]" eventPopoverSide="left" />
        <AppearanceToggle />
        <SettingsButton />
        <NewEventButton />
        {/* Only on desktops that give us no titlebar, so this is the window's
            single close affordance there. tabIndex -1 like its neighbours: the
            toolbar stays out of the tab order. */}
        <WindowCloseButton tabIndex={-1} className="ml-1" />
      </div>
    </div>
  )
}

/** `Week 30 · 20 – 26` in week view, the visible span in 3-Day, empty in month
 * (the left block's title already names the month). */
function periodLabel(activeDate: Date, view: CalendarView): string {
  if (view === "month") return ""
  if (view === "3day") {
    const end = addDays(activeDate, 2)
    return isSameMonth(activeDate, end)
      ? `${format(activeDate, "d")} – ${format(end, "d")}`
      : `${format(activeDate, "d MMM")} – ${format(end, "d MMM")}`
  }
  const start = startOfWeek(activeDate, { weekStartsOn: 1 })
  const end = endOfWeek(activeDate, { weekStartsOn: 1 })
  const span = isSameMonth(start, end)
    ? `${format(start, "d")} – ${format(end, "d")}`
    : `${format(start, "d MMM")} – ${format(end, "d MMM")}`
  return `Week ${format(activeDate, "I")} · ${span}`
}

const VIEWS: { view: CalendarView; name: string; shortcut: string }[] = [
  { view: "3day", name: "3-Day", shortcut: "3" },
  { view: "week", name: "Week", shortcut: "w" },
  { view: "month", name: "Month", shortcut: "m" },
]

/** Segmented 3-Day / Week / Month control on the --surface-track well. */
function ViewSwitcher({
  value,
  onChange,
}: {
  value: CalendarView
  onChange: (view: CalendarView) => void
}) {
  return (
    <div className="flex h-[30px] shrink-0 items-stretch rounded-md bg-surface-track p-[2px] gap-tab-gap">
      {VIEWS.map(({ view, name, shortcut }) => (
        <ShortcutTooltip key={view} text={`${name} view`} shortcut={shortcut}>
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onChange(view)}
            className={cn(
              "px-3 rounded-[5px] text-xs transition-colors cursor-pointer",
              value === view
                ? "bg-background text-foreground font-semibold tracking-[0.04em]"
                : "text-muted-foreground font-normal hover:text-foreground",
            )}
          >
            {name}
          </button>
        </ShortcutTooltip>
      ))}
    </div>
  )
}

/** Day/Night flip, shown only when the appearance is an explicit choice —
 * in System mode the OS drives it, so there's nothing to toggle. */
function AppearanceToggle() {
  const { appearance, resolved, toggleTheme } = useTheme()
  if (appearance === "system") return null
  const toNight = resolved === "light"
  return (
    <Button
      tabIndex={-1}
      variant="ghost"
      size="icon"
      aria-label={toNight ? "Switch to Solstice Night" : "Switch to Solstice Day"}
      title={toNight ? "Switch to Solstice Night" : "Switch to Solstice Day"}
      onClick={toggleTheme}
    >
      {toNight ? <MoonIcon className="size-4" /> : <SunIcon className="size-4" />}
    </Button>
  )
}

/** The one filled call-to-action: opens the compose card in the sidebar. */
function NewEventButton() {
  const { setIsDrafting } = useEventDraft()
  const { canCreate, promptToConnect } = useCreateEventGate()

  return (
    <Button
      tabIndex={-1}
      className="gap-1.5 shrink-0 text-xs font-semibold tracking-[0.04em]"
      onClick={() => {
        if (!canCreate) {
          promptToConnect()
          return
        }
        setIsDrafting(true)
      }}
    >
      <PlusIcon className="size-4" />
      New event
    </Button>
  )
}
