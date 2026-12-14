import { RRule, RRuleSet } from "rrule"

import { AllDayCheckbox } from "@/components/event-parts/inputs/AllDayCheckbox"
import { AttendeesDisplay } from "@/components/event-parts/inputs/AttendeesDisplay"
import { BusySelect, VisibilitySelect } from "@/components/event-parts/inputs/AvailabilitySelect"
import { CalendarSelect } from "@/components/event-parts/inputs/CalendarSelect"
import { ConferenceInput } from "@/components/event-parts/inputs/ConferenceInput"
import { ConferenceLink } from "@/components/event-parts/inputs/ConferenceLink"
import { DateTimeSelect, type DateTimeRange } from "@/components/event-parts/inputs/DateTimeSelect"
import { LocationInput } from "@/components/event-parts/inputs/LocationInput"
import { NotesInput } from "@/components/event-parts/inputs/NotesInput"
import { ReminderSelect } from "@/components/event-parts/inputs/ReminderSelect"
import { RepeatSelect } from "@/components/event-parts/inputs/RepeatSelect"
import { RsvpFooter } from "@/components/event-parts/inputs/RsvpFooter"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"

import type { EventAttendee, EventVisibility, ResponseStatus } from "@/rpc/bindings"

import { useCalendars } from "@/contexts/CalendarStateContext"
import { useSettings } from "@/contexts/SettingsContext"

import { meetingProviderFor, type Calendar } from "@/lib/cal-source"
import { formatTimeInZone, getZoneAbbr, type EventTime } from "@/lib/event-time"
import { isRoomAttendee, type EventPermissions } from "@/lib/event-utils"
import { cn } from "@/lib/utils"

import { ClockIcon } from "@/icons/clock"
import { CloseIcon } from "@/icons/close"
import { RoomIcon } from "@/icons/room"
import { UserQuestionIcon } from "@/icons/user-question"

// Full-bleed, subtle section separator (matches the clean sectioning in the
// Fantastical reference — a hairline rather than a heavy rule).
const Divider = () => <div className="-mx-2 my-2 border-t border-divider/70" />

/** Read-only lines showing the event's time in each configured extra timezone. */
function ExtraTimezoneTimes({ start, end }: { start: EventTime; end: EventTime }) {
  const { timeFormat, extraTimezones, timezoneLabels } = useSettings()
  if (extraTimezones.length === 0) return null

  return (
    <div className="flex flex-col gap-0.5 pl-2 text-xs text-muted-foreground">
      {extraTimezones.map((tz) => (
        <div key={tz} className="flex items-center gap-2">
          <span className="shrink-0 font-medium" title={tz}>
            {timezoneLabels[tz] || getZoneAbbr(tz)}
          </span>
          <span className="numerical">
            {formatTimeInZone(start, timeFormat, tz)} – {formatTimeInZone(end, timeFormat, tz)}
          </span>
        </div>
      ))}
    </div>
  )
}

/** Marks a row that is still the user's to change, in the banner's colour. */
function Yours({ on, children }: { on: boolean; children: React.ReactNode }) {
  if (!on) return <>{children}</>
  return (
    <div className="rounded-md bg-warning/10 px-1 py-0.5 ring-1 ring-warning/20 ring-inset">
      {children}
    </div>
  )
}

