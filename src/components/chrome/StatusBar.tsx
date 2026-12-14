import { SyncStatus } from "@/components/toolbar/SyncStatus"

/**
 * The quiet strip under the calendar: the sync state at the far end. The time
 * zones sit in the sidebar, under the month.
 */
export function StatusBar() {
  return (
    <footer
      onContextMenu={(e) => e.preventDefault()}
      className="h-8 shrink-0 flex items-center pl-4 pr-1.5 border-t border-divider bg-surface-toolbar text-xs overflow-hidden"
    >
      <span className="grow" />
      <SyncStatus withLabel />
    </footer>
  )
}
