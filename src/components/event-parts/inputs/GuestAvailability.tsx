import { useEffect, useState } from "react"

import { Button } from "@/components/ui/button"

import { rpc } from "@/rpc"
import type { EventAttendee, PersonAvailability } from "@/rpc/bindings"

import { busySegments, suggestSlots } from "@/lib/availability"
import { type EventTime, toInteropDate } from "@/lib/event-time"
import { cn } from "@/lib/utils"

/** The strip's default span. It widens to swallow any busy block or event that
 * falls outside — hiding occupied time is the one thing this must never do. */
const DAY_START_HOUR = 7
const DAY_END_HOUR = 21

/**
 * Who's free, for the day this event sits on. (Not AvailabilitySelect, which is
 * this event's own busy/free setting — two different questions, similar words.)
 *
 * Availability is only ever visible *to somebody*, and only for people who share
 * it — so a guest we can't see gets a hatched strip and is left out of the
 * suggestions entirely. Reading their empty busy list as "free" would offer
 * times nobody has checked, which is worse than offering none.
 */
export function GuestAvailability({
  calendarSlug,
  organizer,
  attendees,
  start,
  end,
  onPick,
}: {
  calendarSlug: string
  organizer?: EventAttendee | null
  attendees: EventAttendee[]
  start: EventTime
  end: EventTime
  /** Move the event to a suggested slot. Omitted in the read-only view. */
  onPick?: (startMs: number, endMs: number) => void
}) {
  const startMs = toInteropDate(start).getTime()
  const endMs = toInteropDate(end).getTime()

  // Everyone on the event, the organizer included: their calendar is as much a
  // constraint as anyone's, and on your own event that's you.
  const emails = [organizer?.email, ...attendees.map((a) => a.email)]
    .filter((e): e is string => !!e?.includes("@"))
    .filter((e, i, all) => all.indexOf(e) === i)

  const { people, loading } = useAvailability(calendarSlug, emails, startMs)
  if (!emails.length) return null

  const midnight = new Date(startMs).setHours(0, 0, 0, 0)
  const hourAt = (ms: number) => Math.floor((ms - midnight) / 3_600_000)
  // Whole hours, so every gridline lands on one.
  const busiest = people.flatMap((p) => p.busy)
  const firstHour = Math.max(
    0,
    Math.min(DAY_START_HOUR, hourAt(startMs), ...busiest.map((b) => hourAt(b.start_ms))),
  )
  const lastHour = Math.min(
    24,
    Math.max(DAY_END_HOUR, hourAt(endMs) + 1, ...busiest.map((b) => hourAt(b.end_ms) + 1)),
  )
  const from = midnight + firstHour * 3_600_000
  const to = midnight + lastHour * 3_600_000
  const hours = Array.from({ length: lastHour - firstHour }, (_, i) => firstHour + i)
  // Every hour gets a label when they fit; every second one when they don't.
  const labelEvery = hours.length > 15 ? 2 : 1

  const unseen = people.filter((p) => !p.visible).length
  const slots = suggestSlots(people, {
    fromMs: from,
    toMs: to,
    durationMs: Math.max(endMs - startMs, 15 * 60_000),
  })

  return (
    <div className="flex flex-col gap-1.5 pt-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
          Availability
        </span>
        {/* The viewer's zone, named: every time on this strip is in it, and a
            colleague's blocks are only meaningful once you know whose clock. */}
        <span className="text-[10px] text-muted-foreground">{localZoneLabel()}</span>
      </div>

      {/* Said outright while it loads. An empty strip reads as "nothing on" — the
          one wrong impression this panel can give — and reading several people's
          calendars through the provider is not instant. */}
      {loading && (
        <p className="animate-pulse text-[11px] text-muted-foreground">
          Reading {people.length || emails.length} calendar
          {(people.length || emails.length) === 1 ? "" : "s"}…
        </p>
      )}

      <div className="flex flex-col gap-1">
        {people.map((person) => (
          <div key={person.email} className="grid grid-cols-[6.5rem_1fr] items-center gap-x-2">
            <span className="truncate text-[11px] text-muted-foreground" title={person.email}>
              {person.email}
            </span>
            <Strip
              person={person}
              fromMs={from}
              toMs={to}
              eventStart={startMs}
              eventEnd={endMs}
              hourCount={hours.length}
            />
          </div>
        ))}
      </div>

      <div className="grid grid-cols-[6.5rem_1fr] gap-x-2">
        <span />
        <div className="flex text-[9px] text-muted-foreground numerical">
          {hours.map((hour) => (
            <span key={hour} className="min-w-0 flex-1 border-l border-divider pl-px">
              {(hour - firstHour) % labelEvery === 0 ? String(hour).padStart(2, "0") : ""}
            </span>
          ))}
        </div>
      </div>

      {/* Said plainly, because it changes what the suggestions mean. */}
      {unseen > 0 && (
        <p className="text-[11px] text-warning">
          {unseen === 1 ? "1 guest's calendar isn't" : `${unseen} guests' calendars aren't`} visible
          to you — times below account for the {people.length - unseen} that{" "}
          {people.length - unseen === 1 ? "is" : "are"}.
        </p>
      )}

      {onPick && !loading && (
        <div className="flex flex-wrap gap-1">
          {slots.length === 0 ? (
            <span className="text-[11px] text-muted-foreground">
              No slot today fits everyone we can see.
            </span>
          ) : (
            slots.map((slot) => (
              <Button
                key={slot.startMs}
                variant="secondary"
                size="sm"
                className="h-6 gap-1 px-2 text-[11px] numerical"
                onClick={() => onPick(slot.startMs, slot.endMs)}
              >
                {clock(slot.startMs)}–{clock(slot.endMs)}
              </Button>
            ))
          )}
        </div>
      )}
    </div>
  )
}

