import { useEffect, useState } from "react"

import { rpc } from "@/rpc"

import { isMacOS } from "@/lib/utils"

/**
 * Whether the OS draws this window's titlebar — and therefore its close button.
 *
 * Mirrors the decision `lib.rs` and `openSettingsWindow` both make from
 * `needs_native_decorations`: macOS and stacking desktops (COSMIC, GNOME, KDE…)
 * get native chrome, while tiling WMs — Hyprland, sway, niri, and any session
 * with `XDG_CURRENT_DESKTOP` unset — get none, and the app has to draw its own
 * controls or the window can't be closed at all.
 *
 * Deliberately not `window.isDecorated()`: that needs a
 * `core:window:allow-is-decorated` capability the app doesn't grant, and this is
 * the same value the windows were created from.
 *
 * Starts `true` so a natively-decorated window never flashes a second close
 * button, and stays `true` if the call fails — a missing button is a smaller
 * problem than one doubled on top of a real titlebar.
 */
export function useNativeDecorations(): boolean {
  const [decorated, setDecorated] = useState(true)

  useEffect(() => {
    if (isMacOS) return
    let cancelled = false
    rpc.platform
      .needs_native_decorations()
      .then((needsNative) => {
        if (!cancelled) setDecorated(needsNative)
      })
      .catch(() => {
        // Leave it decorated; see the note above.
      })
    return () => {
      cancelled = true
    }
  }, [])

  return decorated
}
