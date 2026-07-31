/**
 * Telling a one-off crash apart from a crash loop.
 *
 * A boundary that only offers "Reload" is no help when the crash is
 * deterministic — bad data in a preference, a component that throws on every
 * render — because reloading lands you on the same screen forever. So crashes
 * are counted, and the second one in quick succession earns stronger options.
 *
 * Kept in localStorage because it has to survive the reload it is measuring.
 */

const KEY = "solstice:crashes"

/** A crash more than this long after the previous one starts a fresh count: it
 * is a new problem, not the same one repeating. */
const WINDOW_MS = 2 * 60 * 1000

/** How long the app must render without throwing before it counts as healthy. */
export const HEALTHY_AFTER_MS = 10_000

type Record = { count: number; at: number }

function read(): Record | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<Record>
    if (typeof parsed?.count !== "number" || typeof parsed?.at !== "number") return null
    return { count: parsed.count, at: parsed.at }
  } catch {
    return null // unreadable or unavailable — treat as no history
  }
}

/** Record a crash and return how many have happened in a row. */
export function noteCrash(now = Date.now()): number {
  const prev = read()
  const consecutive = prev && now - prev.at < WINDOW_MS ? prev.count + 1 : 1
  try {
    localStorage.setItem(KEY, JSON.stringify({ count: consecutive, at: now }))
  } catch {
    // Private mode or a full quota: the count just won't survive the reload.
  }
  return consecutive
}

/** The app has been up and rendering for a while — forget the crash history. */
export function markHealthy() {
  try {
    localStorage.removeItem(KEY)
  } catch {
    // Nothing to do; the window above will expire it anyway.
  }
}

/**
 * Clear the preferences kept in the webview — the last resort when one of them
 * is what keeps crashing the app.
 *
 * Only touches this origin's localStorage: extra timezones, weather, reminder
 * and refresh preferences. Calendars, events and accounts live in the engine's
 * database and on the providers, and are not affected.
 */
export function resetStoredPreferences() {
  try {
    localStorage.clear()
  } catch {
    // Nothing else to try.
  }
}
