import { format } from "date-fns"
import { useEffect, useState } from "react"
import { toast } from "sonner"

import { MeetingLogo } from "@/components/MeetingLogo"
import { RsvpFooter } from "@/components/event-parts/inputs/RsvpFooter"
import { Button } from "@/components/ui/button"

import { rpc } from "@/rpc"
import type { EventAttendee, MeetArtifacts, ResponseStatus } from "@/rpc/bindings"

import { useSettings } from "@/contexts/SettingsContext"

import type { CalendarEvent } from "@/lib/cal-events"
import type { Calendar } from "@/lib/cal-source"
import { getCalendarColor, solsticeCalendarColor } from "@/lib/calendar-styles"
import {
  formatTime,
  formatTimeInZone,
  getZoneAbbr,
  isAllDay,
  toInteropDate,
} from "@/lib/event-time"
import { eventGuests, eventRooms } from "@/lib/event-utils"
import { locationIsMappable, mapsUrl } from "@/lib/maps"
import { findMeetingLink, joinLabel, locationIsJustTheLink, prettyUrl } from "@/lib/meeting-links"
import { recurrenceToRRuleSet } from "@/lib/rrule-utils"
import { cn } from "@/lib/utils"

import { BellIcon } from "@/icons/bell"
import { CalendarIcon } from "@/icons/calendar"
import { ClockIcon } from "@/icons/clock"
import { CloseIcon } from "@/icons/close"
import { CopyIcon } from "@/icons/copy"
import { EyeIcon } from "@/icons/eye"
import { NotesIcon } from "@/icons/notes"
import { PencilIcon } from "@/icons/pencil"
import { RoomIcon } from "@/icons/room"
import { TrashIcon } from "@/icons/trash"
import { UserIcon } from "@/icons/user"

import { EventDescription } from "./EventDescription"

/**
 * The composed read view of an event (design handoff §5): an action row, an
 * identity block led by the calendar color, then icon-rail rows — every row's
 * icon sits at the same x, which is what makes the panel scannable. Editing
 * happens behind the pencil.
 */
