import { getCurrentWindow } from "@tauri-apps/api/window"
import { openUrl } from "@tauri-apps/plugin-opener"
import { useEffect } from "react"

import { Button } from "@/components/ui/button"

import { rpc } from "@/rpc"

import { reportFrontendError } from "@/lib/report-error"

import { CloseIcon } from "@/icons/close"
import { VideoIcon } from "@/icons/video"

/** Hard cap on how long the overlay may hold the screen. */
const MAX_ON_SCREEN_MS = 10 * 60 * 1000

function formatClock(ms: number, twelveHour: boolean): string {
  const d = new Date(ms)
  let h = d.getHours()
  const m = d.getMinutes().toString().padStart(2, "0")
  if (!twelveHour) return `${h.toString().padStart(2, "0")}:${m}`
  const ampm = h >= 12 ? "PM" : "AM"
  h = h % 12 || 12
  return `${h}:${m} ${ampm}`
}

/**
 * Ask the backend to destroy this window, falling back to doing it here.
 *
 * The backend goes first because every exit used to live inside this page — so
 * when something here misbehaved, a fullscreen, always-on-top, undecorated
 * window with no titlebar was left with no way to close it. `destroy` rather
 * than `close`, which only *requests* a close. Failures are reported: a dead
 * close button that says nothing is how this went unnoticed.
 */
async function dismiss() {
  try {
    await rpc.platform.close_meet_overlay()
    return
  } catch (e) {
    reportFrontendError("meet overlay: backend close failed", e)
  }
  try {
    await getCurrentWindow().destroy()
  } catch (e) {
    reportFrontendError("meet overlay: destroy failed too — window is stuck", e)
  }
}

/**
 * Full-screen "your meeting is starting" overlay, a few minutes before a
 * video-call event begins. Its own borderless, always-on-top window; everything
 * it needs arrives in the URL.
 */
export function MeetOverlayWindow() {
  const params = new URLSearchParams(window.location.search)
  const title = params.get("title") || "Meeting"
  const startMs = Number(params.get("start"))
  const endMs = Number(params.get("end"))
  const url = params.get("url") || ""
  const twelveHour = params.get("tf") === "12h"

  const close = () => void dismiss()
  const join = async () => {
    if (url) await openUrl(url)
    await dismiss()
  }

  // Ask to be raised once the page is up. `focus: true` at creation is only a
  // request, and a compositor with focus-stealing prevention may refuse it —
  // which is how this ended up loading behind other windows.
  useEffect(() => {
    void rpc.platform.focus_meet_overlay().catch((e) => {
      reportFrontendError("meet overlay: could not raise the window", e)
    })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close()
      if (e.key === "Enter" && url) void join()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  // Self-dismiss. A "meeting starting" nag that waits forever for a keypress
  // takes the whole screen hostage when nobody is at the machine. Go once the
  // meeting is clearly underway: at its end, or MAX_ON_SCREEN_MS after its
  // start, whichever comes first.
  useEffect(() => {
    const startedAt = Number.isFinite(startMs) ? startMs : Date.now()
    const endsAt = Number.isFinite(endMs) ? endMs : startedAt + MAX_ON_SCREEN_MS
    const deadline = Math.min(endsAt, startedAt + MAX_ON_SCREEN_MS)
    // Already past it (the machine was asleep): go at once.
    const id = setTimeout(close, Math.max(0, deadline - Date.now()))
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startMs, endMs])

  const hasTimes = Number.isFinite(startMs) && Number.isFinite(endMs)
  const durationMin = hasTimes ? Math.max(0, Math.round((endMs - startMs) / 60000)) : 0

  return (
    // The app's own surface, type and buttons — not a hand-picked neutral
    // palette. This was the one window that didn't look like Solstice.
    <div className="fixed inset-0 flex flex-col items-center justify-center gap-8 bg-background text-foreground select-none">
      <button
        type="button"
        onClick={close}
        aria-label="Close"
        title="Close (Esc)"
        className="absolute top-4 right-4 grid size-8 cursor-pointer place-content-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
      >
        <CloseIcon className="size-4" />
      </button>

      <div className="flex flex-col items-center gap-2 px-8 text-center">
        <span className="text-xs font-semibold tracking-[0.08em] text-muted-foreground uppercase">
          Starting now
        </span>
        <h1 className="max-w-3xl text-3xl leading-tight font-semibold tracking-[-0.015em] wrap-anywhere">
          {title}
        </h1>
        {hasTimes && (
          <div className="numerical text-base text-muted-foreground">
            {formatClock(startMs, twelveHour)} – {formatClock(endMs, twelveHour)}
            {durationMin > 0 && ` · ${durationMin} min`}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        {url && (
          <Button
            autoFocus
            size="lg"
            className="gap-2 px-6 text-xs font-semibold tracking-[0.06em] uppercase"
            onClick={() => void join()}
          >
            <VideoIcon className="size-4" />
            Join
          </Button>
        )}
        <Button variant="secondary" size="lg" className="px-6 text-sm" onClick={close}>
          Dismiss
        </Button>
      </div>
    </div>
  )
}
