import { createContext, useContext, useState, type ReactNode } from "react"
import { toast } from "sonner"

import { RecurrenceConfirmDialog } from "@/components/event-parts/RecurrenceConfirmDialog"
import { SaveConfirmDialog } from "@/components/event-parts/SaveConfirmDialog"

import { useCalEvents } from "@/contexts/CalEventsContext"
import { useCalendars } from "@/contexts/CalendarStateContext"
import { useSync } from "@/contexts/SyncContext"

import { recurrenceToRpc, rpcToCalendarEvent, type CalendarEvent } from "@/lib/cal-events"
import { getEventActiveSource, splitSeriesActiveSource } from "@/lib/cal-source"
import { addMinutes, instantForOrdering, wallclockTime, withWallclockTime } from "@/lib/event-time"
import { toRpcEventTime } from "@/lib/event-time/rpc"
import { eventPermissions } from "@/lib/event-utils"
import { updateAndSyncEvent } from "@/lib/save-event"

/**
 * Did this edit remove the repeat rule from a repeating event?
 *
 * Reads the effective rule (an occurrence's is on its master), so it catches
 * both "Does not repeat" on an occurrence and on a master.
 */
function seriesRuleWasCleared(current: CalendarEvent, original: CalendarEvent): boolean {
  const before = original.recurrence ?? original.master_recurrence
  const after = current.recurrence ?? current.master_recurrence
  return !!before && !after
}

type PendingEdit = { current: CalendarEvent; original: CalendarEvent }
type ConfirmEdit = {
  current: CalendarEvent
  original: CalendarEvent
  opts?: { createGoogleMeet?: boolean }
  calendarMoved: boolean
}

interface RecurrenceEditContextValue {
  // Non-recurring events save directly.
  // Recurring events show a dialog ("Only this event", "All future events"...)
  // `skipConfirm` marks a deliberate save (the editor's Save button) that
  // shouldn't re-ask via the accidental-edit dialog.
  requestSave: (
    current: CalendarEvent,
    original: CalendarEvent,
    opts?: { createGoogleMeet?: boolean; skipConfirm?: boolean },
  ) => void
}

const RecurrenceEditContext = createContext<RecurrenceEditContextValue | null>(null)

export function useRecurrenceEdit(): RecurrenceEditContextValue {
  const ctx = useContext(RecurrenceEditContext)
  if (!ctx) throw new Error("useRecurrenceEdit must be used within RecurrenceEditProvider")
  return ctx
}

