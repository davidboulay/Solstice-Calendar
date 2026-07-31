import type { ResponseStatus } from "@/rpc/bindings"

import type { CalendarEvent } from "@/lib/cal-events"
import type { Calendar } from "@/lib/cal-source"

/** The user's own address(es) on a calendar, lowercased. Prefers the real
 *  remote email; falls back to the account identifier when no email is set. */
export function calendarSelfEmails(calendar: Calendar | undefined): string[] {
  if (!calendar) return []
  return [calendar.email, calendar.account]
    .filter((s): s is string => !!s)
    .map((s) => s.toLowerCase())
}

export function getUserResponseStatus(
  event: CalendarEvent,
  calendars: Calendar[],
): ResponseStatus | null {
  const calendar = calendars.find((c) => c.slug === event.calendar_slug)
  const selfEmails = calendarSelfEmails(calendar)
  if (selfEmails.length === 0) return null

  const attendee = event.attendees.find((a) => selfEmails.includes(a.email.toLowerCase()))
  if (!attendee) return null

  // Per RFC 5545 the default participation status for an attendee with no
  // explicit PARTSTAT is NEEDS-ACTION. Many providers send real, unanswered
  // invites without a PARTSTAT, so treat a missing status as needs-action —
  // unless the user is the organizer, who is implicitly attending.
  if (attendee.response_status) return attendee.response_status

  const isOrganizer = !!event.organizer && selfEmails.includes(event.organizer.email.toLowerCase())
  return isOrganizer ? null : "needs-action"
}

export function isUserOrganizer(event: CalendarEvent, calendars: Calendar[]): boolean {
  if (!event.organizer) return true
  if (event.attendees.length === 0) return true
  const calendar = calendars.find((c) => c.slug === event.calendar_slug)
  const selfEmails = calendarSelfEmails(calendar)
  if (selfEmails.length === 0) return true
  return selfEmails.includes(event.organizer.email.toLowerCase())
}

/**
 * What this event actually lets you change.
 *
 * `isEventReadonly` was all-or-nothing — organizer, or nothing — and wrong in
 * both directions. It refused edits Google permits (`guestsCanModify`, and
 * inviting others, whose default is *true*), while offering fields that would
 * be refused with a 403. An edit that silently reaches nobody is worse than a
 * field that says no, so the answer is now per capability.
 */
export type EventPermissions = {
  /** Title, time, location, notes, repeat, conference link. */
  canEditContent: boolean
  /** Invite someone (or book a room). Google's guestsCanInviteOthers, whose
   * default is true — so this is usually allowed even on someone else's event. */
  canAddGuests: boolean
  /** Take an existing guest or room off the event. Not the same right: removing
   * the organizer's attendee is a modification of their event, so it needs
   * guestsCanModify. Offering it without that produced a remove button that
   * did nothing but hide itself. */
  canRemoveGuests: boolean
  /** Move it to another of your calendars. */
  canMoveCalendar: boolean
  /** Your own reminders — always yours, they are per-user on every provider. */
  canEditReminders: boolean
  /** Why editing is limited, for the UI to say so plainly. */
  reason: "owner" | "read-only-calendar" | "not-organizer"
}

export function eventPermissions(event: CalendarEvent, calendars: Calendar[]): EventPermissions {
  const calendar = calendars.find((c) => c.slug === event.calendar_slug)

  // A subscribed/holiday calendar: nothing here is yours, not even a reminder.
  if (calendar?.read_only) {
    return {
      canEditContent: false,
      canAddGuests: false,
      canRemoveGuests: false,
      canMoveCalendar: false,
      canEditReminders: false,
      reason: "read-only-calendar",
    }
  }

  if (isUserOrganizer(event, calendars)) {
    return {
      canEditContent: true,
      canAddGuests: true,
      canRemoveGuests: true,
      canMoveCalendar: true,
      canEditReminders: true,
      reason: "owner",
    }
  }

  // An invitation. The provider's own flags decide, not our guess.
  return {
    canEditContent: event.guests_can_modify,
    canAddGuests: event.guests_can_modify || event.guests_can_invite_others,
    canRemoveGuests: event.guests_can_modify,
    // Not yours, however much it looks like it should be. Google's own move
    // "changes an event's organizer", which is not something a guest may do —
    // and our move is a create-in-target plus a delete-from-source, with the
    // guest list copied and sendUpdates=all. Moving an invitation would have
    // sent everyone a fresh invitation from a duplicate you now organize, then
    // told the organizer you removed the original.
    canMoveCalendar: false,
    canEditReminders: true,
    reason: "not-organizer",
  }
}

