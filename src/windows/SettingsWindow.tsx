import { getCurrentWindow } from "@tauri-apps/api/window"
import { useEffect, useState } from "react"

import { WindowCloseButton } from "@/components/chrome/WindowCloseButton"
import { NAV_ITEMS, SettingsSidebar, SettingsTab } from "@/components/settings/SettingsSidebar"
import { DragRegion } from "@/components/ui/drag-region"

import { useTheme } from "@/hooks/useTheme"
import { cn, isMacOS } from "@/lib/utils"

function initialTab(): SettingsTab {
  const tab = new URLSearchParams(window.location.search).get("tab")
  return NAV_ITEMS.some((item) => item.tab === tab) ? (tab as SettingsTab) : "general"
}

/**
 * True while a Radix layer (Select, DropdownMenu, Popover, Dialog) is open.
 *
 * Those dismiss themselves on Escape but don't stop the event, so without this
 * check a single Escape would close the whole window instead of the dropdown
 * the user was actually looking at. Settings uses all four.
 *
 * Selects, menus and popovers all mount inside the popper wrapper (our
 * SelectContent defaults to position="popper"); dialogs are matched on the role
 * Radix sets rather than our own data-slot, so an alert-dialog counts too.
 */
function hasOpenOverlay() {
  return Boolean(
    document.querySelector(
      '[data-radix-popper-content-wrapper], [role="dialog"][data-state="open"]',
    ),
  )
}

export function SettingsWindow() {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab)
  useTheme()

  // Escape closes the window, as a settings panel should — and on a tiling WM
  // it's the only in-app way out besides the button below.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || hasOpenOverlay()) return
      void getCurrentWindow().close()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [])

  const activeItem = NAV_ITEMS.find((item) => item.tab === activeTab)
  if (!activeItem) return null
  const { label, description, page: ActivePage } = activeItem

  return (
    <div className={cn("flex h-screen", { "pt-8": isMacOS })}>
      <DragRegion className="absolute top-0 left-0 right-0 h-5!" />

      {/* Sits above the drag region so the click closes instead of dragging.
          Renders nothing where the OS supplies a titlebar. */}
      <WindowCloseButton label="Close settings" className="absolute top-1.5 right-1.5 z-10" />

      <SettingsSidebar activeTab={activeTab} onTabChange={setActiveTab} />

      {/* The page on a card over a soft tint, capped in width so lines stay
          readable in a wide window. */}
      <div className="flex-1 overflow-y-auto bg-surface-grid">
        <div className="mx-auto flex w-full max-w-[720px] flex-col gap-5 px-8 pt-10 pb-10">
          <header className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold heading">{label}</h1>
            <p className="text-sm text-muted-foreground">{description}</p>
          </header>
          <div className="rounded-xl bg-background p-6 shadow-input-border">
            <ActivePage />
          </div>
        </div>
      </div>
    </div>
  )
}
