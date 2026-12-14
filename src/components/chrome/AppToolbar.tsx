import {
  addDays,
  addMonths,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfWeek,
} from "date-fns"

import { NewEventButton } from "@/components/chrome/NewEventButton"
import { WindowCloseButton } from "@/components/chrome/WindowCloseButton"
import { InvitesBadge } from "@/components/toolbar/InvitesBadge"
import { SettingsButton } from "@/components/toolbar/SettingsButton"
import { SyncStatus } from "@/components/toolbar/SyncStatus"
import { SearchBar } from "@/components/toolbar/search/SearchBar"
import { Button } from "@/components/ui/button"
import { DragRegion } from "@/components/ui/drag-region"
import { ShortcutTooltip } from "@/components/ui/shortcut-tooltip"

import { useCalendarNavigation } from "@/contexts/CalendarStateContext"

import { NOW_PULSE_EVENT } from "@/hooks/useNowPulse"
import { useTheme } from "@/hooks/useTheme"
import { CalendarView } from "@/lib/calendar-view"
import { cn } from "@/lib/utils"

import { ChevronLeftIcon } from "@/icons/chevron-left"
import { ChevronRightIcon } from "@/icons/chevron-right"
import { MoonIcon } from "@/icons/moon"
import { SidebarIcon } from "@/icons/sidebar"
import { SunIcon } from "@/icons/sun"
import { TargetIcon } from "@/icons/target"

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
 * The one toolbar, above the grid (the sidebar now runs full height beside it).
 * Left: show-sidebar (when hidden), Today/Now, the arrows, the month title and
 * the period. Right: the command bar, the view switcher, invitations, Day/Night,
 * settings and New event.
 */
