import { Temporal } from "@js-temporal/polyfill"

import { rpc } from "@/rpc"
import type { Calendar, CalendarEvent as RpcCalendarEvent } from "@/rpc/bindings"

// Flag-gated cutover: when on, calendar/event reads and sync route through the
// native engine (rpc.engine.*) instead of caldir. The backend RencalConfig
// `use_engine` flag is the source of truth; we mirror it to localStorage so the
// synchronous read helpers (used in preload, before React) can branch without
// an await. See MODERNIZATION.md.
const ENGINE_KEY = "useEngine"

export function isEngineEnabled(): boolean {
  return localStorage.getItem(ENGINE_KEY) === "true"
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
