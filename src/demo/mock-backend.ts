/**
 * A stand-in backend for README screenshots: run the frontend in a plain
 * browser (`just screenshots`) and every RPC is answered here from a made-up
 * week of events, so no real calendar, name or address ever reaches a picture.
 *
 * Only loaded when VITE_MOCK_BACKEND=1 (see main.tsx); never in a real build.
 *
 * URL parameters pick the look: `?appearance=dark`, `?palette=slate`.
 */
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks"

import type { CalendarEvent, EngineAccount, EngineCalendar, EventAttendee } from "@/rpc/bindings"

const params = new URLSearchParams(window.location.search)
const ME = "you@example.com"
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone

const accounts: EngineAccount[] = [
  { id: "work", provider: "google", email: ME, display_name: "Work", enabled: true },
  {
    id: "home",
    provider: "icloud",
    email: "you@icloud.example",
    display_name: "Personal",
    enabled: true,
  },
  {
    id: "studio",
    provider: "outlook",
    email: "you@outlook.example",
    display_name: "Studio",
    enabled: true,
  },
  { id: "local", provider: "local", email: "", display_name: "On this computer", enabled: true },
]

// Google's own calendar colors, so the app's Solstice translation shows.
const cal = (
  slug: string,
  account: EngineAccount,
  name: string,
  color: string,
  extra: Partial<EngineCalendar> = {},
): EngineCalendar => ({
  slug,
  account_id: account.id,
  provider: account.provider,
  email: account.email,
  account_name: account.display_name,
  name,
  color,
  read_only: false,
  is_owner: true,
  is_primary: false,
  teams_allowed: false,
  selected: true,
  ...extra,
})

const [work, home, studio, local] = accounts
const calendars: EngineCalendar[] = [
  cal("work", work, "Work", "#039be5", { is_primary: true }),
  cal("team", work, "Team", "#33b679", { is_owner: false }),
  cal("projects", work, "Projects", "#f4511e"),
  cal("product", work, "Product", "#8e24aa"),
  cal("holidays", work, "Holidays in France", "#0b8043", { read_only: true, is_owner: false }),
  cal("personal", home, "Personal", "#7986cb", { is_primary: true }),
  cal("family", home, "Family", "#e67c73"),
  cal("fitness", home, "Fitness", "#f6bf26"),
  cal("studio", studio, "Calendar", "#3f51b5", { is_primary: true, teams_allowed: true }),
  cal("birthdays", local, "Birthdays", "#d50000"),
]

const people = {
  sam: { name: "Sam Ortiz", email: "sam@example.com" },
  priya: { name: "Priya Nair", email: "priya@example.com" },
  leo: { name: "Leo Park", email: "leo@example.com" },
  ana: { name: "Ana Ruiz", email: "ana@example.com" },
  mia: { name: "Mia Chen", email: "mia@example.com" },
}
type Person = keyof typeof people

const pad = (n: number) => String(n).padStart(2, "0")
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

// Monday of the current week, so the pictures always show "this week".
const monday = new Date()
monday.setHours(0, 0, 0, 0)
monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
const dayDate = (offset: number) => {
  const d = new Date(monday)
  d.setDate(d.getDate() + offset)
  return d
}
const wall = (day: number, hours: number) => {
  const d = dayDate(day)
  const h = Math.floor(hours)
  const m = Math.round((hours - h) * 60)
  return `${ymd(d)}T${pad(h)}:${pad(m)}:00`
}

let nextId = 1
const events: CalendarEvent[] = []