export function EventInfo({
  readonly,
  calendarReadonly,
  summaryRef,
  summary,
  onChangeSummary,
  start,
  end,
  onChangeDateTime,
  allDay,
  onAllDayChange,
  showTime,
  location,
  onLocationChange,
  calendar,
  onCalendarChange,
  recurrence,
  onRecurrenceChange,
  description,
  onDescriptionChange,
  organizer,
  attendees,
  onAttendeesChange,
  conferenceUrl,
  onConferenceUrlChange,
  createGoogleMeet,
  onCreateGoogleMeetChange,
  canCreateMeet,
  reminders,
  onReminderAdd,
  onReminderRemove,
  wide,
  onFindTime,
  busy,
  onBusyChange,
  visibility,
  onVisibilityChange,
  onRsvp,
  userResponseStatus,
  isPendingInvite,
  onClose,
  rights,
}: {
  readonly?: boolean
  /** What this event actually permits, per field — see eventPermissions. */
  rights?: EventPermissions
  /** Whether the calendar selector is locked. Defaults to `readonly`, but the
   * editor enables it even for read-only (invite) events when the source
   * calendar is writable, so the event can still be moved to another calendar. */
  calendarReadonly?: boolean
  summaryRef?: React.Ref<HTMLTextAreaElement>
  summary?: string | null
  onChangeSummary: (summary: string) => void
  onClose?: () => void
  start: EventTime
  end: EventTime
  onChangeDateTime: (range: DateTimeRange) => void
  allDay: boolean
  onAllDayChange: (checked: boolean) => void
  location?: string | null
  onLocationChange: (location: string) => void
  recurrence: RRule | RRuleSet | null
  onRecurrenceChange: (recurrence: RRule | RRuleSet | null) => void
  calendar?: Calendar
  onCalendarChange: (calendarId: string) => void
  showTime?: boolean
  description?: string | null
  onDescriptionChange: (description: string) => void
  organizer?: EventAttendee | null
  attendees?: EventAttendee[]
  onAttendeesChange?: (attendees: EventAttendee[]) => void
  conferenceUrl?: string | null
  onConferenceUrlChange?: (url: string) => void
  createGoogleMeet?: boolean
  onCreateGoogleMeetChange?: (create: boolean) => void
  /** True when the selected calendar can auto-create a Meet (Google + connected). */
  canCreateMeet?: boolean
  reminders?: number[]
  onReminderAdd: (mins: number) => void
  onReminderRemove: (mins: number) => void
  /** Open the find-a-time view. Absent where there's nowhere to open it. */
  onFindTime?: () => void
  /** Lay the fields out in two columns. For the create modal, which is wide
   * enough that a single stack would just be a very long one. */
  wide?: boolean
  /** Whether the event makes you look busy. Defaults to busy, as providers do. */
  busy?: boolean
  onBusyChange?: (busy: boolean) => void
  visibility?: EventVisibility
  onVisibilityChange?: (visibility: EventVisibility) => void
  onRsvp?: (response: ResponseStatus) => void
  userResponseStatus?: ResponseStatus | null
  isPendingInvite?: boolean
}) {
  // Rooms (Google resource calendars) are shown in the location area, never as
  // invitees. A room that declined (double-booked) is struck through.
  // In the guest state, the few things you *can* still change are easy to miss
  // among locked fields, so they carry the banner's tint.
  const stillYours = !!readonly && rights?.reason === "not-organizer"
  // A room is an attendee, so taking one off is a removal — which needs more
  // than the right to invite. The × used to show regardless and did nothing.
  const canRemoveRooms = rights ? rights.canRemoveGuests : !readonly
  const rooms = (attendees ?? []).filter(isRoomAttendee)
  const guests = (attendees ?? []).filter((a) => !isRoomAttendee(a))
  const handleGuestsChange = onAttendeesChange
    ? (newGuests: EventAttendee[]) => onAttendeesChange([...newGuests, ...rooms])
    : undefined

  // Bookable rooms offered in the location search: resource calendars belonging
  // to the SAME Google account as the event's calendar (rooms are a Google
  // feature — an iCloud/other calendar can't book them), minus ones already on
  // the event. Adding one appends it as an attendee and Google books the room.
  const { calendars } = useCalendars()
  const addedRoomEmails = new Set(rooms.map((r) => r.email.toLowerCase()))
  const roomOptions =
    onAttendeesChange && calendar?.provider === "google"
      ? calendars
          .filter((c) => c.account === calendar.account)
          .map((c) => ({ email: c.slug.split("::").pop() ?? "", name: c.name ?? c.slug }))
          .filter(
            (r) =>
              r.email.toLowerCase().endsWith("@resource.calendar.google.com") &&
              !addedRoomEmails.has(r.email.toLowerCase()),
          )
      : undefined
  const handleSelectRoom = onAttendeesChange
    ? (room: { email: string; name: string }) =>
        onAttendeesChange([
          ...(attendees ?? []),
          { name: room.name, email: room.email, response_status: null },
        ])
    : undefined
  const handleRemoveRoom = onAttendeesChange
    ? (email: string) => onAttendeesChange((attendees ?? []).filter((a) => a.email !== email))
    : undefined

  return (
    // Two parts: a scrolling field area and a pinned response bar. The form
    // used to be one tall block with no scroll container anywhere in the panel,
    // so on a long event (several guests, a repeat rule, notes) everything past
    // the popover's max height was simply unreachable.
    <div className="flex flex-col grow min-h-0">
      <div className="flex flex-col gap-1 grow min-h-0 overflow-y-auto p-2">
        {/* Above the title, where it is read before anything is attempted — the
            muted one-liner further down was missed entirely. */}
        {readonly && rights && rights.reason !== "owner" && (
          <div className="mb-3 flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2">
            <UserQuestionIcon className="mt-px size-4 shrink-0 text-warning" />
            <p className="text-xs leading-snug">
              {rights.reason === "read-only-calendar" ? (
                <>
                  <span className="font-medium">This calendar is read-only.</span> Nothing on it can
                  be changed from here.
                </>
              ) : (
                <>
                  <span className="font-medium">You're a guest on this event.</span> Only its
                  organizer can change it, so those fields are locked. Your response and your own
                  reminders are still yours, and you can remove it from your calendar.
                </>
              )}
            </p>
          </div>
        )}

        <div className="mb-1 flex min-h-control-height items-center">
          <Textarea
            ref={summaryRef}
            placeholder="Add title"
            value={summary ?? ""}
            className={cn(
              wide ? "text-xl font-semibold" : "text-base font-medium",
              readonly && "hover:border-transparent! focus:bg-transparent!",
            )}
            readOnly={readonly}
            onChange={(e) => onChangeSummary(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                onClose?.()
              }
            }}
          />
        </div>

        <div className="flex flex-col gap-1">
          {/* Two groups: the meeting itself, then who sees it and how it
              behaves. Side by side when there's width for it; `contents` when
              there isn't, so the narrow panel keeps its single stack from the
              same markup rather than a second copy of it. */}
          <div className={cn(wide ? "grid grid-cols-2 items-start gap-x-5" : "contents")}>
            <div className="flex min-w-0 flex-col gap-1">
              <DateTimeSelect
                start={start}
                end={end}
                showTime={showTime}
                readOnly={readonly}
                onChange={onChangeDateTime}
              />
              <AllDayCheckbox
                checked={allDay}
                onCheckedChange={onAllDayChange}
                readOnly={readonly}
              />

              {!allDay && <ExtraTimezoneTimes start={start} end={end} />}

              <RepeatSelect value={recurrence} onChange={onRecurrenceChange} readOnly={readonly} />

              {readonly
                ? conferenceUrl && <ConferenceLink url={conferenceUrl} />
                : onConferenceUrlChange && (
                    <ConferenceInput
                      value={conferenceUrl}
                      onChange={onConferenceUrlChange}
                      onClose={onClose}
                      readOnly={readonly}
                      createGoogleMeet={createGoogleMeet}
                      onCreateGoogleMeetChange={onCreateGoogleMeetChange}
                      canCreateMeet={canCreateMeet}
                      // Google and Outlook can't store a link we supply; iCloud and
                      // local calendars have nothing else.
                      allowCustomUrl={
                        calendar?.provider !== "google" && calendar?.provider !== "outlook"
                      }
                      meetingKind={
                        meetingProviderFor(calendar?.provider) === "teams" ? "teams" : "meet"
                      }
                    />
                  )}

              {/* A booked room *is* the location, so it replaces the free-text field
            (Google sets `location` to the room name — showing both is
            redundant). Rooms show as rows; a declined room (double-booked) is
            struck through and removable when editable. With no room, the normal
            location field shows (and still offers room search). */}
              {rooms.length === 0 ? (
                <LocationInput
                  value={location}
                  onChange={onLocationChange}
                  onClose={onClose}
                  readOnly={readonly}
                  roomOptions={readonly ? undefined : roomOptions}
                  onSelectRoom={readonly ? undefined : handleSelectRoom}
                />
              ) : (
                <>
                  {rooms.map((room) => {
                    const declined = room.response_status === "declined"
                    return (
                      <div
                        key={room.email}
                        className="group flex items-center gap-2 pl-2 text-sm min-h-control-height"
                        title={declined ? "Room unavailable (double-booked)" : undefined}
                      >
                        <RoomIcon
                          className={cn(
                            "size-4 shrink-0",
                            declined ? "text-destructive" : "text-muted-foreground",
                          )}
                        />
                        <span
                          className={cn(
                            "min-w-0 grow truncate",
                            declined ? "text-muted-foreground line-through" : "text-foreground",
                          )}
                        >
                          {room.name ?? room.email}
                        </span>
                        {handleRemoveRoom && canRemoveRooms && (
                          <button
                            type="button"
                            onClick={() => handleRemoveRoom(room.email)}
                            aria-label="Remove room"
                            className="shrink-0 grid place-content-center rounded-xs p-0.5 text-muted-foreground opacity-0 transition-colors group-hover:opacity-100 hover:text-foreground"
                          >
                            <CloseIcon className="size-3.5" />
                          </button>
                        )}
                      </div>
                    )
                  })}
                  {(rights ? rights.canAddGuests : !readonly) && (
                    <LocationInput
                      searchOnly
                      value=""
                      onChange={onLocationChange}
                      onClose={onClose}
                      roomOptions={roomOptions}
                      onSelectRoom={handleSelectRoom}
                    />
                  )}
                </>
              )}
            </div>

            <div className="flex min-w-0 flex-col gap-1">
              <CalendarSelect
                calendar={calendar}
                onChange={onCalendarChange}
                readOnly={calendarReadonly ?? readonly}
              />

              {(!!guests.length || !readonly || rights?.canAddGuests) && (
                <Yours on={stillYours && !!rights?.canAddGuests}>
                  {!!guests.length && <Divider />}

                  <AttendeesDisplay
                    organizer={organizer}
                    attendees={guests}
                    // Not `readonly`: an attendee may usually still invite others —
                    // guestsCanInviteOthers defaults to true, and we refused it.
                    readOnly={rights ? !rights.canAddGuests : readonly}
                    canRemove={rights ? rights.canRemoveGuests : !readonly}
                    onAttendeesChange={handleGuestsChange}
                  />

                  {/* A way in, not the thing itself: five strips and a row of
                      chips in the middle of a form made the form hard to read.
                      Google only — nothing else has a free/busy source. */}
                  {!!guests.length && calendar?.provider === "google" && onFindTime && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="w-full justify-start gap-2 px-2 text-[13px] font-normal"
                      onClick={onFindTime}
                    >
                      <ClockIcon className="size-4 text-muted-foreground" />
                      Find a time
                    </Button>
                  )}

                  {!!guests.length && <Divider />}
                </Yours>
              )}

              {!calendar?.read_only && (
                <Yours on={stillYours}>
                  <ReminderSelect
                    reminders={reminders ?? []}
                    onSelect={onReminderAdd}
                    onRemove={onReminderRemove}
                  />
                </Yours>
              )}

              {/* Both of these describe how the event appears to other people, so
              they sit together, after the calendar that owns it. A local
              calendar has no audience: nobody queries it for your availability
              and nobody can open it, so neither question means anything there.
              In the read view a row shows only when the answer isn't the
              assumption — every event would otherwise carry "Busy" and
              "Default visibility" for no information. */}
              {calendar && calendar.provider !== "local" && (
                <Yours on={stillYours}>
                  {(!readonly || busy === false) && (
                    <BusySelect
                      busy={busy ?? true}
                      onChange={(v) => onBusyChange?.(v)}
                      readOnly={readonly || !onBusyChange}
                    />
                  )}
                  {(!readonly || (visibility && visibility !== "default")) && (
                    <VisibilitySelect
                      visibility={visibility ?? "default"}
                      onChange={(v) => onVisibilityChange?.(v)}
                      readOnly={readonly || !onVisibilityChange}
                    />
                  )}
                </Yours>
              )}
            </div>
          </div>

          <div className={cn(wide && "mt-2 rounded-lg px-1 pb-1 shadow-input-border")}>
            <NotesInput
              value={description}
              onChange={onDescriptionChange}
              readOnly={readonly}
              // Only where the provider stores HTML. iCalendar's DESCRIPTION is
              // TEXT, so markup sent there shows up as tags in Apple Calendar.
              rich={calendar?.provider === "google" || calendar?.provider === "outlook"}
            />
          </div>
        </div>
      </div>

      {onRsvp && (
        <RsvpFooter status={userResponseStatus} isPendingInvite={isPendingInvite} onRsvp={onRsvp} />
      )}
    </div>
  )
}
