import { openUrl } from "@tauri-apps/plugin-opener"

import { MeetingLogo } from "@/components/MeetingLogo"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

import { joinLabel, meetingProviderLabel } from "@/lib/meeting-links"

import { TrashIcon } from "@/icons/trash"

/**
 * The join button in the event details. Same look and label as the one in the
 * sidebar's Up next card ("Join with Google Meet", "Join with Zoom"…), so the
 * two read as one control.
 */
export function ConferenceLink({ url, onRemove }: { url: string; onRemove?: () => void }) {
  const provider = meetingProviderLabel(url)
  const label = joinLabel({
    url,
    label: provider ?? "Join meeting",
    source: "conference",
  })
  return (
    <div className="flex flex-col gap-1 px-3 py-1">
      <div className="flex gap-1.5">
        <Button
          className="min-w-0 flex-1 gap-1.5 text-xs font-semibold"
          onClick={() => openUrl(url)}
        >
          <MeetingLogo url={url} />
          <span className="truncate">{label}</span>
        </Button>
        {/* Removing is a peer of joining in the editor: same height, right
            beside it, so it's found without hunting for a text link. */}
        {onRemove && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="secondary"
                size="icon"
                aria-label="Remove meeting link"
                className="hover:text-destructive"
                onClick={onRemove}
              >
                <TrashIcon className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Remove meeting link</TooltipContent>
          </Tooltip>
        )}
      </div>
      <span className="text-[11px] text-muted-foreground truncate px-1">
        {url.replace(/^https?:\/\//, "")}
      </span>
    </div>
  )
}