function add(
  calendar: string,
  summary: string,
  day: number,
  from: number,
  to: number,
  opts: {
    meet?: boolean
    teams?: boolean
    location?: string
    description?: string
    guests?: [Person, EventAttendee["response_status"]][]
    me?: EventAttendee["response_status"]
    weekly?: boolean
  } = {},
) {
  const attendees: EventAttendee[] = opts.guests
    ? [
        { name: null, email: ME, response_status: opts.me ?? "accepted" },
        ...opts.guests.map(([p, s]) => ({ ...people[p], response_status: s })),
      ]
    : []
  events.push({
    id: `demo-${nextId++}`,
    recurring_event_id: opts.weekly ? `series-${summary}` : null,
    summary,
    description: opts.description ?? null,
    location: opts.location ?? null,
    start: { kind: "datetime_zoned", wallclock: wall(day, from), tzid: TZ },
    end: { kind: "datetime_zoned", wallclock: wall(day, to), tzid: TZ },
    status: "confirmed",
    recurrence: null,
    master_recurrence: opts.weekly ? { rrule: "FREQ=WEEKLY", exdates: [] } : null,
    reminders: [10],
    organizer: opts.guests ? { ...people[opts.guests[0][0]], response_status: "accepted" } : null,
    attendees,
    conference_url: opts.meet
      ? "https://meet.google.com/abc-defg-hij"
      : opts.teams
        ? "https://teams.microsoft.com/l/meetup-join/19%3ameeting_demo%40thread.v2/0"
        : null,
    guests_can_modify: false,
    guests_can_invite_others: true,
    moved_occurrence: false,
    busy: true,
    visibility: "default",
    calendar_slug: calendar,
    color: null,
    updated: null,
  })
}

function allDay(calendar: string, summary: string, fromDay: number, toDayExclusive: number) {
  events.push({
    ...events[0],
    id: `demo-${nextId++}`,
    recurring_event_id: null,
    summary,
    description: null,
    location: null,
    start: { kind: "date", date: ymd(dayDate(fromDay)) },
    end: { kind: "date", date: ymd(dayDate(toDayExclusive)) },
    master_recurrence: null,
    organizer: null,
    attendees: [],
    conference_url: null,
    calendar_slug: calendar,
  })
}

const standup = {
  meet: true,
  weekly: true,
  guests: [
    ["sam", "accepted"],
    ["priya", "accepted"],
  ],
}
for (let d = 0; d < 5; d++) add("team", "Team standup", d, 9, 9.5, standup as never)

add("product", "Portfolio review", 0, 10, 11.5, { meet: true, guests: [["leo", "accepted"]] })
add("personal", "Lunch with Ana", 0, 12.5, 13.5, { location: "Café Lisboa" })
add("team", "Hiring panel", 0, 14, 15.5, { meet: true, guests: [["mia", "accepted"]] })
add("work", "Design sync", 1, 11, 12, { meet: true, guests: [["priya", "accepted"]] })
add("projects", "Budget review", 1, 14, 15, { location: "Room 2 · Lumen" })
add("work", "Focus block", 1, 15.25, 17)
add("projects", "Supplier call", 2, 10, 11, { meet: true, guests: [["leo", "tentative"]] })
add("studio", "Client call", 2, 10.5, 11.5, { teams: true, guests: [["ana", "accepted"]] })
add("product", "Roadmap check-in", 2, 16, 17)
add("projects", "Quarterly planning", 3, 10, 12, {
  meet: true,
  location: "Room 4 · Atlas",
  description: "Lock the priorities, owners and the three bets. One slide per team, please.",
  guests: [
    ["sam", "accepted"],
    ["priya", "tentative"],
    ["leo", "needs-action"],
    ["ana", "declined"],
  ],
})
add("personal", "Lunch", 3, 12.5, 13.25)
add("work", "1:1 with Sam", 3, 14, 14.5, {
  meet: true,
  weekly: true,
  guests: [["sam", "accepted"]],
})
add("product", "Product review", 3, 15, 16, { meet: true, guests: [["mia", "accepted"]] })
add("work", "Focus block", 4, 9.75, 12)
add("team", "Sprint retro", 4, 14, 15, { meet: true, guests: [["sam", "accepted"]] })
add("personal", "Drinks on the terrace", 4, 17.5, 19)
add("fitness", "Climbing", 5, 10, 12, { location: "Block Lab" })
add("family", "Family lunch", 6, 12, 14.5, { location: "Home" })
add("fitness", "Morning run", 2, 7, 7.75)
add("fitness", "Yoga", 4, 7.5, 8.25)
// Last week and next week, so scrolling and month view aren't empty.
for (const w of [-7, 7]) {
  for (let d = 0; d < 5; d++) add("team", "Team standup", w + d, 9, 9.5, standup as never)
  add("work", "Design sync", w + 1, 11, 12, { meet: true })
  add("product", "Product review", w + 3, 15, 16, { meet: true })
  add("personal", "Dinner with friends", w + 4, 19, 21.5)
}
add("projects", "Vendor demo", 9, 15, 16, { meet: true })
add("studio", "Studio check-in", 8, 16, 16.5, { teams: true, guests: [["mia", "accepted"]] })
add("family", "Dentist", 10, 17.5, 18.25)
allDay("projects", "Q3 planning week", 0, 5)
allDay("birthdays", "Mia’s birthday", 6, 7)
allDay("family", "Weekend in Lyon", 12, 14)

