import { useId, useState } from "react"

import { Checkbox } from "@/components/ui/checkbox"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Label } from "@/components/ui/label"

import { cn } from "@/lib/utils"

import { GoogleMeetIcon } from "@/icons/google-meet"
import { MicrosoftIcon } from "@/icons/microsoft"
import { VideoIcon } from "@/icons/video"

import { ConferenceLink } from "./ConferenceLink"

/** A provider-minted meeting link (Google Meet or Microsoft Teams). */
function isMintedMeetingUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname
    return host.includes("meet.google.com") || host.includes("teams.microsoft.com")
  } catch {
    return false
  }
}

/**
 * Loose link check for the custom URL field: the scheme is optional, but we
 * require at least a domain (a host with a dotted TLD, or localhost). So
 * "meet.example.com/abc" is fine, "hello" is not.
 */
function isLikelyUrl(raw: string): boolean {
  const v = raw.trim()
  if (!v) return true // empty = no conference, not an error
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`
  try {
    const { hostname } = new URL(withScheme)
    return hostname === "localhost" || /\.[a-z]{2,}$/i.test(hostname)
  } catch {
    return false
  }
}

/**
 * Attach a video conference to an event.
 *
 *  - "Google Meet" checkbox (Google calendars with the feature connected):
 *    auto-mints a real Meet link on save via the Calendar REST API.
 *  - A free-form "video call URL" field for any other conferencing service.
 *
 * When Google Meet is enabled it wins: the custom URL is greyed out and struck
 * through (the Meet link is what gets shared with guests). The value persists as
 * the event's conference link (X-GOOGLE-CONFERENCE) and shows via ConferenceLink.
 */
export const ConferenceInput = ({
  value,
  onChange,
  onClose,
  readOnly,
  createGoogleMeet,
  onCreateGoogleMeetChange,
  canCreateMeet,
  meetingKind = "meet",
}: {
  value?: string | null
  onChange: (url: string) => void
  onClose?: () => void
  readOnly?: boolean
  createGoogleMeet?: boolean
  onCreateGoogleMeetChange?: (create: boolean) => void
  canCreateMeet?: boolean
  /** Which meeting the target calendar can mint — labels/icon only; the
   * engine routes the actual request per provider. */
  meetingKind?: "meet" | "teams"
}) => {
  const id = useId()
  // Only surface the "not a link" prompt once the field has been left, and clear
  // it again while the user is actively editing.
  const [touched, setTouched] = useState(false)

  const meetingName = meetingKind === "teams" ? "Microsoft Teams" : "Google Meet"
  const MeetingIcon = meetingKind === "teams" ? MicrosoftIcon : GoogleMeetIcon

  if (readOnly) return null

  // An existing minted link (auto-created or pasted Meet/Teams URL) is shown
  // as the same Join button as the read view, with a Remove action. The
  // matcher only accepts complete URLs, so this never triggers while typing.
  if (value && isMintedMeetingUrl(value)) {
    return (
      <div className="flex flex-col gap-1">
        <ConferenceLink url={value} />
        <button
          type="button"
          onClick={() => {
            onChange("")
            onCreateGoogleMeetChange?.(false)
          }}
          className="self-start px-3 text-left text-xs text-muted-foreground hover:text-foreground"
        >
          Remove meeting link
        </button>
      </div>
    )
  }

  const meetOn = !!canCreateMeet && !!createGoogleMeet
  const urlInvalid = !meetOn && touched && !!value && !isLikelyUrl(value)

  return (
    <div className="flex flex-col gap-1">
      {canCreateMeet && (
        <>
          <div className="flex items-center gap-2 px-3 pl-0 h-control-height">
            <InputGroupAddon>
              <Checkbox
                id={id}
                checked={meetOn}
                className="cursor-pointer"
                onCheckedChange={(c) => onCreateGoogleMeetChange?.(c === true)}
              />
            </InputGroupAddon>

            <Label
              htmlFor={id}
              className={cn(
                "flex cursor-pointer items-center gap-1.5 text-muted-foreground",
                meetOn && "text-foreground",
              )}
            >
              <MeetingIcon className="size-4 shrink-0" />
              {meetingName}
            </Label>
          </div>

          {meetOn && (
            <span className="px-3 pl-9 text-xs text-muted-foreground">
              A {meetingName} link will be created on save and shared with guests.
            </span>
          )}
        </>
      )}

      {/* Custom video-call URL — disabled + struck through when Meet is on, since
          the Meet link is shared with guests instead of this URL. */}
      <div className={cn(meetOn && "opacity-50")}>
        <InputGroup>
          <InputGroupAddon>
            <VideoIcon />
          </InputGroupAddon>
          <InputGroupInput
            type="url"
            placeholder="Video call URL"
            value={value ?? ""}
            disabled={meetOn}
            aria-invalid={urlInvalid}
            className={cn("pl-2", meetOn && value && "line-through")}
            onChange={(e) => {
              onChange(e.target.value)
              setTouched(false)
            }}
            onBlur={() => setTouched(true)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                if (value && !isLikelyUrl(value)) {
                  setTouched(true) // show the prompt instead of submitting
                  return
                }
                onClose?.()
              }
            }}
          />
        </InputGroup>
      </div>

      {urlInvalid && (
        <span className="px-3 pl-9 text-xs text-destructive">
          Enter a valid link (e.g. meet.example.com).
        </span>
      )}

      {meetOn && value && (
        <span className="px-3 pl-9 text-xs text-muted-foreground">
          This URL won’t be used — the {meetingName} link is shared instead.
        </span>
      )}
    </div>
  )
}