export function EventDetails({
  event,
  calendar,
  onEdit,
  onDelete,
  onClose,
  onRsvp,
  userResponseStatus,
  isPendingInvite,
}: {
  event: CalendarEvent
  calendar?: Calendar
  onEdit?: () => void
  onDelete?: () => void
  onClose: () => void
  onRsvp?: (response: ResponseStatus) => void
  userResponseStatus: ResponseStatus | null
  isPendingInvite: boolean
}) {
  const { timeFormat, extraTimezones, timezoneLabels } = useSettings()

  const allDay = isAllDay(event.start)
  const startDate = toInteropDate(event.start)
  const dateLine = allDay
    ? format(startDate, "EEEE, d MMMM")
    : `${format(startDate, "EEEE, d MMMM")} · ${formatTime(event.start, timeFormat)} – ${formatTime(
        event.end,
        timeFormat,
      )}`

  // "Weekly on Friday · HKT 15:30 · PST 00:30" — recurrence + secondary zones.
  const metaParts: string[] = []
  const recurrence = event.recurrence ?? event.master_recurrence
  if (recurrence) {
    const rule = recurrenceToRRuleSet(recurrence)?.rrules()[0]
    const text = rule?.toText()
    if (text) metaParts.push(text.charAt(0).toUpperCase() + text.slice(1))
  }
  if (!allDay) {
    for (const tz of extraTimezones) {
      metaParts.push(
        `${timezoneLabels[tz] || getZoneAbbr(tz)} ${formatTimeInZone(event.start, timeFormat, tz)}`,
      )
    }
  }

  const RSVP_ORDER: Record<string, number> = {
    accepted: 0,
    tentative: 1,
    "needs-action": 2,
    declined: 3,
  }
  const organizerEmail = event.organizer?.email.toLowerCase()
  const guests = [...eventGuests(event)].sort((a: EventAttendee, b: EventAttendee) => {
    const aOrg = a.email.toLowerCase() === organizerEmail ? -1 : 0
    const bOrg = b.email.toLowerCase() === organizerEmail ? -1 : 0
    if (aOrg !== bOrg) return aOrg - bOrg
    return (
      (RSVP_ORDER[a.response_status ?? "needs-action"] ?? 2) -
      (RSVP_ORDER[b.response_status ?? "needs-action"] ?? 2)
    )
  })
  const yes = guests.filter((a: EventAttendee) => a.response_status === "accepted").length
  const no = guests.filter((a: EventAttendee) => a.response_status === "declined").length
  const awaiting = guests.filter((a: EventAttendee) => a.response_status === "needs-action").length
  const guestSummary = [
    yes > 0 && `${yes} yes`,
    no > 0 && `${no} no`,
    awaiting > 0 && `${awaiting} awaiting`,
  ]
    .filter(Boolean)
    .join(" · ")

  const chipColor = solsticeCalendarColor(getCalendarColor(calendar))
  // Only Meet/Teams meetings we created ourselves land in `conference_url`; a
  // forwarded Zoom or an external Teams invite is a bare URL in the location or
  // the notes, so look there too (display only — never written back).
  const meeting = findMeetingLink(event)
  const artifacts = useMeetArtifacts(event.calendar_slug, meeting?.url)
  // A room's name is in `location` too; only a real place gets a map link.
  const mappable = locationIsMappable(
    event.location,
    eventRooms(event).map((r) => r.name),
  )

  return (
    <div className="flex flex-col grow min-h-0">
      <div className="overflow-y-auto min-h-0 px-4 pb-3">
        {/* Action row */}
        <div className="flex justify-end gap-1 pt-2 pb-1 -mr-2">
          {onEdit && (
            <ActionButton label="Edit" onClick={onEdit}>
              <PencilIcon className="size-4" />
            </ActionButton>
          )}
          {onDelete && (
            <ActionButton label="Delete" onClick={onDelete}>
              <TrashIcon className="size-4" />
            </ActionButton>
          )}
          <ActionButton label="Close" onClick={onClose}>
            <CloseIcon className="size-4" />
          </ActionButton>
        </div>

        {/* Identity block: calendar color square in the icon rail, then title */}
        <Row
          icon={
            <span
              className="size-3 rounded-[2px] mt-[7px]"
              style={{ backgroundColor: chipColor }}
            />
          }
        >
          <h2 className="text-[21px] leading-7 font-semibold tracking-[-0.015em] break-words">
            {event.summary || "(untitled)"}
          </h2>
          <div className="text-[13px] mt-0.5 numerical">{dateLine}</div>
          {metaParts.length > 0 && (
            <div className="text-xs text-muted-foreground mt-0.5 numerical">
              {metaParts.join(" · ")}
            </div>
          )}
        </Row>

        {event.location && !locationIsJustTheLink(event.location, meeting) && (
          <Row icon={<RoomIcon className="size-4 text-muted-foreground" />} className="mt-4">
            {mappable ? (
              // A place opens on a map. A booked room's name or a meeting URL
              // does not — Maps would just search for the text.
              <button
                type="button"
                title="Open in Google Maps"
                onClick={() =>
                  void import("@tauri-apps/plugin-opener").then((m) =>
                    m.openUrl(mapsUrl(event.location)!),
                  )
                }
                className="cursor-pointer text-left text-[13px] underline decoration-divider decoration-1 underline-offset-[3px] wrap-anywhere hover:decoration-foreground"
              >
                {event.location}
              </button>
            ) : (
              <div className="text-[13px] wrap-anywhere">{event.location}</div>
            )}
          </Row>
        )}

        {meeting && (
          // The camera sits in the button, as in Up next's Join button, so
          // the rail stays empty rather than showing it twice.
          <Row icon={null} className="mt-4">
            <div className="flex items-center gap-1.5">
              <Button
                className="grow gap-1.5 text-xs font-semibold"
                onClick={() =>
                  void import("@tauri-apps/plugin-opener").then((m) => m.openUrl(meeting.url))
                }
              >
                <MeetingLogo url={meeting.url} />
                {joinLabel(meeting)}
              </Button>
              <ActionButton
                label="Copy link"
                onClick={() => {
                  void navigator.clipboard.writeText(meeting.url)
                  toast.success("Link copied")
                }}
              >
                <CopyIcon className="size-4" />
              </ActionButton>
            </div>
            {/* One line, ellipsised: these URLs run to 200+ characters. */}
            <div className="text-[11px] text-muted-foreground truncate mt-1" title={meeting.url}>
              {prettyUrl(meeting.url)}
            </div>
          </Row>
        )}

        {/* What the meeting will do by itself. Read from the Meet space — the
            calendar event says nothing about any of it — and only for meetings
            on a Google calendar that this account can see. Recording leads:
            it's the one people most want to know about before they speak. */}
        {artifacts && (
          <Row icon={<NotesIcon className="size-4 text-muted-foreground" />} className="mt-2.5">
            <div className="text-[13px] text-muted-foreground">{describeArtifacts(artifacts)}</div>
          </Row>
        )}

        {guests.length > 0 && (
          <Row icon={<UserIcon className="size-4 text-muted-foreground" />} className="mt-4">
            <div className="flex items-baseline gap-2">
              <span className="text-[13px] font-semibold">
                {guests.length} guest{guests.length === 1 ? "" : "s"}
              </span>
              {guestSummary && (
                <span className="text-xs text-muted-foreground">{guestSummary}</span>
              )}
            </div>
            <div className="flex flex-col gap-1.5 mt-2">
              {guests.map((guest: EventAttendee) => (
                <GuestRow
                  key={guest.email}
                  guest={guest}
                  isOrganizer={
                    !!event.organizer &&
                    guest.email.toLowerCase() === event.organizer.email.toLowerCase()
                  }
                />
              ))}
            </div>
            {/* No "Add participant" here on purpose: the read view is for
                reading. It sent you into the edit form, where the guest field
                is read-only on any event you don't organize — so on exactly the
                events where you'd reach for it, it led nowhere. Guests are
                managed behind the pencil, next to everything else. */}
          </Row>
        )}

        {event.description && (
          // Titled and given its own icon in the rail: unlabelled muted text
          // hanging off the bottom of the guest block read as part of it.
          <Row icon={<NotesIcon className="size-4 text-muted-foreground" />} className="mt-5">
            <div className="text-[13px] font-semibold mb-1">Notes</div>
            <EventDescription description={event.description} />
          </Row>
        )}

        {event.reminders.length > 0 && (
          <Row icon={<BellIcon className="size-4 text-muted-foreground" />} className="mt-4">
            <div className="flex flex-col gap-0.5 text-[13px]">
              {event.reminders.map((m) => (
                <span key={m}>{reminderLabel(m)}</span>
              ))}
            </div>
          </Row>
        )}

        {/* How the event appears to other people. A local calendar has no
            audience — nobody queries it for your availability and nobody can
            open it — so neither line means anything there. */}
        {calendar?.provider !== "local" && (
          <Row icon={<ClockIcon className="size-4 text-muted-foreground" />} className="mt-4">
            <div className="text-[13px] text-muted-foreground">
              {event.busy ? "Shows you as busy" : "Shows you as free"}
            </div>
          </Row>
        )}

        {/* Only when it's been set to something. "Default visibility" on every
            event would be a line that says the event is ordinary. */}
        {calendar?.provider !== "local" && event.visibility !== "default" && (
          <Row icon={<EyeIcon className="size-4 text-muted-foreground" />} className="mt-1.5">
            <div className="text-[13px] text-muted-foreground">
              {VISIBILITY_SUMMARY[event.visibility]}
            </div>
          </Row>
        )}

        <Row icon={<CalendarIcon className="size-4 text-muted-foreground" />} className="mt-4">
          <div className="text-[13px] text-muted-foreground truncate">
            {[calendar?.name ?? event.calendar_slug, event.organizer?.name]
              .filter(Boolean)
              .join(" · ")}
          </div>
        </Row>
      </div>

      {/* RSVP footer, pinned — same component the edit form uses. */}
      {onRsvp && (
        <RsvpFooter status={userResponseStatus} isPendingInvite={isPendingInvite} onRsvp={onRsvp} />
      )}
    </div>
  )
}

