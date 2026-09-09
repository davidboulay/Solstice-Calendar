import { getCurrentWindow } from "@tauri-apps/api/window"
import { useEffect, useState } from "react"

import { NAV_ITEMS, SettingsSidebar, SettingsTab } from "@/components/settings/SettingsSidebar"
import { DragRegion } from "@/components/ui/drag-region"

import { rpc } from "@/rpc"

import { useTheme } from "@/hooks/useTheme"
import { cn, isMacOS } from "@/lib/utils"

import { CloseIcon } from "@/icons/close"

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
  // Does the WM draw us a titlebar? This has to mirror the `decorations` that
  // openSettingsWindow passes — macOS or a stacking desktop — because on a
  // tiling WM (Hyprland, sway, niri: anything absent from
  // needs_native_decorations' list) there is no native close button, and
  // without one of our own the window cannot be closed at all.
  //
  // Deliberately not window.isDecorated(): that needs a
  // core:window:allow-is-decorated capability the app doesn't grant, whereas
  // this is the very value the window was created from.
  // Starts true so the button never flashes on desktops that do decorate.
  const [decorated, setDecorated] = useState(true)
  useTheme()

  useEffect(() => {
    if (isMacOS) return
    let cancelled = false
    rpc.platform
      .needs_native_decorations()
      .then((needsNative) => {
        if (!cancelled) setDecorated(needsNative)
      })
      .catch(() => {
        // Keep the button hidden rather than risk doubling up on a real titlebar.
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Escape closes the window, as a settings panel should — and on a tiling WM
  // it's the only in-app way out besides the button above.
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
  const { label, page: ActivePage } = activeItem

  return (
    <div className={cn("flex h-screen", { "pt-8": isMacOS })}>
      <DragRegion className="absolute top-0 left-0 right-0 h-5!" />

      {/* Sits above the drag region so the click closes instead of dragging. */}
      {!decorated && (
        <button
          type="button"
          aria-label="Close settings"
          onClick={() => void getCurrentWindow().close()}
          className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring absolute top-1.5 right-1.5 z-10 rounded-sm p-1 opacity-70 transition-opacity hover:opacity-100 focus-visible:ring-2 focus-visible:outline-hidden"
        >
          <CloseIcon className="size-3.5" />
        </button>
      )}

      <SettingsSidebar activeTab={activeTab} onTabChange={setActiveTab} />

      <div className="flex-1 flex flex-col gap-6 px-4 overflow-y-auto pb-8 pt-6">
        <h1 className="text-lg font-semibold heading">{label}</h1>

        <ActivePage />
      </div>
    </div>
  )
}