function Strip({
  person,
  fromMs,
  toMs,
  eventStart,
  eventEnd,
  hourCount,
}: {
  person: PersonAvailability
  fromMs: number
  toMs: number
  eventStart: number
  eventEnd: number
  hourCount: number
}) {
  const span = toMs - fromMs
  const eventLeft = ((Math.max(eventStart, fromMs) - fromMs) / span) * 100
  const eventWidth = ((Math.min(eventEnd, toMs) - Math.max(eventStart, fromMs)) / span) * 100

  return (
    <div
      className={cn(
        "relative h-[14px] overflow-hidden rounded-[3px] border",
        // Hatched, not empty: "we can't see this calendar" must never look like
        // "this person has nothing on".
        person.visible
          ? "border-divider bg-surface-track"
          : "border-warning/40 bg-[repeating-linear-gradient(45deg,var(--color-warning)_0_4px,transparent_4px_9px)] opacity-40",
      )}
      title={person.visible ? undefined : "This calendar isn't shared with you"}
      style={{
        // An hour line every hour, drawn as a gradient so the count can vary.
        backgroundImage: `repeating-linear-gradient(to right, var(--color-divider) 0 1px, transparent 1px ${100 / hourCount}%)`,
      }}
    >
      {person.visible &&
        busySegments(person.busy, fromMs, toMs).map((seg) => (
          <span
            key={seg.left}
            className="absolute inset-y-0 bg-muted-foreground/55"
            style={{ left: `${seg.left}%`, width: `${seg.width}%` }}
          />
        ))}
      {/* Where this event currently sits, so a clash is visible rather than
          inferred from two rows of bars. */}
      {eventWidth > 0 && (
        <span
          className="absolute inset-y-0 border-x-2 border-today bg-today/15"
          style={{ left: `${eventLeft}%`, width: `${eventWidth}%` }}
        />
      )}
    </div>
  )
}

/** One request per (event day, guest list) — not per keystroke. */
function useAvailability(calendarSlug: string, emails: string[], dayAnchorMs: number) {
  const [people, setPeople] = useState<PersonAvailability[]>([])
  const [loading, setLoading] = useState(false)

  // Primitive deps: the arrays are rebuilt every render, so the identity of the
  // list is what matters, not the array itself.
  const key = emails.join(",")
  const day = new Date(dayAnchorMs).setHours(0, 0, 0, 0)

  useEffect(() => {
    if (!key) {
      setPeople([])
      return
    }
    let live = true
    setLoading(true)
    const from = new Date(day).setHours(DAY_START_HOUR, 0, 0, 0)
    const to = new Date(day).setHours(DAY_END_HOUR, 0, 0, 0)
    void rpc.engine
      .availability(calendarSlug, key.split(","), from, to)
      .then((found) => {
        if (live) setPeople(found)
      })
      .catch(() => {
        // A failed lookup shows as nobody visible rather than an error over the
        // form: it's an aid to picking a time, not the thing being edited.
        if (live) setPeople(key.split(",").map((email) => ({ email, visible: false, busy: [] })))
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [calendarSlug, key, day])

  return { people, loading }
}

/** "Asia/Hong_Kong" → "Hong Kong · HKT", which is what people recognise. */
function localZoneLabel(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const city = zone.split("/").pop()?.replace(/_/g, " ") ?? zone
  const abbr = new Intl.DateTimeFormat("en-US", { timeZoneName: "short" })
    .formatToParts(new Date())
    .find((p) => p.type === "timeZoneName")?.value
  return abbr && !abbr.startsWith("GMT") ? `${city} · ${abbr}` : city
}

function clock(ms: number): string {
  const d = new Date(ms)
  return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`
}
