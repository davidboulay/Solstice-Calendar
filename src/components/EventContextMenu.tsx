import { openUrl } from "@tauri-apps/plugin-opener"
import type { ReactNode, RefObject } from "react"
import { toast } from "sonner"

import { DeleteConfirmDialog } from "@/components/event-parts/DeleteConfirmDialog"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"

import { useCalEvents } from "@/contexts/CalEventsContext"
import { useCalendars } from "@/contexts/CalendarStateContext"
import { useSettings } from "@/contexts/SettingsContext"
import { useSync } from "@/contexts/SyncContext"

import { useDeleteEvent } from "@/hooks/useDeleteEvent"
import { eventKey, recurrenceToRpc, type CalendarEvent } from "@/lib/cal-events"
import { createEventActiveSource } from "@/lib/cal-source"
import { setEventAnchor } from "@/lib/event-anchor"
import { formatShortDate, formatTime, isAllDay } from "@/lib/event-time"
import { toRpcEventTime } from "@/lib/event-time/rpc"
import { isEventReadonly } from "@/lib/event-utils"
import { findMeetingLink, joinLabel } from "@/lib/meeting-links"

type EventContextMenuProps = {
  event: CalendarEvent
  anchorRef: RefObject<HTMLElement | null>
  onOpenChange: (open: boolean) => void
  children: ReactNode
}

export function EventContextMenu({
  event,
  anchorRef,
  onOpenChange,
  children,
}: EventContextMenuProps) {
  const { setActiveEventKey, reloadEvents } = useCalEvents()
  const { calendars } = useCalendars()
  const { syncCalendars } = useSync()
  const { timeFormat } = useSettings()
  const { triggerDelete, deleteDialogProps } = useDeleteEvent()

  const canWrite = !isEventReadonly(event, calendars)
  const hasInvitees = event.attendees.length > 0
  // Also matches a Zoom/Teams link that only exists in the location or notes.
  const meeting = findMeetingLink(event)

  const openEditor = () => {
    setTimeout(() => {
      if (anchorRef.current) setEventAnchor(anchorRef.current)
      setActiveEventKey(eventKey(event))
    })
  }

  const duplicate = async () => {
    try {
      await createEventActiveSource({
        calendar_slug: event.calendar_slug,
        summary: event.summary ? `${event.summary} (copy)` : "",
        description: event.description,
        location: event.location,
        start: toRpcEventTime(event.start),
        end: toRpcEventTime(event.end),
        recurrence: event.recurrence ? recurrenceToRpc(event.recurrence) : null,
        reminders: event.reminders,
        attendees: event.attendees,
        conference_url: event.conference_url,
      })
      await reloadEvents()
      void syncCalendars([event.calendar_slug])
    } catch (e) {
      toast.error("Couldn't duplicate event", { description: String(e) })
    }
  }

  const copyDetails = async () => {
    const when = isAllDay(event.start)
      ? formatShortDate(event.start)
      : `${formatShortDate(event.start)} ${formatTime(event.start, timeFormat)}`
    const lines = [event.summary || "(untitled)", when, event.location ?? ""].filter(Boolean)
    try {
      await navigator.clipboard.writeText(lines.join("\n"))
      toast.success("Event details copied")
    } catch {
      toast.error("Couldn't copy to clipboard")
    }
  }

  const emailInvitees = () => {
    const to = event.attendees.map((a) => a.email).join(",")
    const subject = encodeURIComponent(event.summary || "")
    void openUrl(`mailto:${to}?subject=${subject}`)
  }

  return (
    <>
      <ContextMenu onOpenChange={onOpenChange} modal={false}>
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onClick={openEditor}>Edit event</ContextMenuItem>

          {meeting && (
            <ContextMenuItem onClick={() => void openUrl(meeting.url)}>
              {joinLabel(meeting)}
            </ContextMenuItem>
          )}

          <ContextMenuSeparator />

          {canWrite && (
            <ContextMenuItem onClick={() => void duplicate()}>Duplicate</ContextMenuItem>
          )}
          <ContextMenuItem onClick={() => void copyDetails()}>Copy details</ContextMenuItem>
          {hasInvitees && (
            <ContextMenuItem onClick={emailInvitees}>Email all invitees</ContextMenuItem>
          )}

          {canWrite && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem variant="destructive" onClick={() => triggerDelete(event)}>
                Delete event
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>

      <DeleteConfirmDialog {...deleteDialogProps} />
    </>
  )
}
