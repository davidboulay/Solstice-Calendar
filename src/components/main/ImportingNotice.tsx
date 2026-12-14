import { useCalEvents } from "@/contexts/CalEventsContext"
import { useCalendars } from "@/contexts/CalendarStateContext"
import { useSync } from "@/contexts/SyncContext"

import { SyncIcon } from "@/icons/sync"

/** Says the calendar is filling in, so a slow first sync doesn't look like an
 * empty calendar. Shown while a just-connected account imports, and on a
 * launch whose store holds no events yet (first run, or a cleared store). The
 * grid stays usable underneath: the card only covers its bottom edge. */
export function ImportingNotice() {
  const { isSyncing, isImporting } = useSync()
  const { calendars } = useCalendars()
  const { calendarEvents, isInitialLoading } = useCalEvents()

  const emptyStore =
    isSyncing && !isInitialLoading && calendars.length > 0 && calendarEvents.length === 0
  if (!isImporting && !emptyStore) return null

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-4"
    >
      <div className="flex w-full max-w-sm flex-col gap-2.5 overflow-hidden rounded-xl border border-divider bg-popover px-4 pt-3.5 pb-4 text-popover-foreground shadow-lg animate-in fade-in-0 slide-in-from-bottom-2 duration-200">
        <div className="flex items-center gap-2.5">
          <SyncIcon className="size-4 shrink-0 animate-spin text-today [animation-duration:1.4s] motion-reduce:animate-none" />
          <span className="text-sm font-semibold">Importing your calendars</span>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Your events appear when the first sync finishes. Large calendars can take a minute.
        </p>
        <div className="relative h-1 overflow-hidden rounded-full bg-secondary">
          <div className="absolute inset-y-0 w-1/3 rounded-full bg-today animate-[import-progress_1.6s_ease-in-out_infinite] motion-reduce:left-0 motion-reduce:animate-none" />
        </div>
      </div>
    </div>
  )
}
