import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import { z } from "zod"

import { rpc } from "@/rpc"
import type { PersonAvailability } from "@/rpc/bindings"

import { useLocalStorage } from "@/hooks/useLocalStorage"

/**
 * People whose time is drawn over your own week.
 *
 * Deliberately not "find a time": no suggestions, no arithmetic. It answers one
 * question — when is this person already taken — by putting their commitments on
 * top of yours, which is what you actually stare at when arranging something
 * around somebody else's day.
 */
export interface OverlaidPerson {
  email: string
  name: string | null
}

const personSchema = z.object({ email: z.string(), name: z.string().nullable() })
const peopleSchema = z.array(personSchema)

/** Three at once. Beyond that the grid is more other people's time than your
 * own, and three colours are as many as stay tellable apart. */
export const MAX_OVERLAID = 3

/** One flashy colour each, by position, so the sidebar list reads as the legend
 * for what's on the grid. */
export function overlayColorVar(index: number): string {
  return `var(--overlay-${(index % MAX_OVERLAID) + 1})`
}

interface PeopleOverlayValue {
  people: OverlaidPerson[]
  /** False when the list is already full. */
  add: (person: OverlaidPerson) => boolean
  remove: (email: string) => void
  clear: () => void
  colorOf: (email: string) => string
  /** True while their time is being read. Set by usePeopleBusy, shown in the
   * sidebar — the grid has nowhere sensible to put a spinner. */
  loading: boolean
  setLoading: (loading: boolean) => void
}

const Ctx = createContext<PeopleOverlayValue>({
  people: [],
  add: () => false,
  remove: () => {},
  clear: () => {},
  colorOf: () => overlayColorVar(0),
  loading: false,
  setLoading: () => {},
})

export function usePeopleOverlay() {
  return useContext(Ctx)
}

export function PeopleOverlayProvider({ children }: { children: ReactNode }) {
  // Kept across restarts: whoever you're arranging around this week is usually
  // still who you're arranging around tomorrow.
  const [people, setPeople] = useLocalStorage("peopleOverlay", peopleSchema, [])
  const [loading, setLoading] = useState(false)

  const add = useCallback(
    (person: OverlaidPerson) => {
      const email = person.email.trim().toLowerCase()
      if (!email.includes("@")) return false
      if (people.some((p) => p.email.toLowerCase() === email)) return false
      if (people.length >= MAX_OVERLAID) return false
      setPeople([...people, { email: person.email.trim(), name: person.name }])
      return true
    },
    [people, setPeople],
  )

  const remove = useCallback(
    (email: string) => setPeople(people.filter((p) => p.email !== email)),
    [people, setPeople],
  )

  const clear = useCallback(() => setPeople([]), [setPeople])

  const colorOf = useCallback(
    (email: string) =>
      overlayColorVar(people.findIndex((p) => p.email.toLowerCase() === email.toLowerCase())),
    [people],
  )

  const value = useMemo(
    () => ({ people, add, remove, clear, colorOf, loading, setLoading }),
    [people, add, remove, clear, colorOf, loading],
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/**
 * Busy blocks for the overlaid people across a visible range.
 *
 * One request per range and guest list. The asking calendar matters: free/busy is
 * answered relative to whoever asks, so this goes through the account that owns
 * `askingCalendarSlug` — your own calendar, since that's whose sharing settings
 * decide what comes back.
 */
/**
 * Busy blocks for the overlaid people across a visible range.
 *
 * Cached by (who, range) for the session. Paging back and forth through weeks was
 * re-asking the provider for answers it had just given, so the overlay blinked
 * away and redrew every time you moved — the cache makes a week you've already
 * looked at instant, and keeps the previous week's blocks on screen while a new
 * one loads instead of clearing to nothing.
 *
 * The asking calendar matters: free/busy is answered relative to whoever asks, so
 * this goes through the account that owns `askingCalendarSlug`.
 */
/** Long enough that paging weeks is instant, short enough that a meeting
 * somebody accepted while you were looking doesn't stay invisible. */
const CACHE_TTL_MS = 2 * 60 * 1000
const cache = new Map<string, { at: number; people: PersonAvailability[] }>()

export function usePeopleBusy(askingCalendarSlug: string | null, fromMs: number, toMs: number) {
  const { people, setLoading } = usePeopleOverlay()
  const [busy, setBusy] = useState<PersonAvailability[]>([])

  const key = people.map((p) => p.email).join(",")
  const cacheKey = `${askingCalendarSlug}|${key}|${fromMs}|${toMs}`

  useEffect(() => {
    if (!key || !askingCalendarSlug) {
      setBusy([])
      return
    }
    const hit = cache.get(cacheKey)
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      setBusy(hit.people)
      setLoading(false)
      return
    }
    // A stale hit still gets drawn while the fresh answer is on its way, so
    // moving between weeks never blanks what you were looking at.
    if (hit) setBusy(hit.people)
    let live = true
    setLoading(true)
    void rpc.engine
      .availability(askingCalendarSlug, key.split(","), fromMs, toMs)
      .then((found) => {
        cache.set(cacheKey, { at: Date.now(), people: found })
        if (live) setBusy(found)
      })
      .catch(() => {
        // Nothing drawn beats something invented: a failed lookup leaves the grid
        // as it was rather than painting a clear week over it.
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askingCalendarSlug, key, fromMs, toMs, cacheKey])

  return busy
}
