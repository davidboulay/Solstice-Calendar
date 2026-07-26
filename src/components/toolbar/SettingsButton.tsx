import { WebviewWindow } from "@tauri-apps/api/webviewWindow"
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window"

import { Button } from "@/components/ui/button"
import { ShortcutTooltip } from "@/components/ui/shortcut-tooltip"

import { rpc } from "@/rpc"

import { isMacOS } from "@/lib/utils"

import { SettingsIcon } from "@/icons/settings"

export async function openSettingsWindow(tab?: string) {
  const existing = await WebviewWindow.getByLabel("settings")
  if (existing) {
    await existing.setFocus()
    return
  }

  const width = 780
  const height = 560
  const needsNative = await rpc.platform.needs_native_decorations()

  // Centre on the app window; fall back to centring on the monitor when the
  // window's position isn't available.
  let x: number
  let y: number
  try {
    const main = getCurrentWindow()
    const scale = await main.scaleFactor()
    const pos = (await main.outerPosition()).toLogical(scale)
    const size = (await main.outerSize()).toLogical(scale)
    x = Math.max(0, Math.round(pos.x + (size.width - width) / 2))
    y = Math.max(0, Math.round(pos.y + (size.height - height) / 2))
  } catch {
    const monitor = await currentMonitor()
    const mScale = monitor?.scaleFactor ?? 1
    const screenW = (monitor?.size.width ?? width) / mScale
    const screenH = (monitor?.size.height ?? height) / mScale
    x = Math.round((screenW - width) / 2)
    y = Math.round((screenH - height) / 2)
  }

  new WebviewWindow("settings", {
    url: `/?appWindow=settings${tab ? `&tab=${encodeURIComponent(tab)}` : ""}`,
    title: "Settings",
    titleBarStyle: isMacOS ? "overlay" : undefined,
    width,
    height,
    resizable: false,
    transparent: true, // lets #root's rounded bottom corners show through
    decorations: isMacOS || needsNative,
    // Window chrome follows the OS light/dark setting (theme omitted = system).
    x,
    y,
    parent: getCurrentWindow(),
  })
}

export const SettingsButton = () => {
  return (
    <ShortcutTooltip text="Settings" shortcut="mod+comma">
      <Button tabIndex={-1} size="icon" variant="ghost" onClick={() => openSettingsWindow()}>
        <SettingsIcon className="size-4" />
      </Button>
    </ShortcutTooltip>
  )
}
