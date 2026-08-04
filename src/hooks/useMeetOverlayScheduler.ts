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
        // A calendar shared with you is full of meetings that aren't yours to
        // join, and each would take over the screen. Opt-in only.
        if (!meetOverlayShared) {
          const cal = calendars.find((c) => c.slug === event.calendar_slug)
          if (cal && cal.is_owner === false) continue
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
}
