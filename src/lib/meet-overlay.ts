import { WebviewWindow } from "@tauri-apps/api/webviewWindow"
import { currentMonitor, primaryMonitor } from "@tauri-apps/api/window"

import { rpc } from "@/rpc"

export const MEET_OVERLAY_LABEL = "meet-overlay"

/** Backstop close, a little after the overlay's own 10-minute self-dismiss. */
const WATCHDOG_MS = 12 * 60 * 1000

/** Full-screen "meeting starting" overlay on the primary monitor, à la
 * Fantastical — shown a few minutes before a video-call event begins. Only one
 * exists at a time; a second request while it's up is ignored. */
export async function openMeetOverlay(p: {
  title: string
  startMs: number
  endMs: number
  url: string
  /** "12h" | "24h" — how to render the time range. */
  timeFormat: string
}) {
  const existing = await WebviewWindow.getByLabel(MEET_OVERLAY_LABEL)
  if (existing) {
    // Already up: raise it from the backend, where set_focus is retried
    // alongside always-on-top.
    await rpc.platform.focus_meet_overlay()
    return
  }

  // Prefer the primary monitor; fall back to whichever the app is on.
  const monitor = (await primaryMonitor()) ?? (await currentMonitor())

  const query = new URLSearchParams({
    appWindow: MEET_OVERLAY_LABEL,
    title: p.title,
    start: String(p.startMs),
    end: String(p.endMs),
    url: p.url,
    tf: p.timeFormat,
  })

  new WebviewWindow(MEET_OVERLAY_LABEL, {
    url: `/?${query.toString()}`,
    title: "Meeting starting",
    // Position on the primary monitor first, then go full-screen there.
    x: monitor?.position.x,
    y: monitor?.position.y,
    fullscreen: true,
    alwaysOnTop: true,
    decorations: false,
    focus: true,
    skipTaskbar: true,
  })

  // Watchdog, armed in the backend rather than kept as a timer here. The
  // overlay dismisses itself when the meeting is underway, but every one of its
  // exits (Escape, the buttons, that timer) lives inside its own webview — so if
  // that webview fails to render, a fullscreen always-on-top undecorated window
  // with no titlebar is stranded on screen with no way to close it. A timer in
  // the backend closes it by label from outside, and unlike a setTimeout in this
  // window it also survives *this* page reloading.
  // Fire-and-forget: arming the backstop must never be able to break opening
  // the overlay, which is the part the user is waiting for.
  void rpc.platform.arm_meet_overlay_watchdog(WATCHDOG_MS / 1000).catch(() => {})
}
