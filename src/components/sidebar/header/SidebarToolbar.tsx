import { ComposeEventButton } from "@/components/sidebar/header/compose-event/ComposeEventButton"
import { InvitesBadge } from "@/components/toolbar/InvitesBadge"
import { SettingsButton } from "@/components/toolbar/SettingsButton"
import { SyncStatus } from "@/components/toolbar/SyncStatus"
import { SearchButton } from "@/components/toolbar/search/SearchButton"
import { DragRegion } from "@/components/ui/drag-region"

import { useEventDraft } from "@/contexts/EventDraftContext"

import { useBreakpoint } from "@/hooks/useBreakpoint"
import { useFullscreen } from "@/hooks/useFullscreen"
import { cn, isMacOS } from "@/lib/utils"

export function SidebarToolbar() {
  const isMd = useBreakpoint("md")
  const isFullscreen = useFullscreen()
  const { isDrafting } = useEventDraft()

  return (
    <div
      className={cn("flex items-center gap-3 relative", {
        "pl-[78px] md:pl-0": isMacOS && !isFullscreen,
        // On desktop the toolbar's New event button opens the compose card, so
        // the row only appears while composing (mobile keeps it always).
        "md:hidden": !isDrafting,
      })}
    >
      {/* On md+ the app toolbar owns these; keep them for the mobile layout. */}
      <div className="flex items-center gap-3 md:hidden">
        <InvitesBadge persistent />
        <SyncStatus />
      </div>

      <DragRegion className="grow" />

      <ComposeEventButton />

      {!isMd && (
        <div className="flex gap-2 items-center">
          <SettingsButton />

          <div className="w-10" />

          <SearchButton />
        </div>
      )}
    </div>
  )
}
