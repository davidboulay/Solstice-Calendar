import { getCurrentWindow } from "@tauri-apps/api/window"

import { useNativeDecorations } from "@/hooks/useNativeDecorations"
import { cn } from "@/lib/utils"

import { CloseIcon } from "@/icons/close"

/**
 * The window's own close cross, drawn only where the OS won't draw one.
 *
 * On a tiling WM our windows are created undecorated, so nothing in the chrome
 * offered a way out: the settings window was impossible to dismiss without the
 * compositor's own close binding, and the main window had no close control
 * either.
 *
 * No minimise sibling on purpose — tiling compositors have no minimised state
 * for it to mean anything in.
 *
 * `close()` suits both callers: `lib.rs` intercepts CloseRequested for "main"
 * and hides to the tray so reminders keep firing, while other windows close for
 * real.
 */
export function WindowCloseButton({
  className,
  label = "Close window",
  tabIndex,
}: {
  className?: string
  label?: string
  tabIndex?: number
}) {
  const decorated = useNativeDecorations()
  if (decorated) return null

  return (
    <button
      type="button"
      tabIndex={tabIndex}
      aria-label={label}
      title={label}
      onClick={() => void getCurrentWindow().close()}
      className={cn(
        "text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:ring-ring shrink-0 cursor-pointer rounded-md p-1.5 transition-colors focus-visible:ring-2 focus-visible:outline-hidden",
        className,
      )}
    >
      <CloseIcon className="size-3.5" />
    </button>
  )
}