/** @deprecated Prefer `eventPermissions` — this collapses distinct rights into
 * one bit, which is what made the editor both too strict and too permissive. */
export function isEventReadonly(event: CalendarEvent, calendars: Calendar[]): boolean {
  return !eventPermissions(event, calendars).canEditContent
}

/** Whether the event lives on a writable calendar — i.e. it can be deleted or
 * moved off that calendar, even if its content is otherwise read-only (an
 * invitation you don't organize). */
export function isCalendarWritable(event: CalendarEvent, calendars: Calendar[]): boolean {
  const calendar = calendars.find((c) => c.slug === event.calendar_slug)
  return !!calendar && !calendar.read_only
}

export function isPendingEvent(event: CalendarEvent, calendars: Calendar[]): boolean {
  return getUserResponseStatus(event, calendars) === "needs-action"
}

export function isDeclinedEvent(event: CalendarEvent, calendars: Calendar[]): boolean {
  return getUserResponseStatus(event, calendars) === "declined"
}

/** A room/resource attendee (a Google meeting-room calendar), not a person.
 * Their responseStatus reflects room availability: "declined" = double-booked
 * / unavailable, "accepted" = booked. Shown in the location section, never as
 * an invitee. */
export function isRoomAttendee(attendee: { email: string; resource?: boolean }): boolean {
  return (
    attendee.resource === true ||
    attendee.email.toLowerCase().endsWith("@resource.calendar.google.com")
  )
}

/** The event's room/resource attendees. */
export function eventRooms(event: CalendarEvent) {
  return event.attendees.filter(isRoomAttendee)
}

/** Human attendees only (rooms filtered out). */
export function eventGuests(event: CalendarEvent) {
  return event.attendees.filter((a) => !isRoomAttendee(a))
}

/** A booked room turned the event down (double-booked). The event tile and the
 * room's name in the details are struck through, mirroring a personal decline. */
export function roomsDeclined(event: CalendarEvent): boolean {
  const rooms = eventRooms(event)
  return rooms.length > 0 && rooms.some((r) => r.response_status === "declined")
}

/** True when the meeting is effectively dead: every human invitee *other than
 * the organizer* has declined. Strikes the event through (Google-style) only in
 * that case — a single decline among several guests is not enough, since the
 * meeting is still happening for everyone else. Rooms are excluded (handled by
 * `roomsDeclined`). */
export function hasDeclinedGuest(event: CalendarEvent): boolean {
  const orgEmail = event.organizer?.email.toLowerCase()
  const guests = eventGuests(event).filter((a) => a.email.toLowerCase() !== orgEmail)
  if (guests.length === 0) return false
  return guests.every((a) => a.response_status === "declined")
}

/** The organizer has backed out — their own attendee entry is now declined
 * (they'd previously accepted, as organizers implicitly do). The meeting is at
 * risk, so the tile renders as an outline with a warning rather than a solid
 * block. Only meaningful for events someone else organizes; when you're the
 * organizer your own decline is handled by `isDeclinedEvent`. */
export function organizerDeclined(event: CalendarEvent): boolean {
  const orgEmail = event.organizer?.email.toLowerCase()
  if (!orgEmail) return false
  const org = event.attendees.find((a) => a.email.toLowerCase() === orgEmail)
  return org?.response_status === "declined"
}

/** Guest-RSVP state for the tile indicator:
 *  - "none": no guests (other than the organizer) → no indicator.
 *  - "pending": has guests but none have accepted yet → person-with-? icon.
 *  - "accepted": at least one guest has accepted → person-with-check icon. */
export type GuestAcceptance = "none" | "pending" | "accepted"

export function guestAcceptance(event: CalendarEvent): GuestAcceptance {
  const orgEmail = event.organizer?.email.toLowerCase()
  const guests = eventGuests(event).filter((a) => a.email.toLowerCase() !== orgEmail)
  if (guests.length === 0) return "none"
  return guests.some((a) => a.response_status === "accepted") ? "accepted" : "pending"
}

/** Whether the viewer organizes this event (their own address on the owning
 * calendar is the organizer). The guest-acceptance indicator only makes sense
 * for events you host — invitations you merely attend never show it. */
export function isSelfOrganized(event: CalendarEvent, calendars: Calendar[]): boolean {
  if (!event.organizer) return false
  const calendar = calendars.find((c) => c.slug === event.calendar_slug)
  return calendarSelfEmails(calendar).includes(event.organizer.email.toLowerCase())
}
