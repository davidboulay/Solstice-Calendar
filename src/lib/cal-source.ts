import { rpc } from "@/rpc"
import type {
  CalendarEvent as RpcCalendarEvent,
  CreateEventInput,
  EngineSyncBlocked,
  SplitRecurringSeriesInput,
  UpdateEventInput,
} from "@/rpc/bindings"

import { DEMO_MODE, demoAccountName, demoCalendarName, demoEmail } from "@/lib/demo"

/** The calendar shape the UI consumes, derived from the engine's calendar
 * list. `account` is the engine account id; `account_name` its user-chosen
 * label (defaults to the account address). */
export interface Calendar {
  slug: string
  name: string | null
  color: string | null
  provider: string | null
  account: string | null
  account_name: string | null
  email: string | null
  read_only: boolean | null
  /** The user's own calendar, not one shared with them. */
  is_owner: boolean | null
  /** The account's main calendar, as opposed to a secondary or shared one. */
  is_primary: boolean | null
  /** Outlook: a Teams link can be added here. True for work, school and
   * personal mailboxes; false for read-only and birthday calendars. */
  teams_allowed: boolean | null
}

/** Providers by calendar slug, refreshed on every loadCalendars — lets the
 * write wrappers route the UI's single "add a meeting link" intent to the
 * right provider field (Meet on Google, Teams on Outlook). */
const providerBySlug = new Map<string, string | null>()

/** Which auto-provisioned meeting a calendar can mint, if any. */
/** Whether a new Teams meeting can be offered on this calendar: an Outlook
 * calendar Microsoft lists an online-meeting provider for. */
export function canAddTeams(
  calendar: { provider: string | null; teams_allowed: boolean | null } | undefined,
): boolean {
  return calendar?.provider === "outlook" && calendar.teams_allowed === true
}

export function meetingProviderFor(provider: string | null | undefined): "meet" | "teams" | null {
  if (provider === "google") return "meet"
  if (provider === "outlook") return "teams"
  return null
}

function routeMeetingFlags<
  T extends { create_google_meet?: boolean; create_teams_meeting?: boolean },
>(input: T, targetSlug: string): T {
  const wanted = !!input.create_google_meet || !!input.create_teams_meeting
  const meeting = meetingProviderFor(providerBySlug.get(targetSlug))
  return {
    ...input,
    create_google_meet: wanted && meeting === "meet",
    create_teams_meeting: wanted && meeting === "teams",
  }
}

/** Load calendars, normalized to the `Calendar` shape the whole UI consumes.
 * Disabled ("unselected") calendars are filtered out here — they stop
 * syncing and disappear app-wide; only the account settings see them. */
export async function loadCalendars(): Promise<Calendar[]> {
  const cals = (await rpc.engine.list_calendars()).filter((c) => c.selected)
  cals.forEach((c) => providerBySlug.set(c.slug, c.provider))
  return cals.map((c) => ({
    slug: c.slug,
    name: DEMO_MODE ? demoCalendarName(c.name) : c.name,
    color: c.color,
    provider: c.provider,
    account: c.account_id,
    account_name: DEMO_MODE
      ? demoAccountName(c.account_name || c.email || c.account_id)
      : c.account_name || null,
    email: DEMO_MODE ? demoEmail(c.email) : c.email,
    read_only: c.read_only,
    is_owner: c.is_owner,
    is_primary: c.is_primary,
    teams_allowed: c.teams_allowed,
  }))
}

/** Load events for a range (raw RPC events; callers map via
 * rpcToCalendarEvent). The engine takes epoch millis. */
export async function listEventsRange(
  calendarSlugs: string[],
  start: Date,
  end: Date,
): Promise<RpcCalendarEvent[]> {
  return rpc.engine.list_events(calendarSlugs, start.getTime(), end.getTime())
}

/** Sync all accounts. Deletions blocked by the mass-delete guard are
 * returned; confirm by re-syncing with those slugs in `allowMassDelete`. */
export async function syncActiveSource(
  allowMassDelete: string[] = [],
): Promise<EngineSyncBlocked[]> {
  return rpc.engine.sync(allowMassDelete)
}

/** RSVP to an event on the account that owns the calendar. */
export async function rsvpActiveSource(
  calendarSlug: string,
  eventId: string,
  response: string,
): Promise<void> {
  await rpc.engine.rsvp(calendarSlug, eventId, response)
}

/** Pending invitations (for the badge/tray dot). */
export async function listInvitesActiveSource(slugs: string[]): Promise<RpcCalendarEvent[]> {
  return rpc.engine.list_invites(slugs)
}

/** Case-insensitive summary search across calendars. */
export async function searchEventsActiveSource(
  calendarSlugs: string[],
  query: string,
): Promise<RpcCalendarEvent[]> {
  return rpc.engine.search_events(calendarSlugs, query)
}

/** Google contacts autocomplete (invitee field). */
export async function searchContactsActiveSource(
  query: string,
): Promise<{ name: string | null; email: string }[]> {
  return rpc.engine.search_google_contacts(query)
}

/** Location autocomplete (OpenStreetMap). */
export async function searchPlacesActiveSource(query: string): Promise<string[]> {
  return rpc.engine.search_places(query)
}

/** Create an event. */
export async function createEventActiveSource(input: CreateEventInput): Promise<RpcCalendarEvent> {
  return rpc.engine.create_event(routeMeetingFlags(input, input.calendar_slug))
}

/** Update (or move) an event. */
export async function updateEventActiveSource(input: UpdateEventInput): Promise<void> {
  await rpc.engine.update_event(
    routeMeetingFlags(input, input.new_calendar_slug ?? input.calendar_slug),
  )
}

/** Delete a single event (an occurrence id deletes just that instance). */
export async function deleteEventActiveSource(
  calendarSlug: string,
  eventId: string,
): Promise<void> {
  await rpc.engine.delete_event(calendarSlug, eventId)
}

/** Fetch a single event (with its recurrence) — used to edit a whole recurring
 * series by reading the master. */
export async function getEventActiveSource(
  calendarSlug: string,
  eventId: string,
): Promise<RpcCalendarEvent | null> {
  return rpc.engine.get_event(calendarSlug, eventId)
}

/** Split a recurring series at an occurrence ("this and future events"),
 * returning the new going-forward master. */
export async function splitSeriesActiveSource(
  input: SplitRecurringSeriesInput,
): Promise<RpcCalendarEvent> {
  return rpc.engine.split_recurring_series_at(input)
}

/** Delete a whole recurring series (deleting the master removes the series). */
export async function deleteSeriesActiveSource(calendarSlug: string, uid: string): Promise<void> {
  await rpc.engine.delete_event(calendarSlug, uid)
}
