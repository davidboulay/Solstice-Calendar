import { useEffect } from "react"

import { EditEvent } from "@/components/event-parts/EditEvent"

import { useCalEvents } from "@/contexts/CalEventsContext"
import { useRecurrenceEdit } from "@/contexts/RecurrenceEditContext"

import { eventKey } from "@/lib/cal-events"

/**
 * The open event, docked to the right of the calendar so the week stays in
 * view while you read, RSVP, join or edit. Replaces the popover that used to
 * float beside the clicked tile.
 *
 * The editor is keyed by event: switching to another event unmounts the old
 * one, which is when EditEvent saves pending edits, so an edit is never lost by
 * clicking the next event.
 */
export function EventInspector() {
  const { activeEvent, setActiveEventKey } = useCalEvents()
  const { requestSave } = useRecurrenceEdit()

  // Escape closes the panel unless something layered on top of it (a dialog,
  // a dropdown) or a text field should get the key first.
  useEffect(() => {
    if (!activeEvent) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      if (document.querySelector("[role='dialog'], [data-radix-popper-content-wrapper]")) return
      const el = document.activeElement
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        (el instanceof HTMLElement && el.isContentEditable)
      ) {
        return
      }
      setActiveEventKey(null)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [activeEvent, setActiveEventKey])

  if (!activeEvent) return null

  return (
    <aside
      aria-label="Event details"
      onContextMenu={(e) => e.preventDefault()}
      className="w-[360px] shrink-0 flex flex-col min-h-0 border-l border-divider bg-background animate-in slide-in-from-right-4 fade-in-0 duration-150"
    >
      <EditEvent key={eventKey(activeEvent)} event={activeEvent} onRequestSave={requestSave} />
    </aside>
  )
}
