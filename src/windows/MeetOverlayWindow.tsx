import { getCurrentWindow } from "@tauri-apps/api/window"
import { openUrl } from "@tauri-apps/plugin-opener"
import { useEffect } from "react"

import { GoogleMeetIcon } from "@/icons/google-meet"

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
