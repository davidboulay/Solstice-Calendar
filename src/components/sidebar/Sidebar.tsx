import { useState } from "react"

import { NewEventButton } from "@/components/chrome/NewEventButton"
import { SolsticeMark } from "@/components/chrome/SolsticeMark"
import { CalendarList } from "@/components/sidebar/calendars/CalendarList"
import { Minical } from "@/components/sidebar/minical/Minical"
import { PeopleOverlaySection } from "@/components/sidebar/people/PeopleOverlaySection"
import { SidebarClocks } from "@/components/sidebar/timezones/SidebarClocks"
import { UpNext } from "@/components/sidebar/upnext/UpNext"
import { InvitesBadge } from "@/components/toolbar/InvitesBadge"
import { SyncStatus } from "@/components/toolbar/SyncStatus"
import { Button } from "@/components/ui/button"
import { DragRegion } from "@/components/ui/drag-region"

import { cn } from "@/lib/utils"

import { SidebarIcon } from "@/icons/sidebar"

/**
 * Full-height left panel, laid out like Google Calendar's: Create at the top,
 * the brand and the hide button in the footer. Between them:
 * "what's next?" (Up next), "where am I?" (the month and the clocks), then
 * "whose time?" (people and calendars).
 */
export function Sidebar({ onCollapse }: { onCollapse: () => void }) {
  // True once the list has scrolled under the Create row: the row then shows
  // a divider and a soft shadow, so it reads as a layer above the list.
  const [scrolled, setScrolled] = useState(false)
  return (
    <aside
      aria-label="Sidebar"
      // Suppress the webview's default context menu (Back / Reload / Inspect…)
      // in the left panel — it's not meaningful here.
      onContextMenu={(e) => e.preventDefault()}
      className="w-[272px] shrink-0 flex flex-col overflow-hidden border-r border-divider bg-surface-sidebar"
    >
      {/* Create gets its own section at the top, at full size and on the same
          20px margin as the sections below. The space around it drags the
          window (the button sits above the drag layer). */}
      <div
        className={cn(
          "relative z-10 shrink-0 px-5 pt-5 pb-4 border-b bg-surface-sidebar transition-[border-color,box-shadow] duration-150",
          scrolled
            ? "border-divider shadow-[0_8px_16px_-10px_rgb(0_0_0/0.18)]"
            : "border-transparent",
        )}
      >
        <DragRegion className="absolute inset-0 h-full" />
        <div className="relative flex items-center justify-between gap-1.5">
          <NewEventButton label="Create" elevated />
          {/* Pending invitations and the hide button, opposite Create. Exactly one badge is
              mounted at a time (it also drives the tray dot): here, or in the
              toolbar while the sidebar is hidden. */}
          <span className="grow" />
          <InvitesBadge persistent />
          <Button
            tabIndex={-1}
            variant="ghost"
            size="icon"
            aria-label="Hide sidebar"
            title="Hide sidebar (Ctrl B)"
            onClick={onCollapse}
          >
            <SidebarIcon className="size-4 text-muted-foreground" />
          </Button>
        </div>
      </div>

      {/* Everything between the Create row and the footer scrolls as one,
          like Google Calendar's sidebar. */}
      <div
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
        className="flex flex-col gap-4 pt-1 pb-2 min-h-0 grow overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
      >
        <UpNext />
        <Minical />
        <SidebarClocks />
        <PeopleOverlaySection />
        <CalendarList />
      </div>

      {/* The brand and the sync state, pinned. The toolbar's tint and a soft
          upward shadow set it apart, so the list reads as scrolling under it. */}
      <div className="relative z-10 h-12 shrink-0 flex items-center gap-2 pl-5 pr-4 border-t border-divider bg-surface-toolbar shadow-[0_-8px_16px_-10px_rgb(0_0_0/0.18)]">
        <SolsticeMark className="size-6" />
        <span className="text-[15px] font-semibold heading">Solstice</span>
        <span className="grow" />
        {/* Sync state and "sync now". It lived in a status bar under the grid,
            which then held nothing else. */}
        <SyncStatus withLabel />
      </div>
    </aside>
  )
}
