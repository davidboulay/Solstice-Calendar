import { openUrl } from "@tauri-apps/plugin-opener"

import { Button } from "@/components/ui/button"

import { joinLabel, meetingProviderLabel } from "@/lib/meeting-links"

import { VideoIcon } from "@/icons/video"

/**
 * The join button in the event details. Same look and label as the one in the
 * sidebar's Up next card ("Join with Google Meet", "Join with Zoom"…), so the
 * two read as one control.
 */
export function ConferenceLink({ url }: { url: string }) {
  const label = joinLabel({
    url,
    label: meetingProviderLabel(url) ?? "Join meeting",
    source: "conference",
  })
  return (
    <div className="flex flex-col gap-1 px-3 py-1">
      <Button className="w-full gap-1.5 text-xs font-semibold" onClick={() => openUrl(url)}>
        <VideoIcon className="size-4" />
        {label}
      </Button>
      <span className="text-[11px] text-muted-foreground truncate px-1">
        {url.replace(/^https?:\/\//, "")}
      </span>
    </div>
  )
}