/**
 * Gemini notes / recording / transcription for a Meet meeting.
 *
 * One extra request, made when the panel opens rather than for every event on
 * the grid. Null whenever there's nothing to say — not a Meet link, not a Google
 * calendar, or somebody else's meeting whose space we can't see — so the row
 * simply doesn't appear instead of showing a guess.
 */
function useMeetArtifacts(calendarSlug: string, meetingUrl?: string) {
  const [artifacts, setArtifacts] = useState<MeetArtifacts | null>(null)

  useEffect(() => {
    setArtifacts(null)
    if (!meetingUrl) return
    let live = true
    void rpc.engine
      .meet_artifacts(calendarSlug, meetingUrl)
      .then((found) => {
        if (live) setArtifacts(found)
      })
      // Silent: this is a detail about the meeting, not the meeting itself, and
      // a failed lookup shouldn't put an error over an event you just opened.
      .catch(() => {})
    return () => {
      live = false
    }
  }, [calendarSlug, meetingUrl])

  return artifacts
}

/** Recording first — the one worth knowing before you speak. */
function describeArtifacts(a: MeetArtifacts): string {
  const on = [
    a.recording && "Being recorded",
    a.transcription && "Transcribed",
    a.notes && "Gemini takes notes",
  ].filter(Boolean)
  return on.length ? on.join(" · ") : "No notes or recording"
}

