import { openUrl } from "@tauri-apps/plugin-opener"

import { Button } from "@/components/ui/button"

import { VideoIcon } from "@/icons/video"

function getLabel(url: string): string {
  try {
    const host = new URL(url).hostname
    if (host.includes("meet.google.com")) return "Join with Google Meet"
  } catch {
    // ignore
  }
  return "Join meeting"
}

export function ConferenceLink({ url }: { url: string }) {
  return (
    <div className="flex flex-col gap-1 px-3 py-1">
      <Button
        className="w-full uppercase tracking-[0.06em] text-xs font-semibold"
        onClick={() => openUrl(url)}
      >
        <VideoIcon />
        {getLabel(url)}
      </Button>
      <span className="text-[11px] text-muted-foreground truncate px-1">
        {url.replace(/^https?:\/\//, "")}
      </span>
    </div>
  )
}
