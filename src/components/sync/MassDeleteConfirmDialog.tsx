import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import { useSync } from "@/contexts/SyncContext"

/** Sync found that the provider no longer returns a large share of a
 * calendar's events. To protect against a transient/partial server response
 * silently wiping data, those deletions are held until confirmed here. */
export function MassDeleteConfirmDialog() {
  const { pendingMassDelete, confirmMassDelete, cancelMassDelete } = useSync()

  const open = pendingMassDelete !== null
  const items = pendingMassDelete ?? []
  const totalDeletes = items.reduce((acc, p) => acc + p.delete_count, 0)

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && cancelMassDelete()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Confirm large deletion</DialogTitle>
          <DialogDescription>
            The server no longer lists {totalDeletes} event{totalDeletes === 1 ? "" : "s"} on{" "}
            {items.length} calendar{items.length === 1 ? "" : "s"}. Remove them here too?
          </DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-1 text-sm">
          {items.map((p) => (
            <li
              key={p.calendar_slug}
              className="flex justify-between gap-4 border border-divider p-2 rounded"
            >
              <span className="truncate">{p.calendar_name || p.calendar_slug}</span>
              <span className="text-muted-foreground tabular-nums">{p.delete_count}</span>
            </li>
          ))}
        </ul>
        <DialogFooter className="flex gap-2">
          <Button variant="secondary" onClick={cancelMassDelete} autoFocus>
            Not now
          </Button>
          <Button variant="destructive" onClick={() => void confirmMassDelete()}>
            Delete {totalDeletes} event{totalDeletes === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