export function AppToolbar({
  calendarView,
  onChangeCalendarView,
  onShowSidebar,
}: {
  calendarView: CalendarView
  onChangeCalendarView: (view: CalendarView) => void
  /** Set when the sidebar is hidden but there's room to bring it back. */
  onShowSidebar?: () => void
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
    // A size container: every control below picks its form from the toolbar's
    // own width (which depends on whether the sidebar is open), not the
    // window's. Tiers, widest first (each sized so the month title still fits
    // whole beside everything the tier keeps):
    //   ≥1200  everything, with the week/period label
    //   <1200  no period label, narrower command bar
    //   <1000  command bar collapses to an icon (it widens while in use) and
    //          New event becomes an icon
    //   <820   smaller title, no Day/Night button (it stays in Settings)
    //   <680   short view names, tighter gaps
    //   <560   short month name, icon-only Today
    <div className="@container h-14 shrink-0 flex items-center gap-1.5 @max-[680px]:gap-1 px-3 @max-[680px]:px-2 bg-surface-toolbar border-b border-divider [&>*]:shrink-0">
      {onShowSidebar && (
        <Button
          tabIndex={-1}
          variant="ghost"
          size="icon"
          aria-label="Show sidebar"
          title="Show sidebar (Ctrl B)"
          onClick={onShowSidebar}
        >
          <SidebarIcon className="size-4 text-muted-foreground" />
        </Button>
      )}

      <ShortcutTooltip text={calendarView === "month" ? "Go to today" : "Go to now"} shortcut="t">
        <Button
          tabIndex={-1}
          aria-label={calendarView === "month" ? "Go to today" : "Go to now"}
          onClick={() => {
            // 3-Day: land with today as the middle column.
            const target = calendarView === "3day" ? addDays(new Date(), -1) : new Date()
            void navigateToDate(target)
            scrollToNow()
            // …and the now-dot answers with a 2s ripple (see NowDot).
            window.dispatchEvent(new CustomEvent(NOW_PULSE_EVENT))
          }}
          className={cn(
            "px-3 gap-1.5 text-xs font-semibold @max-[560px]:w-9 @max-[560px]:px-0",
            focused
              ? "bg-background text-foreground shadow-button-border hover:bg-secondary"
              : "bg-today text-white hover:bg-today/90",
          )}
        >
          <TargetIcon className={cn("size-3.5", focused && "hidden @max-[560px]:block")} />
          <span className="@max-[560px]:hidden">{calendarView === "month" ? "Today" : "Now"}</span>
        </Button>
      </ShortcutTooltip>

      <div className="flex">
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
      </div>

      {/* The one item allowed to shrink: when the command bar widens in a
          narrow toolbar, the title truncates instead of pushing controls off. */}
      <h1 className="shrink! min-w-0 truncate pl-1 text-[21px] @max-[820px]:text-lg font-semibold tracking-[-0.01em] leading-none whitespace-nowrap heading">
        <span className="@max-[560px]:hidden">{format(activeDate, "MMMM")}</span>
        <span className="hidden @max-[560px]:inline">{format(activeDate, "MMM")}</span>{" "}
        <span className="text-muted-foreground font-medium">{format(activeDate, "yyyy")}</span>
      </h1>
      <span className="text-xs text-muted-foreground numerical whitespace-nowrap px-1 hidden @min-[1200px]:inline">
        {periodLabel(activeDate, calendarView)}
      </span>

      <DragRegion className="grow shrink! h-full min-w-2" />

      <SearchBar
        className="h-9 rounded-[10px] @max-[1000px]:not-focus:not-data-filled:placeholder:text-transparent"
        widthClassName="w-[220px] @min-[1200px]:w-[260px] @max-[1000px]:w-9 @max-[1000px]:focus:w-[240px] @max-[1000px]:data-filled:w-[240px]"
        shortcutClassName="@max-[1000px]:hidden"
        eventPopoverSide="left"
      />
      <ViewSwitcher value={calendarView} onChange={onChangeCalendarView} />
      {/* In the sidebar (top row and footer); here only while it is hidden. */}
      {onShowSidebar && <InvitesBadge persistent />}
      {onShowSidebar && <SyncStatus />}
      <AppearanceToggle className="@max-[820px]:hidden" />
      <SettingsButton />
      {/* Create lives at the top of the sidebar; while it's hidden, here. */}
      {onShowSidebar && (
        <NewEventButton
          label="New"
          className="text-xs @max-[1000px]:w-9 @max-[1000px]:px-0"
          labelClassName="@max-[1000px]:hidden"
        />
      )}
      {/* Only on desktops that give us no titlebar, so this is the window's
          single close affordance there. tabIndex -1 like its neighbours: the
          toolbar stays out of the tab order. */}
      <WindowCloseButton tabIndex={-1} className="ml-1" />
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

const VIEWS: { view: CalendarView; name: string; short: string; shortcut: string }[] = [
  { view: "3day", name: "3 days", short: "3D", shortcut: "3" },
  { view: "week", name: "Week", short: "7D", shortcut: "w" },
  { view: "month", name: "Month", short: "30D", shortcut: "m" },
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
    <div
      role="group"
      aria-label="View"
      className="flex h-9 shrink-0 items-stretch rounded-[10px] bg-surface-track p-[3px] gap-0.5"
    >
      {VIEWS.map(({ view, name, short, shortcut }) => (
        <ShortcutTooltip key={view} text={`${name} view`} shortcut={shortcut}>
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => e.preventDefault()}
            aria-pressed={value === view}
            aria-label={name}
            onClick={() => onChange(view)}
            className={cn(
              "px-3 @max-[680px]:px-2 rounded-[7px] text-xs transition-colors cursor-pointer whitespace-nowrap",
              value === view
                ? "bg-background text-foreground font-semibold shadow-[0_1px_2px_rgb(0_0_0/0.12)]"
                : "text-muted-foreground font-medium hover:text-foreground",
            )}
          >
            <span className="@max-[680px]:hidden">{name}</span>
            <span className="hidden @max-[680px]:inline">{short}</span>
          </button>
        </ShortcutTooltip>
      ))}
    </div>
  )
}

/** Day/Night flip, shown only when the appearance is an explicit choice —
 * in System mode the OS drives it, so there's nothing to toggle. */
function AppearanceToggle({ className }: { className?: string }) {
  const { appearance, resolved, toggleTheme } = useTheme()
  if (appearance === "system") return null
  const toNight = resolved === "light"
  return (
    <Button
      tabIndex={-1}
      variant="ghost"
      size="icon"
      aria-label={toNight ? "Switch to Night" : "Switch to Day"}
      title={toNight ? "Switch to Night" : "Switch to Day"}
      className={className}
      onClick={toggleTheme}
    >
      {toNight ? <MoonIcon className="size-4" /> : <SunIcon className="size-4" />}
    </Button>
  )
}
