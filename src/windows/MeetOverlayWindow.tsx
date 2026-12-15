import { getCurrentWindow } from "@tauri-apps/api/window"
import { openUrl } from "@tauri-apps/plugin-opener"
import { useEffect, useState } from "react"

import { MeetingLogo } from "@/components/MeetingLogo"
import { Button } from "@/components/ui/button"

import { rpc } from "@/rpc"

import { useTheme } from "@/hooks/useTheme"
import { findMeetingLink, joinLabel } from "@/lib/meeting-links"
import { reportFrontendError } from "@/lib/report-error"

import { CloseIcon } from "@/icons/close"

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

/** How long to wait for the backend before closing the window from here.
 *
 * Not optional. An `await` on a call that never settles is a dead button that
 * reports nothing — the close path only had a `catch`, so a request that hung
 * rather than failed left no trace and no fallback. */
const BACKEND_CLOSE_TIMEOUT_MS = 1500

/** After this long still on screen, stop looking broken and say what to do. */
const STUCK_AFTER_MS = 2500

function timeout(ms: number): Promise<never> {
  return new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), ms))
}

/**
 * Ask the backend to destroy this window, falling back to doing it here.
 *
 * The backend goes first because every exit used to live inside this page — so
 * when something here misbehaved, a fullscreen, always-on-top, undecorated
 * window with no titlebar was left with no way to close it. It logs its way
 * through, both because a dead close button that says nothing is how this went
 * unnoticed, and because a report of exactly that had left nothing in the log to
 * tell the failures apart.
 */
async function dismiss(reason: string) {
  void logInfo(`meet overlay: close requested (${reason})`)
  try {
    await Promise.race([rpc.platform.close_meet_overlay(reason), timeout(BACKEND_CLOSE_TIMEOUT_MS)])
    return
  } catch (e) {
    reportFrontendError("meet overlay: backend close failed or hung", e)
  }
  // A different route out: this goes over core window IPC rather than our own
  // command layer, so it can still work when that layer is the problem.
  try {
    await getCurrentWindow().destroy()
  } catch (e) {
    reportFrontendError("meet overlay: destroy failed too — window is stuck", e)
  }
}

/** Log a line to the app's log file, never throwing. */
async function logInfo(line: string) {
  try {
    const { info } = await import("@tauri-apps/plugin-log")
    await info(line)
  } catch {
    // Console only.
  }
}

/**
 * Full-screen "your meeting is starting" overlay, a few minutes before a
 * video-call event begins. Its own borderless, always-on-top window; everything
 * it needs arrives in the URL.
 */
export function MeetOverlayWindow() {
  // The same theme as the main window: read from config.toml, Auto resolved
  // the way the desktop reports it, and live changes followed. Without this
  // the window only had index.html's quick-start guess from localStorage.
  useTheme()
  const params = new URLSearchParams(window.location.search)
  const title = params.get("title") || "Meeting"
  const startMs = Number(params.get("start"))
  const endMs = Number(params.get("end"))
  const url = params.get("url") || ""
  const meeting = findMeetingLink({ conference_url: url })
  const twelveHour = params.get("tf") === "12h"

  // Whether a close is in flight, and whether it's taking suspiciously long.
  // The complaint was a button that appeared to do nothing; now it shows that it
  // was pressed, and if the window is still here after a few seconds it says how
  // to get rid of it by hand.
  const [closing, setClosing] = useState(false)
  const [stuck, setStuck] = useState(false)

  // Every exit says which one it was. "It closed on its own" and "it wouldn't
  // close" are both reports we couldn't investigate, because the log recorded
  // neither the trigger nor the attempt.
  const close = (reason: string) => {
    setClosing(true)
    void dismiss(reason)
  }
  const join = async () => {
    if (url) await openUrl(url)
    close("join")
  }

  useEffect(() => {
    if (!closing) return
    const id = setTimeout(() => setStuck(true), STUCK_AFTER_MS)
    return () => clearTimeout(id)
  }, [closing])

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
      if (e.key === "Escape") close("escape key")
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
    const id = setTimeout(() => close("meeting underway"), Math.max(0, deadline - Date.now()))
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
        onClick={(e) => close(`corner button (detail=${e.detail})`)}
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
            className="gap-2 px-6 text-sm font-semibold"
            onClick={() => void join()}
          >
            <MeetingLogo url={url} />
            {/* Same wording as every other Join button: "Join with Google Meet". */}
            {meeting ? joinLabel(meeting) : "Join meeting"}
          </Button>
        )}
        <Button
          variant="secondary"
          size="lg"
          className="px-6 text-sm"
          // Deliberately not disabled while closing: this is the window that has
          // been stuck before, and a second press must always be possible.
          onClick={(e) => close(`dismiss button (detail=${e.detail})`)}
        >
          {closing ? "Closing…" : "Dismiss"}
        </Button>
      </div>

      {stuck && (
        <p className="absolute bottom-6 text-xs text-muted-foreground">
          Still closing. If this window stays, press Alt+F4 — the compositor can close it without
          this page.
        </p>
      )}
    </div>
  )
}
