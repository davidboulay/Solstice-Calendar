import { type ReactNode, useState } from "react"

import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

import { useSync } from "@/contexts/SyncContext"

import { useIsOnline } from "@/hooks/useIsOnline"
import { cn } from "@/lib/utils"

import { CloudOffIcon } from "@/icons/cloud-off"
import { CloudWarningIcon } from "@/icons/cloud-warning"
import { SyncIcon as RefreshIcon } from "@/icons/sync"

export const SyncStatus = () => {
  const { isSyncing, syncError, syncNow } = useSync()
  const [isForcingSync, setIsForcingSync] = useState(false)
  // Controlled so the status bubble also pops open on click (not just hover).
  const [open, setOpen] = useState(false)

  const isOnline = useIsOnline()

  const active = isSyncing || isForcingSync

  let icon = (
    <RefreshIcon
      className={cn(
        "size-[18px] pointer-events-none",
        active ? "animate-spin text-foreground" : "text-muted-foreground",
      )}
    />
  )

  let tooltipContent: ReactNode = active ? <>Refreshing…</> : <>Up to date · Click to refresh</>

  if (syncError) {
    icon = <CloudWarningIcon className="size-4 text-warning pointer-events-none" />
    tooltipContent = (
      <div className="flex flex-col gap-0.5">
        <span>{syncError}</span>
        <span className="text-xs text-muted-foreground">Click to retry</span>
      </div>
    )
  }

  if (!isOnline) {
    icon = <CloudOffIcon className="size-4 text-error pointer-events-none" />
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
      size="icon"
      tabIndex={-1}
      className="relative focus-visible:ring-0 cursor-pointer"
      disabled={active}
      onClick={() => void handleSyncNow()}
    >
      <div style={{ animation: "scale-in 0.15s ease-out" }}>{icon}</div>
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
