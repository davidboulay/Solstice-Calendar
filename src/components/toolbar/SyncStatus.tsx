import { type ReactNode, useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

import { useSync } from "@/contexts/SyncContext"

import { useIsOnline } from "@/hooks/useIsOnline"
import { cn } from "@/lib/utils"

import { CloudOffIcon } from "@/icons/cloud-off"
import { CloudWarningIcon } from "@/icons/cloud-warning"
import { SyncIcon as RefreshIcon } from "@/icons/sync"

/** "just now", "4 min ago", "2 h ago". */
function ago(ms: number): string {
  const min = Math.floor(ms / 60_000)
  if (min < 1) return "just now"
  if (min < 60) return `${min} min ago`
  return `${Math.floor(min / 60)} h ago`
}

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

/** `withLabel` adds the refresh status beside the icon: when the last refresh
 * finished and a countdown to the next automatic one (the sidebar footer). */
export const SyncStatus = ({ withLabel = false }: { withLabel?: boolean } = {}) => {
  const { isSyncing, syncError, syncNow, lastSyncedAt, nextSyncAt } = useSync()
  const [isForcingSync, setIsForcingSync] = useState(false)
  // Controlled so the status bubble also pops open on click (not just hover).
  const [open, setOpen] = useState(false)

  const isOnline = useIsOnline()

  const active = isSyncing || isForcingSync
  // Tick every second only where the countdown is on screen (label or bubble).
  const now = useNow(withLabel || open)
  const lastLine = lastSyncedAt === null ? null : `Updated ${ago(now - lastSyncedAt)}`
  const nextLine =
    nextSyncAt === null ? "Auto-refresh off" : `Next in ${countdown(nextSyncAt - now)}`

  let icon = (
    <RefreshIcon
      className={cn(
        "size-[18px] pointer-events-none",
        active ? "animate-spin text-foreground" : "text-muted-foreground",
      )}
    />
  )

  let tooltipContent: ReactNode = active ? (
    <>Refreshing…</>
  ) : (
    <div className="flex flex-col gap-0.5">
      <span>{lastLine ?? "Up to date"}</span>
      <span className="text-xs text-muted-foreground">{nextLine} · Click to refresh now</span>
    </div>
  )
  let label = active ? "Refreshing…" : (lastLine ?? "Up to date")
  let detail: string | null = active ? null : nextLine

  if (syncError) {
    icon = <CloudWarningIcon className="size-4 text-warning pointer-events-none" />
    label = "Sync problem"
    detail = nextLine
    tooltipContent = (
      <div className="flex flex-col gap-0.5">
        <span>{syncError}</span>
        <span className="text-xs text-muted-foreground">Click to retry</span>
      </div>
    )
  }

  if (!isOnline) {
    icon = <CloudOffIcon className="size-4 text-error pointer-events-none" />
    label = "Offline"
    detail = null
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

  const button = (
    <Button
      variant="ghost"
      size={withLabel ? "sm" : "icon"}
      tabIndex={-1}
      aria-label={`${label}. Sync now`}
      className={cn(
        "relative focus-visible:ring-0 cursor-pointer",
        withLabel && "h-9 gap-1.5 px-1.5 text-[9px] font-normal text-muted-foreground",
      )}
      disabled={active}
      onClick={() => void handleSyncNow()}
    >
      <div style={{ animation: "scale-in 0.15s ease-out" }}>{icon}</div>
      {withLabel && (
        // Two short lines: when it last refreshed, and the countdown to the
        // next automatic refresh. Tabular figures keep the countdown still.
        <span className="flex flex-col items-start leading-[11px] tabular-nums whitespace-nowrap">
          <span className="text-foreground/80">{label}</span>
          {detail && <span>{detail}</span>}
        </span>
      )}
    </Button>
  )

  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild tabIndex={-1}>
        {button}
      </TooltipTrigger>
      <TooltipContent className="max-w-72 wrap-break-word">{tooltipContent}</TooltipContent>
    </Tooltip>
  )
}