export function RecurrenceEditProvider({ children }: { children: ReactNode }) {
  const { setCalendarEvents, reloadEvents } = useCalEvents()
  const { calendars } = useCalendars()
  const { syncCalendars } = useSync()
  const [pendingEdit, setPendingEdit] = useState<PendingEdit | null>(null)
  const [confirmEdit, setConfirmEdit] = useState<ConfirmEdit | null>(null)

  const requestSave = (
    current: CalendarEvent,
    original: CalendarEvent,
    opts?: { createGoogleMeet?: boolean; skipConfirm?: boolean },
  ) => {
    const calendarMoved = current.calendar_slug !== original.calendar_slug

    // Backstop, because the consequence is other people's inboxes. A move is a
    // create-in-target plus a delete-from-source, and the create carries the
    // guest list with sendUpdates=all — so moving an event you don't organize
    // would invite everyone again from a copy you then own. The editor locks the
    // picker; this refuses even if some other path sets the slug.
    if (calendarMoved && !eventPermissions(original, calendars).canMoveCalendar) {
      toast.error("Only the organizer can move this event to another calendar")
      return
    }

    // "Does not repeat" on a series: there is no per-occurrence version of that
    // (a repeat rule belongs to the series), so skip the scope dialog and
    // flatten the master — the same choice Google's UI makes.
    if (seriesRuleWasCleared(current, original)) {
      void flattenSeries(current, original)
      return
    }

    if (current.recurring_event_id !== null) {
      // A repeating event can't keep a single occurrence in a different
      // calendar, so changing the calendar moves the whole series — there's no
      // per-instance choice to offer.
      if (calendarMoved) {
        void moveSeriesToCalendar(current, original)
        return
      }
      setPendingEdit({ current, original })
      return
    }
    // Deliberate saves (the editor's Save button) commit straight away.
    if (opts?.skipConfirm) {
      void commitSimpleEdit({ current, original, opts, calendarMoved })
      return
    }
    // Non-recurring: confirm before committing so an accidental edit (or a
    // single event being turned into a repeating series) is never saved
    // silently on close.
    setConfirmEdit({ current, original, opts, calendarMoved })
  }

  const commitSimpleEdit = async ({ current, original, opts, calendarMoved }: ConfirmEdit) => {
    try {
      await updateAndSyncEvent(current, original, setCalendarEvents, syncCalendars, opts)
      // A move creates a new event in the target and deletes it from the
      // source; the optimistic update + watcher can race those writes, so force
      // a clean reload to land the event in its new calendar (mirrors the
      // recurring "all events" path below). Adding recurrence turns the event
      // into a master whose occurrences the backend re-syncs, so reload there
      // too.
      if (calendarMoved || current.recurrence) {
        await reloadEvents()
      }
    } catch (err) {
      reportError(err)
    }
  }

  // Turn a series back into a single event: patch the master with the repeat
  // rule cleared, then reload (its expanded occurrences are gone).
  //
  // Nothing here used to work. The picker writes to `recurrence`, which is
  // already null on an occurrence, so the edit registered as no change at all;
  // and even reaching the engine, the patch body omitted `recurrence`, which
  // events.patch reads as "leave it alone".
  const flattenSeries = async (current: CalendarEvent, original: CalendarEvent) => {
    try {
      // Editing an occurrence: the rule lives on the master. Editing something
      // that carries its own rule: it *is* the master.
      const masterId = current.recurring_event_id
      const master = masterId
        ? await getEventActiveSource(original.calendar_slug, masterId).then((rpc) =>
            rpc ? rpcToCalendarEvent(rpc) : null,
          )
        : original
      if (!master) return

      // The master's own anchor date survives — flattening keeps the first
      // event of the series, not the occurrence you happened to open.
      const flattened: CalendarEvent = {
        ...master,
        summary: current.summary,
        description: current.description,
        location: current.location,
        reminders: current.reminders,
        attendees: current.attendees,
        recurrence: null,
        master_recurrence: null,
      }
      await updateAndSyncEvent(flattened, master, setCalendarEvents, syncCalendars, {
        clearRecurrence: true,
      })
      await reloadEvents()
    } catch (err) {
      reportError(err)
    }
  }

  // Move an entire recurring series to another calendar by relocating its
  // master (carrying over any content edits, but keeping the series' schedule).
  // `current` already carries the new calendar_slug; the master is fetched from
  // the original calendar where the series still lives.
  const moveSeriesToCalendar = async (current: CalendarEvent, original: CalendarEvent) => {
    if (!current.recurring_event_id) return
    try {
      const masterRpc = await getEventActiveSource(
        original.calendar_slug,
        current.recurring_event_id,
      )
      if (!masterRpc) return
      const master = rpcToCalendarEvent(masterRpc)
      const updatedMaster: CalendarEvent = {
        ...master,
        calendar_slug: current.calendar_slug,
        summary: current.summary,
        description: current.description,
        location: current.location,
        reminders: current.reminders,
      }
      await updateAndSyncEvent(updatedMaster, master, setCalendarEvents, syncCalendars)
      await reloadEvents()
    } catch (err) {
      reportError(err)
    }
  }

  const closeDialog = () => setPendingEdit(null)

  const reportError = (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    toast.error("Failed to save event", { description: message })
    console.error("recurring update failed:", err)
  }

  const handleApplyToThis = async () => {
    if (!pendingEdit) return
    const { current, original } = pendingEdit
    closeDialog()
    // The backend's update_event detects synthetic instance ids and creates
    // an override file inheriting the master's metadata.
    await updateAndSyncEvent(current, original, setCalendarEvents, syncCalendars)
  }

  const handleApplyToFuture = async () => {
    if (!pendingEdit) return
    const { current } = pendingEdit
    if (!current.recurring_event_id) {
      closeDialog()
      return
    }
    closeDialog()

    try {
      // The ongoing recurrence rule for the new series comes from the master.
      // Engine occurrences don't carry it inline, so fetch the master (its
      // own master_recurrence falls back to the occurrence's when present).
      const masterRpc = await getEventActiveSource(
        current.calendar_slug,
        current.recurring_event_id,
      )
      const masterRecurrence =
        (masterRpc && rpcToCalendarEvent(masterRpc).master_recurrence) ?? current.master_recurrence
      if (!masterRecurrence) return

      const newMasterRpc = await splitSeriesActiveSource({
        calendar_slug: current.calendar_slug,
        master_uid: current.recurring_event_id,
        split_start: toRpcEventTime(current.start),
        split_end: toRpcEventTime(current.end),
        new_recurrence: recurrenceToRpc(masterRecurrence),
      })

      const newMaster = rpcToCalendarEvent(newMasterRpc)
      const updatedMaster: CalendarEvent = {
        ...newMaster,
        summary: current.summary,
        description: current.description,
        location: current.location,
        reminders: current.reminders,
        attendees: current.attendees,
      }

      await updateAndSyncEvent(updatedMaster, newMaster, setCalendarEvents, syncCalendars)
    } catch (err) {
      reportError(err)
    }
  }

  const handleApplyToAll = async () => {
    if (!pendingEdit) return
    const { current, original } = pendingEdit
    if (!current.recurring_event_id) {
      closeDialog()
      return
    }
    closeDialog()

    try {
      const masterRpc = await getEventActiveSource(
        original.calendar_slug,
        current.recurring_event_id,
      )
      if (!masterRpc) return
      const master = rpcToCalendarEvent(masterRpc)

      // Apply only the wall-clock time-of-day delta — the master's anchor
      // date stays put. Date moves on the instance are silently ignored
      // for the "all events" scope, matching Google Calendar's behavior.
      const { hour, minute } = wallclockTime(current.start)
      const newMasterStart = withWallclockTime(master.start, hour, minute)
      const durationMins = Math.round(
        (instantForOrdering(current.end).epochMilliseconds -
          instantForOrdering(current.start).epochMilliseconds) /
          60000,
      )
      const newMasterEnd = addMinutes(newMasterStart, durationMins)

      const updatedMaster: CalendarEvent = {
        ...master,
        summary: current.summary,
        description: current.description,
        location: current.location,
        start: newMasterStart,
        end: newMasterEnd,
        reminders: current.reminders,
        attendees: current.attendees,
        calendar_slug: current.calendar_slug,
      }

      await updateAndSyncEvent(updatedMaster, master, setCalendarEvents, syncCalendars)

      // When moving recurring events between calendar, cache gets stale -> reload!
      if (updatedMaster.calendar_slug !== master.calendar_slug) {
        await reloadEvents()
      }
    } catch (err) {
      reportError(err)
    }
  }

  return (
    <RecurrenceEditContext.Provider value={{ requestSave }}>
      {children}
      <RecurrenceConfirmDialog
        isOpen={pendingEdit !== null}
        onClose={closeDialog}
        onApplyToThis={handleApplyToThis}
        onApplyToFuture={handleApplyToFuture}
        onApplyToAll={handleApplyToAll}
      />
      <SaveConfirmDialog
        isOpen={confirmEdit !== null}
        onDiscard={() => setConfirmEdit(null)}
        onSave={() => {
          const edit = confirmEdit
          setConfirmEdit(null)
          if (edit) void commitSimpleEdit(edit)
        }}
      />
    </RecurrenceEditContext.Provider>
  )
}
