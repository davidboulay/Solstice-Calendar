import { describe, expect, it } from "vitest"

import type { Calendar } from "@/lib/cal-source"

import type { CalendarEvent } from "./cal-events"
import { eventPermissions } from "./event-utils"

const ME = "david@lojel.com"

const calendar = (over: Partial<Calendar> = {}): Calendar =>
  ({
    slug: "google:me::primary",
    name: "LOJEL David",
    color: null,
    provider: "google",
    account: "google:me",
    email: ME,
    read_only: false,
    ...over,
  }) as Calendar

const event = (over: Partial<CalendarEvent> = {}): CalendarEvent =>
  ({
    id: "e1",
    calendar_slug: "google:me::primary",
    summary: "Sync",
    organizer: { name: null, email: "someone.else@example.com", response_status: null },
    attendees: [
      { name: null, email: ME, response_status: "needs-action" },
      { name: null, email: "someone.else@example.com", response_status: "accepted" },
    ],
    guests_can_modify: false,
    guests_can_invite_others: true,
    ...over,
  }) as CalendarEvent

describe("eventPermissions", () => {
  it("gives the organizer everything", () => {
    const p = eventPermissions(
      event({ organizer: { name: null, email: ME, response_status: null } }),
      [calendar()],
    )
    expect(p).toMatchObject({
      canEditContent: true,
      canEditGuests: true,
      canMoveCalendar: true,
      canEditReminders: true,
      reason: "owner",
    })
  })

  it("locks the details of someone else's event, but not what's yours", () => {
    const p = eventPermissions(event(), [calendar()])
    expect(p.canEditContent).toBe(false)
    expect(p.reason).toBe("not-organizer")
    // Still yours: your reminders, and which of your calendars it sits on.
    expect(p.canEditReminders).toBe(true)
    expect(p.canMoveCalendar).toBe(true)
  })

  it("lets a guest invite others, which is Google's default", () => {
    // The old all-or-nothing check refused this outright, though the API allows
    // it: guestsCanInviteOthers is true unless the organizer says otherwise.
    expect(eventPermissions(event(), [calendar()]).canEditGuests).toBe(true)
    expect(
      eventPermissions(event({ guests_can_invite_others: false }), [calendar()]).canEditGuests,
    ).toBe(false)
  })

  it("honours guestsCanModify, which used to be ignored entirely", () => {
    const p = eventPermissions(event({ guests_can_modify: true }), [calendar()])
    expect(p.canEditContent).toBe(true)
    expect(p.canEditGuests).toBe(true)
  })

  it("permits nothing on a read-only calendar, not even a reminder", () => {
    const p = eventPermissions(event(), [calendar({ read_only: true })])
    expect(p).toMatchObject({
      canEditContent: false,
      canEditGuests: false,
      canMoveCalendar: false,
      canEditReminders: false,
      reason: "read-only-calendar",
    })
  })

  it("treats an event with no organizer or no guests as yours", () => {
    // A plain personal event: nobody to be a guest of.
    expect(eventPermissions(event({ organizer: null }), [calendar()]).canEditContent).toBe(true)
    expect(eventPermissions(event({ attendees: [] }), [calendar()]).canEditContent).toBe(true)
  })

  it("falls back to editable when the calendar's own address is unknown", () => {
    // With no self address there is no way to tell organizer from guest, and
    // locking everything would make such an account useless.
    const p = eventPermissions(event(), [calendar({ email: null, account: null } as never)])
    expect(p.canEditContent).toBe(true)
  })
})
