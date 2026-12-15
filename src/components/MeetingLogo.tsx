import { meetingProviderLabel } from "@/lib/meeting-links"

import { GoogleMeetIcon } from "@/icons/google-meet"
import { TeamsIcon } from "@/icons/teams"
import { VideoIcon } from "@/icons/video"

/** The icon on every Join button: the provider's own logo for Google Meet and
 * Microsoft Teams links, a camera for anything else. */
export function MeetingLogo({ url, className = "size-4" }: { url: string; className?: string }) {
  const provider = meetingProviderLabel(url)
  if (provider === "Google Meet") return <GoogleMeetIcon className={className} />
  if (provider === "Microsoft Teams") return <TeamsIcon className={className} />
  return <VideoIcon className={className} />
}
