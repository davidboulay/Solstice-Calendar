import { useCallback, useEffect, useRef, useState } from "react"
import { z } from "zod"

/**
 * State backed by localStorage, shared by every component reading the key.
 *
 * The sharing is the point. This was `useState` seeded from storage once at
 * mount, so two components reading the same key held two independent copies and
 * a write by one never reached the other. The toolbar and the mini calendar both
 * read the current view that way: switching to 3-day updated the toolbar's copy
 * while the sidebar kept whatever it mounted with, which is why the mini
 * calendar highlighted the whole week instead of the three days on screen — and
 * why it looked right whenever the app *started* in 3-day view.
 *
 * Writes now notify every hook on that key, so the value can't diverge within a
 * window; the `storage` event does the same across windows where the platform
 * delivers it.
 */
type Listener = (raw: string | null) => void

const listeners = new Map<string, Set<Listener>>()

function notify(key: string, raw: string | null) {
  for (const listener of listeners.get(key) ?? []) listener(raw)
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key) notify(e.key, e.newValue)
  })
}

export function useLocalStorage<T extends z.ZodType>(
  key: string,
  schema: T,
  defaultValue: z.infer<T>,
): [z.infer<T>, (value: z.infer<T>) => void] {
  // Kept in a ref so an inline schema or default doesn't resubscribe on every
  // render — only the key identifies the value.
  const parseRef = useRef<(raw: string | null) => z.infer<T>>(() => defaultValue)
  parseRef.current = (raw: string | null) => {
    if (raw === null) return defaultValue
    try {
      const result = schema.safeParse(JSON.parse(raw))
      return result.success ? result.data : defaultValue
    } catch {
      return defaultValue // not JSON at all
    }
  }

  const [storedValue, setStoredValue] = useState<z.infer<T>>(() =>
    parseRef.current(localStorage.getItem(key)),
  )

  useEffect(() => {
    const onChange: Listener = (raw) => setStoredValue(parseRef.current(raw))
    const set = listeners.get(key) ?? new Set<Listener>()
    set.add(onChange)
    listeners.set(key, set)
    // Re-read on (re)subscribe: the value may have moved on between the first
    // render and this effect, or the key itself may have changed.
    setStoredValue(parseRef.current(localStorage.getItem(key)))
    return () => {
      set.delete(onChange)
      if (set.size === 0) listeners.delete(key)
    }
  }, [key])

  const setValue = useCallback(
    (value: z.infer<T>) => {
      const raw = JSON.stringify(value)
      localStorage.setItem(key, raw)
      notify(key, raw) // every reader of this key, this one included
    },
    [key],
  )

  return [storedValue, setValue]
}
