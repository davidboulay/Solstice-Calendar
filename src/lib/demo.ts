/**
 * Screenshot demo mode: when the app is launched with `VITE_DEMO=1`, event
 * titles, calendar names, account names and addresses are replaced with dummy
 * values AT RENDER TIME ONLY. Nothing is written anywhere — the store, the
 * providers and the RPC layer all keep the real data; this remaps the strings
 * the UI displays so screenshots don't leak real names.
 */
export const DEMO_MODE = import.meta.env.VITE_DEMO === "1"

const EVENT_TITLES = [
  "Design sync",
  "Team standup",
  "Product review",
  "1:1 with Alex",
  "Marketing weekly",
  "Sprint planning",
  "Coffee with Sam",
  "Budget review",
  "Roadmap check-in",
  "Customer call",
  "Deep work",
  "Lunch with Kim",
  "Onboarding session",
  "Hiring panel",
  "Quarterly planning",
  "Demo day",
  "Focus block",
  "Retro",
  "All-hands",
  "Portfolio review",
  "Studio visit",
  "Supplier catch-up",
]

const CALENDAR_NAMES = [
  "Personal",
  "Work",
  "Team",
  "Projects",
  "Family",
  "Holidays in France",
  "Holidays in Japan",
  "Company events",
  "Birthdays",
  "Travel",
  "Fitness",
  "Side projects",
  "Meeting rooms",
  "Deadlines",
  "School",
  "Volunteering",
  "Book club",
  "Errands",
  "Releases",
  "On call",
]

const ACCOUNT_NAMES = ["Work", "Personal", "Family"]
const EMAILS = ["alex@example.com", "sam@example.com", "kim@example.com"]

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}

/** Stable, collision-free assignment from a pool (suffixes once exhausted). */
function makeAssigner(pool: string[]): (real: string) => string {
  const assigned = new Map<string, string>()
  return (real: string) => {
    const key = real.trim()
    if (!key) return key
    let name = assigned.get(key)
    if (!name) {
      const n = assigned.size
      name =
        n < pool.length ? pool[n] : `${pool[n % pool.length]} ${Math.floor(n / pool.length) + 1}`
      assigned.set(key, name)
    }
    return name
  }
}

export const demoCalendarName = makeAssigner(CALENDAR_NAMES)
export const demoAccountName = makeAssigner(ACCOUNT_NAMES)

export function demoEventTitle(real: string): string {
  if (!real.trim()) return real
  return EVENT_TITLES[hash(real) % EVENT_TITLES.length]
}

export function demoEmail(real: string): string {
  if (!real.trim()) return real
  return EMAILS[hash(real) % EMAILS.length]
}
