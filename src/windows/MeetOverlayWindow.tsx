import { getCurrentWindow } from "@tauri-apps/api/window"
import { openUrl } from "@tauri-apps/plugin-opener"
import { useEffect } from "react"

import { GoogleMeetIcon } from "@/icons/google-meet"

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
 * Full-screen "your meeting is starting" overlay, shown a few minutes before a
 * video-call event begins (mirrors Fantastical). Runs in its own borderless,
 * always-on-top window; all it needs comes in via URL params.
 */
export function MeetOverlayWindow() {
  const params = new URLSearchParams(window.location.search)
  const title = params.get("title") || "Meeting"
  const startMs = Number(params.get("start"))
  const endMs = Number(params.get("end"))
  const url = params.get("url") || ""
  const twelveHour = params.get("tf") === "12h"

  const close = () => void getCurrentWindow().close()
  const join = async () => {
    if (url) await openUrl(url)
    await getCurrentWindow().close()
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close()
      if (e.key === "Enter" && url) void join()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  // Self-dismiss. This window is fullscreen, always-on-top and undecorated, so
  // a "meeting starting" nag that waits forever for a keypress takes the whole
  // screen hostage when nobody is at the machine. Go away once the meeting is
  // clearly underway: at its end time, or MAX_ON_SCREEN_MS after it started,
  // whichever comes first.
  useEffect(() => {
    const startedAt = Number.isFinite(startMs) ? startMs : Date.now()
    const endsAt = Number.isFinite(endMs) ? endMs : startedAt + MAX_ON_SCREEN_MS
    const deadline = Math.min(endsAt, startedAt + MAX_ON_SCREEN_MS)
    // Already past the deadline (e.g. the machine was asleep): close at once.
    const delay = Math.max(0, deadline - Date.now())
    const id = setTimeout(close, delay)
    return () => clearTimeout(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startMs, endMs])

  const hasTimes = Number.isFinite(startMs) && Number.isFinite(endMs)
  const durationMin = hasTimes ? Math.max(0, Math.round((endMs - startMs) / 60000)) : 0

  return (
    <div className="fixed inset-0 flex flex-col items-center justify-center gap-6 bg-neutral-900 text-neutral-100 select-none">
      <div className="flex items-center gap-3">
        <GoogleMeetIcon className="size-8" />
        <span className="text-2xl font-medium">{title}</span>
      </div>

      {hasTimes && (
        <div className="text-base text-neutral-400">
          {formatClock(startMs, twelveHour)} – {formatClock(endMs, twelveHour)} ({durationMin}{" "}
          minutes)
        </div>
      )}

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={close}
          className="rounded-md bg-neutral-700 px-6 py-2 text-sm font-medium text-neutral-100 hover:bg-neutral-600 transition-colors"
        >
          Close
        </button>
        {url && (
          <button
            type="button"
            autoFocus
            onClick={() => void join()}
            className="rounded-md bg-blue-500 px-6 py-2 text-sm font-medium text-white hover:bg-blue-400 transition-colors"
          >
            Join
          </button>
        )}
      </div>
    </div>
  )
}
