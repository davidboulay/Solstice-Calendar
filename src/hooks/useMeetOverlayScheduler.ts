import { useEffect, useRef } from "react"

import { useCalEvents } from "@/contexts/CalEventsContext"
import { useCalendars } from "@/contexts/CalendarStateContext"
import { useSettings } from "@/contexts/SettingsContext"

import { eventKey } from "@/lib/cal-events"
import { toInteropDate } from "@/lib/event-time"
import { isDeclinedEvent } from "@/lib/event-utils"
import { openMeetOverlay } from "@/lib/meet-overlay"

const TICK_MS = 30 * 1000
const SHOWN_KEY = "meetOverlayShown"

// Persist the set of already-shown occurrences so a reload within the window
// doesn't re-pop the overlay. Entries are pruned once their start is well past.
function loadShown(): Map<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(SHOWN_KEY) ?? "[]") as [string, number][]
    return new Map(raw)
  } catch {
    return new Map()
  }
}
function saveShown(m: Map<string, number>) {
  try {
    localStorage.setItem(SHOWN_KEY, JSON.stringify([...m.entries()]))
  } catch {
    /* ignore quota / private-mode failures */
  }
}

/**
 * Watches upcoming events and, a few minutes before a video-call event starts,
 * pops the full-screen {@link openMeetOverlay}. Mount once in the main window.
 */
export function useMeetOverlayScheduler() {
  const { calendarEvents } = useCalEvents()
  const {
    timeFormat,
    notificationsEnabled,
    meetOverlayEnabled,
    meetOverlayLeadMinutes,
    meetOverlayShared,
  } = useSettings()
  const { calendars, hiddenCalendarSlugs } = useCalendars()

  const shownRef = useRef<Map<string, number>>(loadShown())

  useEffect(() => {
    // Two switches: notifications overall, and this one specifically — a window
    // that fills the screen deserves its own.
    if (!notificationsEnabled || !meetOverlayEnabled) return
    const leadMs = meetOverlayLeadMinutes * 60 * 1000

    const tick = () => {
      const now = Date.now()
      const shown = shownRef.current

      // Prune entries whose meeting started over an hour ago.
      let mutated = false
      for (const [k, startMs] of shown) {
        if (startMs < now - 60 * 60 * 1000) {
          shown.delete(k)
          mutated = true
        }
      }

      for (const event of calendarEvents) {
        if (!event.conference_url) continue
        if (hiddenCalendarSlugs.has(event.calendar_slug)) continue
        // Only your main calendar takes over the screen. Ownership was the wrong
        // test: a team calendar you created and share with others is owned by
        // you, and its meetings still aren't the ones you personally need to
        // drop everything for. Google's `primary` (Graph's `isDefaultCalendar`)
        // is the calendar your own invitations land on, which is the one you want
        // shouting at you. Everything else is opt-in.
        if (!meetOverlayShared) {
          const cal = calendars.find((c) => c.slug === event.calendar_slug)
          if (cal && cal.is_primary === false) continue
        }
        if (isDeclinedEvent(event, calendars)) continue

        const startMs = toInteropDate(event.start).getTime()
        if (!Number.isFinite(startMs)) continue
        // Only meetings starting within the lead window (and not already past).
        if (startMs <= now || startMs > now + leadMs) continue

        const key = `${eventKey(event)}::${startMs}`
        if (shown.has(key)) continue

        shown.set(key, startMs)
        mutated = true
        void openMeetOverlay({
          title: event.summary || "Meeting",
          startMs,
          endMs: toInteropDate(event.end).getTime(),
          url: event.conference_url,
          timeFormat,
        })
      }

      if (mutated) saveShown(shown)
    }

    tick()
    const id = setInterval(tick, TICK_MS)
    return () => clearInterval(id)
  }, [
    calendarEvents,
    calendars,
    hiddenCalendarSlugs,
    notificationsEnabled,
    meetOverlayEnabled,
    meetOverlayLeadMinutes,
    meetOverlayShared,
    timeFormat,
  ])

  useMeetOverlayDevTrigger(timeFormat)
}

/**
 * Ctrl+Shift+O opens the overlay with a dummy meeting — development builds only.
 *
 * Otherwise this window is only reachable by waiting for a real meeting to come
 * within the lead time, which is exactly why its own exits went untested long
 * enough for a stuck one to reach a release.
 */
function useMeetOverlayDevTrigger(timeFormat: string) {
  useEffect(() => {
    if (!import.meta.env.DEV) return
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey || e.key.toLowerCase() !== "o") return
      e.preventDefault()
      const startMs = Date.now() + 5 * 60 * 1000
      void openMeetOverlay({
        title: "Sample standup (dev trigger)",
        startMs,
        endMs: startMs + 30 * 60 * 1000,
        url: "https://meet.jit.si/solstice-dev-dummy",
        timeFormat,
      })
    }
    window.addEventListener("keydown", onKey)

    // `VITE_TEST_OVERLAY=1 just dev` pops it a few seconds after start, so the
    // window can be exercised without driving the GUI — which on Wayland is not
    // something X11 tooling can do reliably.
    const auto = import.meta.env.VITE_TEST_OVERLAY
      ? setTimeout(
          () => onKey(new KeyboardEvent("keydown", { key: "O", ctrlKey: true, shiftKey: true })),
          4000,
        )
      : undefined

    return () => {
      window.removeEventListener("keydown", onKey)
      if (auto) clearTimeout(auto)
    }
  }, [timeFormat])
}