/** Said from the reader's side: what the setting does, not what it's called. */
const VISIBILITY_SUMMARY: Record<string, string> = {
  public: "Visible to anyone who can see this calendar",
  private: "Private — only you and the guests",
  confidential: "Confidential",
  default: "",
}

/** Icon-rail row: a 16px icon column, content beside it at a shared x. */
function Row({
  icon,
  className,
  children,
}: {
  icon: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={cn("grid grid-cols-[16px_1fr] gap-x-2.5", className)}>
      {/* Fixed 16px rail, glyphs centered on its axis so every row's icon sits
          at exactly the same x (design §5). */}
      <div className="flex items-start justify-center pt-0.5">{icon}</div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

function ActionButton({
  label,
  onClick,
  children,
}: {
  label: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-7 text-muted-foreground hover:text-foreground"
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}

/** 26px initials avatar with a status notch (green check / red cross). */
function GuestRow({ guest, isOrganizer }: { guest: EventAttendee; isOrganizer: boolean }) {
  const display = guest.name?.trim() || nameFromEmail(guest.email)
  const status =
    guest.response_status === "needs-action"
      ? "awaiting"
      : guest.response_status === "declined"
        ? "declined"
        : guest.response_status === "tentative"
          ? "maybe"
          : null
  const sub = [isOrganizer && "Organizer", status].filter(Boolean).join(" · ") || guest.email

  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <span className="relative shrink-0">
        <span className="flex size-[26px] items-center justify-center rounded-md bg-secondary-hover text-[9px] font-bold uppercase">
          {initials(display)}
        </span>
        {guest.response_status === "accepted" && <StatusNotch kind="yes" />}
        {guest.response_status === "declined" && <StatusNotch kind="no" />}
      </span>
      <div className="min-w-0 leading-tight">
        <div className="text-[13px] truncate">{display}</div>
        {sub && <div className="text-[11px] text-muted-foreground truncate">{sub}</div>}
      </div>
    </div>
  )
}

function StatusNotch({ kind }: { kind: "yes" | "no" }) {
  return (
    <span
      className={cn(
        "absolute -bottom-0.5 -left-0.5 flex size-3 items-center justify-center rounded-[3px] text-[8px] leading-none text-white",
        kind === "yes" ? "bg-success" : "bg-error",
      )}
    >
      {kind === "yes" ? "✓" : "✕"}
    </span>
  )
}

/** "julia.evers@…" → "Julia Evers" — a readable name when the provider sent none. */
function nameFromEmail(email: string): string {
  const local = email.split("@")[0]
  const words = local.split(/[._-]+/).filter(Boolean)
  if (words.length === 0) return email
  return words.map((w) => (/\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(" ")
}

function initials(nameOrEmail: string): string {
  const base = nameOrEmail.includes("@") ? nameOrEmail.split("@")[0] : nameOrEmail
  const parts = base.split(/[\s._-]+/).filter(Boolean)
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase()
  return base.slice(0, 2).toUpperCase()
}

function reminderLabel(minutes: number): string {
  const abs = Math.abs(minutes)
  const unit =
    abs % 1440 === 0 && abs >= 1440
      ? { n: abs / 1440, word: "day" }
      : abs % 60 === 0 && abs >= 60
        ? { n: abs / 60, word: "hour" }
        : { n: abs, word: "minute" }
  const qty = `${unit.n} ${unit.word}${unit.n === 1 ? "" : "s"}`
  if (minutes === 0) return "At start"
  return minutes > 0 ? `${qty} before` : `${qty} after`
}
