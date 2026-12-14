import { CalendarList } from "@/components/sidebar/calendars/CalendarList"
import { SidebarHeader } from "@/components/sidebar/header/SidebarHeader"
import { Minical } from "@/components/sidebar/minical/Minical"
import { PeopleOverlaySection } from "@/components/sidebar/people/PeopleOverlaySection"
import { TimezoneClock } from "@/components/sidebar/timezones/TimezoneClock"

export function Sidebar() {
  return (
    <div
      // Suppress the webview's default context menu (Back / Reload / Inspect…)
      // in the left panel — it's not meaningful here.
      onContextMenu={(e) => e.preventDefault()}
      className="w-full md:w-[300px] flex flex-col shrink-0 md:border-r border-r-divider overflow-hidden md:bg-surface-sidebar"
    >
      <SidebarHeader />
      <Minical />
      <TimezoneClock />
      {/* Directly above the calendar list: it's about whose calendars you're
          looking at, so it belongs with them rather than wedged between the
          month and the clocks. */}
      <PeopleOverlaySection />
      <CalendarList />
    </div>
  )
}