// One pending invitation, for the badge and the invitations list.
add("work", "Offsite kickoff", 8, 10, 11.5, {
  meet: true,
  me: "needs-action",
  guests: [["leo", "accepted"]],
})
const invites = events.filter((e) =>
  e.attendees.some((a) => a.email === ME && a.response_status === "needs-action"),
)

const startMs = (e: CalendarEvent) =>
  new Date(
    e.start.kind === "date"
      ? `${e.start.date}T00:00:00`
      : "wallclock" in e.start
        ? e.start.wallclock
        : e.start.instant,
  ).getTime()
const endMs = (e: CalendarEvent) =>
  new Date(
    e.end.kind === "date"
      ? `${e.end.date}T00:00:00`
      : "wallclock" in e.end
        ? e.end.wallclock
        : e.end.instant,
  ).getTime()

type Args = Record<string, unknown>

const config: Record<string, unknown> = {
  get_appearance: params.get("appearance") ?? "light",
  get_palette: params.get("palette") ?? "solstice",
  get_auto_sync_enabled: true,
  get_default_calendar: "work",
  get_default_reminders: [10],
  get_notifications_enabled: true,
  get_start_at_login: true,
  get_start_minimized: false,
  get_time_format: "24h",
  get_tray_style: "date",
  get_usage_stats: true,
  usage_stats_available: true,
  usage_stats_preview: JSON.stringify(
    {
      client_id: "(made on the first report)",
      user_properties: {
        app_version: { value: "1.7.6" },
        desktop: { value: "cosmic" },
        install_source: { value: "arch-bin" },
      },
      events: [{ name: "solstice_active", params: { accounts_google: 1, calendars: 12 } }],
    },
    null,
    2,
  ),
}

function handle(cmd: string, args: Args): unknown {
  const name = cmd.replace(/^TauRPC__/, "")
  if (name.startsWith("config.")) {
    const key = name.slice("config.".length)
    if (key === "tray_preview") return ""
    return key in config ? config[key] : null
  }
  switch (name) {
    case "engine.list_accounts":
      return accounts
    case "engine.list_calendars":
      return calendars
    case "engine.list_events": {
      const slugs = new Set(args.calendar_slugs as string[])
      const from = args.start_ms as number
      const to = args.end_ms as number
      return events.filter((e) => slugs.has(e.calendar_slug) && startMs(e) < to && endMs(e) > from)
    }
    case "engine.list_invites":
      return invites
    case "engine.search_events": {
      const q = String(args.query).toLowerCase()
      // Either way round, so a whole sentence still finds "Lunch with Ana".
      const hit = (t: string) => t.includes(q) || q.includes(t)
      return events.filter((e) => hit(e.summary.toLowerCase())).slice(0, 8)
    }
    case "engine.get_event":
      return events.find((e) => e.id === args.event_id) ?? null
    case "engine.sync":
      return []
    case "google.meet_status":
      return { configured: true, connected: true, meet_enabled: true, contacts_enabled: true }
    case "google.outlook_features":
      return [true, true]
    case "platform.check_for_update":
      return {
        current: "1.7.2",
        latest: "1.7.2",
        update_available: false,
        url: "",
        install_url: null,
        error: null,
        install_hint: null,
      }
    case "platform.needs_native_decorations":
      return false
    case "plugin:app|version":
      return "1.7.2"
    case "plugin:app|name":
      return "Solstice"
    default:
      return null
  }
}

export function installMockBackend() {
  mockWindows(params.get("appWindow") ?? "main")
  mockIPC((cmd, args) => handle(cmd, (args ?? {}) as Args), { shouldMockEvents: true })
}
