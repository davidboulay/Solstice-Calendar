import { type ReactNode, useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

import { useSync } from "@/contexts/SyncContext"

import { useIsOnline } from "@/hooks/useIsOnline"
import { cn } from "@/lib/utils"

import { CloudOffIcon } from "@/icons/cloud-off"
import { CloudWarningIcon } from "@/icons/cloud-warning"
import { SyncIcon as RefreshIcon } from "@/icons/sync"

/** A countdown: "4:07", or "1 h 05" past an hour. */
function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const sec = total % 60
  if (h > 0) return `${h} h ${String(m).padStart(2, "0")}`
  return `${m}:${String(sec).padStart(2, "0")}`
}

/** The current time, re-read every second while `live`. */
function useNow(live: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [live])
  return now
}

/** `withLabel` is the sidebar footer: the countdown to the next automatic
 * refresh as text, then a small refresh icon button. Without it, the toolbar's
 * icon button, with the countdown in its bubble. */
export const SyncStatus = ({ withLabel = false }: { withLabel?: boolean } = {}) => {
  const { isSyncing, syncError, syncNow, nextSyncAt } = useSync()
  const [isForcingSync, setIsForcingSync] = useState(false)
  // Controlled so the status bubble also pops open on click (not just hover).
  const [open, setOpen] = useState(false)

  const isOnline = useIsOnline()

  const active = isSyncing || isForcingSync
  // Tick every second only where the countdown is on screen (label or bubble).
  const now = useNow(withLabel || open)
  const nextLine =
    nextSyncAt === null ? "Auto-refresh off" : `Next in ${countdown(nextSyncAt - now)}`

  let status = active ? "Refreshing…" : nextLine
  let tooltipContent: ReactNode = active ? <>Refreshing…</> : <>{nextLine} · Click to refresh now</>
  let iconClass = active ? "animate-spin text-foreground" : "text-muted-foreground"
  let Icon = RefreshIcon

  if (syncError && !active) {
    Icon = CloudWarningIcon
    iconClass = "text-warning"
    status = "Sync problem"
    tooltipContent = (
      <div className="flex flex-col gap-0.5">
        <span>{syncError}</span>
        <span className="text-xs text-muted-foreground">{nextLine} · Click to retry</span>
      </div>
    )
  }

  if (!isOnline) {
    Icon = CloudOffIcon
    iconClass = "text-error"
    status = "Offline"
    tooltipContent = <>No internet connection</>
  }

  const handleSyncNow = async () => {
    setOpen(true) // show what's happening
    setIsForcingSync(true)
    try {
      await syncNow()
    } finally {
      setIsForcingSync(false)
      // Leave the result visible briefly, then let hover take over.
      setTimeout(() => setOpen(false), 1500)
    }
  }

  if (withLabel) {
    return (
      <div className="flex items-center gap-2">
        {/* Tabular figures keep the countdown still as it ticks. */}
        <span
          className={cn(
            "text-[11px] tabular-nums whitespace-nowrap",
            syncError && !active ? "text-warning" : "text-muted-foreground",
          )}
          title={syncError && !active ? syncError : undefined}
        >
          {status}
        </span>
        <Button
          variant="secondary"
          size="icon-sm"
          aria-label={syncError && !active ? "Retry" : "Refresh now"}
          title={syncError && !active ? "Retry" : "Refresh now"}
          disabled={active || !isOnline}
          onClick={() => void handleSyncNow()}
        >
          <Icon className={cn("size-3.5", iconClass)} />
        </Button>
      </div>
    )
  }

  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild tabIndex={-1}>
        <Button
          variant="ghost"
          size="icon"
          tabIndex={-1}
          aria-label={`${status}. Refresh now`}
          className="relative focus-visible:ring-0 cursor-pointer"
          disabled={active}
          onClick={() => void handleSyncNow()}
        >
          <div style={{ animation: "scale-in 0.15s ease-out" }}>
            <Icon className={cn("size-[18px] pointer-events-none", iconClass)} />
          </div>
        </Button>
      </TooltipTrigger>
      <TooltipContent className="max-w-72 wrap-break-word">{tooltipContent}</TooltipContent>
    </Tooltip>
  )
}
