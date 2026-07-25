import { Temporal } from "@js-temporal/polyfill"

import { rpc } from "@/rpc"
import type {
  Calendar,
  CalendarEvent as RpcCalendarEvent,
  CreateEventInput,
  SplitRecurringSeriesInput,
  UpdateEventInput,
} from "@/rpc/bindings"

// Flag-gated cutover: when on, calendar/event reads and sync route through the
// native engine (rpc.engine.*) instead of caldir. The backend RencalConfig
// `use_engine` flag is the source of truth; we mirror it to localStorage so the
// synchronous read helpers (used in preload, before React) can branch without
// an await. See MODERNIZATION.md.
const ENGINE_KEY = "useEngine"

export function isEngineEnabled(): boolean {
  // Default ON (engine is the default source); only an explicit opt-out via the
  // Settings toggle (which writes "false") falls back to caldir. reloadSettings
  // keeps this mirror in step with the backend flag.
  return localStorage.getItem(ENGINE_KEY) !== "false"
}

export function setEngineEnabledLocal(on: boolean): void {
  localStorage.setItem(ENGINE_KEY, String(on))
}

/** Load calendars from the active source, normalized to the caldir `Calendar`
 * shape the whole UI already consumes. */
export async function loadCalendars(): Promise<Calendar[]> {
  if (!isEngineEnabled()) return rpc.caldir.list_calendars()
  const cals = await rpc.engine.list_calendars()
  return cals.map((c) => ({
    slug: c.slug,
    name: c.name,
    color: c.color,
    provider: c.provider,
    account: c.account_id,
    email: c.email,
    read_only: c.read_only,
  }))
}

function dateToUtcInstant(d: Date): string {
  return Temporal.Instant.fromEpochMilliseconds(d.getTime()).toString()
}

/** Load events for a range from the active source (raw RPC events; callers map
 * via rpcToCalendarEvent). The engine takes epoch millis; caldir takes UTC
 * instant strings. */
export async function listEventsRange(
  calendarSlugs: string[],
  start: Date,
  end: Date,
): Promise<RpcCalendarEvent[]> {
  if (isEngineEnabled()) {
    return rpc.engine.list_events(calendarSlugs, start.getTime(), end.getTime())
  }
  return rpc.caldir.list_events(calendarSlugs, dateToUtcInstant(start), dateToUtcInstant(end))
}

/** Trigger a sync on the active source. */
export async function syncActiveSource(slugs: string[] = []): Promise<void> {
  if (isEngineEnabled()) {
    await rpc.engine.sync()
    return
  }
  await rpc.caldir.sync(slugs)
}

/** RSVP through the active source. `scope` ("all"/"instance") is caldir-only;
 * the engine responds to the given event id. */
export async function rsvpActiveSource(
  calendarSlug: string,
  eventId: string,
  response: string,
  scope: string,
): Promise<void> {
  if (isEngineEnabled()) {
    await rpc.engine.rsvp(calendarSlug, eventId, response)
    return
  }
  await rpc.caldir.rsvp(calendarSlug, eventId, response, scope)
}

/** Pending invitations from the active source (for the badge/tray dot). */
export async function listInvitesActiveSource(slugs: string[]): Promise<RpcCalendarEvent[]> {
  if (isEngineEnabled()) return rpc.engine.list_invites(slugs)
  return rpc.caldir.list_invites(slugs)
}

/** Case-insensitive summary search across calendars on the active source. */
export async function searchEventsActiveSource(
  calendarSlugs: string[],
  query: string,
): Promise<RpcCalendarEvent[]> {
  if (isEngineEnabled()) return rpc.engine.search_events(calendarSlugs, query)
  return rpc.caldir.search_events(calendarSlugs, query)
}

/** Google contacts autocomplete (invitee field) from the active source. */
export async function searchContactsActiveSource(
  query: string,
): Promise<{ name: string | null; email: string }[]> {
  if (isEngineEnabled()) return rpc.engine.search_google_contacts(query)
  return rpc.caldir.search_google_contacts(query)
}

/** Location autocomplete (OpenStreetMap) from the active source. */
export async function searchPlacesActiveSource(query: string): Promise<string[]> {
  if (isEngineEnabled()) return rpc.engine.search_places(query)
  return rpc.caldir.search_places(query)
}

/** Create an event on the active source. */
export async function createEventActiveSource(input: CreateEventInput): Promise<RpcCalendarEvent> {
  if (isEngineEnabled()) return rpc.engine.create_event(input)
  return rpc.caldir.create_event(input)
}

/** Update (or move) an event on the active source. */
export async function updateEventActiveSource(input: UpdateEventInput): Promise<void> {
  if (isEngineEnabled()) {
    await rpc.engine.update_event(input)
    return
  }
  await rpc.caldir.update_event(input)
}

/** Delete a single event on the active source. */
export async function deleteEventActiveSource(
  calendarSlug: string,
  eventId: string,
): Promise<void> {
  if (isEngineEnabled()) {
    await rpc.engine.delete_event(calendarSlug, eventId)
    return
  }
  await rpc.caldir.delete_event(calendarSlug, eventId)
}

/** Fetch a single event (with its recurrence) — used to edit a whole recurring
 * series by reading the master. */
export async function getEventActiveSource(
  calendarSlug: string,
  eventId: string,
): Promise<RpcCalendarEvent | null> {
  if (isEngineEnabled()) return rpc.engine.get_event(calendarSlug, eventId)
  return rpc.caldir.get_event(calendarSlug, eventId)
}

/** Split a recurring series at an occurrence ("this and future events"),
 * returning the new going-forward master. */
export async function splitSeriesActiveSource(
  input: SplitRecurringSeriesInput,
): Promise<RpcCalendarEvent> {
  if (isEngineEnabled()) return rpc.engine.split_recurring_series_at(input)
  return rpc.caldir.split_recurring_series_at(input)
}

/** Delete a whole recurring series. The engine deletes the master resource,
 * which removes the series (caldir has a dedicated call). */
export async function deleteSeriesActiveSource(calendarSlug: string, uid: string): Promise<void> {
  if (isEngineEnabled()) {
    await rpc.engine.delete_event(calendarSlug, uid)
    return
  }
  await rpc.caldir.delete_recurring_series(calendarSlug, uid)
}
