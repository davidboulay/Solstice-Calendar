/**
 * Finding the "join this meeting" link for an event.
 *
 * Only Google Meet and Teams meetings created *through* Solstice land in the
 * event's own conference field. Everything else — a Zoom invite forwarded by a
 * colleague, a Teams link from an external organizer, a webinar registration —
 * arrives as a bare URL sitting in the location or the notes, because that's
 * where the sending client put it and neither Google nor Graph promotes it to
 * structured conference data. Those events had no join button at all: just an
 * unclickable line of URL.
 *
 * So the link is looked for in the conference field first, then the location,
 * then the notes, and only hosts we recognise as conferencing get promoted to a
 * button. That last part matters: an event whose notes link to a doctor's
 * booking page or a Google Doc must not sprout a "Join" button.
 */

/** Matches http(s) URLs in free text, stopping before trailing punctuation. */
const URL_RE = /https?:\/\/[^\s<>"'()[\]{}]+[^\s<>"'()[\]{},.;:!?]/gi

export type MeetingLink = {
  url: string
  /** Provider name for the button — "Join with Zoom". */
  label: string
  /** Where it was found, so the caller can avoid showing the URL twice. */
  source: "conference" | "location" | "description"
}

type Provider = {
  label: string
  /** Hostname test. Matches the host itself or any subdomain of it. */
  hosts: string[]
  /** Hosts that look right but aren't joinable (phone bridges, admin pages). */
  exclude?: string[]
}

const PROVIDERS: Provider[] = [
  { label: "Google Meet", hosts: ["meet.google.com", "hangouts.google.com"] },
  {
    label: "Microsoft Teams",
    hosts: ["teams.microsoft.com", "teams.live.com", "teams.microsoft.us"],
    // The dial-in host is a phone-number page, not a join link.
    exclude: ["dialin.teams.microsoft.com"],
  },
  { label: "Zoom", hosts: ["zoom.us", "zoom.com", "zoomgov.com"] },
  { label: "Webex", hosts: ["webex.com", "webex.com.cn"] },
  { label: "Whereby", hosts: ["whereby.com"] },
  { label: "Jitsi", hosts: ["jit.si", "meet.jit.si"] },
  { label: "GoTo Meeting", hosts: ["goto.com", "gotomeeting.com", "gotomeet.me"] },
  { label: "BlueJeans", hosts: ["bluejeans.com"] },
  { label: "Amazon Chime", hosts: ["chime.aws"] },
  { label: "Skype", hosts: ["join.skype.com", "meet.lync.com"] },
  { label: "RingCentral", hosts: ["ringcentral.com"] },
  { label: "BigMarker", hosts: ["bigmarker.com"] },
  { label: "Around", hosts: ["around.co"] },
  { label: "Livestorm", hosts: ["livestorm.co"] },
  { label: "Demio", hosts: ["demio.com"] },
]

/**
 * A user-typed link in absolute form, or null if it isn't a web link at all.
 *
 * The conference field accepts a bare host ("meet.jit.si/abc"), so the stored
 * value often has no scheme — and then every consumer broke: `new URL()` threw,
 * so no join button appeared, nothing opened, and the URI written to a CalDAV
 * CONFERENCE property wasn't a URI. Adding the scheme is done here rather than
 * only at save time, so links already stored without one still work.
 *
 * Returns the candidate as typed (plus the scheme), not `URL.toString()`, which
 * would quietly rewrite "https://x.com" into "https://x.com/".
 */
export function normalizeConferenceUrl(raw: string | null | undefined): string | null {
  const v = raw?.trim()
  if (!v) return null
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(v)
  const candidate = hasScheme ? v : `https://${v}`
  try {
    const { protocol, hostname } = new URL(candidate)
    if (protocol !== "http:" && protocol !== "https:") return null
    // Only when the scheme had to be guessed: a bare word is a typo, not a host
    // ("meeting" must not become https://meeting). An explicit scheme is the
    // user being deliberate, so http://intranet/page is taken as written.
    if (!hasScheme && !hostname.includes(".") && hostname !== "localhost") return null
    return candidate
  } catch {
    return null
  }
}

function hostOf(url: string): string | null {
  const normalized = normalizeConferenceUrl(url)
  if (!normalized) return null
  try {
    return new URL(normalized).hostname.toLowerCase()
  } catch {
    return null
  }
}

const matchesHost = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`)

/** The provider's display name, or null when the URL isn't a meeting link. */
export function meetingProviderLabel(url: string): string | null {
  const host = hostOf(url)
  if (!host) return null
  for (const p of PROVIDERS) {
    if (p.exclude?.some((d) => matchesHost(host, d))) continue
    if (p.hosts.some((d) => matchesHost(host, d))) return p.label
  }
  return null
}

/** Every http(s) URL in a piece of free text, in order of appearance. */
export function extractUrls(text: string): string[] {
  return text.match(URL_RE) ?? []
}

/** The first recognisable meeting URL in `text`, if any. */
function findInText(text: string): string | null {
  return extractUrls(text).find((u) => meetingProviderLabel(u) !== null) ?? null
}

/**
 * The event's join link. `conference_url` wins because it is the structured
 * field; a URL only *found* in text is a best guess and never written back.
 *
 * A conference URL from an unrecognised host still counts — the provider put it
 * there deliberately, so it is joinable even if we can't name it.
 */
export function findMeetingLink(event: {
  conference_url?: string | null
  location?: string | null
  description?: string | null
}): MeetingLink | null {
  // Normalized, so the button opens something and the preview reads sensibly
  // even when the stored value was typed without a scheme.
  const conf = normalizeConferenceUrl(event.conference_url)
  if (conf) {
    return { url: conf, label: meetingProviderLabel(conf) ?? "Join meeting", source: "conference" }
  }
  for (const source of ["location", "description"] as const) {
    const text = event[source]?.trim()
    if (!text) continue
    const url = findInText(text)
    if (url) return { url, label: meetingProviderLabel(url)!, source }
  }
  return null
}

/** "Join with Zoom" — or plain "Join meeting" for an unnamed provider. */
export function joinLabel(link: MeetingLink): string {
  return link.label === "Join meeting" ? link.label : `Join with ${link.label}`
}

/**
 * A location that is nothing but the meeting URL we already turned into a
 * button — Google writes this for Zoom invites, and repeating the raw URL under
 * the button is noise.
 */
export function locationIsJustTheLink(location: string, link: MeetingLink | null): boolean {
  if (!link) return false
  const bare = location.trim()
  return bare === link.url || bare === link.url.replace(/\/$/, "")
}

/** Strip the scheme (and any trailing slash) for a compact URL preview. */
export function prettyUrl(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "")
}
