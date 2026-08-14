import { useEffect, useMemo, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

import { useCalendars } from "@/contexts/CalendarStateContext"
import { MAX_OVERLAID, usePeopleOverlay } from "@/contexts/PeopleOverlayContext"

import {
  filterContactSuggestions,
  useContactSuggestions,
  useGoogleContactSearch,
} from "@/hooks/useContactSuggestions"

import { CloseIcon } from "@/icons/close"
import { SearchIcon } from "@/icons/search"

/**
 * "Alongside": whose week is drawn over your own.
 *
 * Not Google's "Meet with…", which promises a meeting and then hands you a
 * suggestion engine. This only shows where somebody is already taken — in orange
 * over your grid — and leaves the choosing to you.
 */
export function PeopleOverlaySection() {
  const { people, add, remove, clear, colorOf, loading } = usePeopleOverlay()
  const full = people.length >= MAX_OVERLAID
  const { calendars, isolateCalendar, visibilitySnapshot, restoreVisibility } = useCalendars()

  // Looking at someone else's time is a mode, and a mode hands back what it
  // borrowed. On the way in it captures the whole visibility picture — which
  // calendars are shown and what was isolated — and on the way out it puts that
  // back. Isolation alone wasn't enough: checking a calendar back on while the
  // overlay is up clears the isolation *and* edits the saved hidden list, so
  // there was nothing left to return to.
  const snapshotRef = useRef<{ hidden: string[]; isolated: string | null } | null>(null)
  const mineSlug =
    calendars.find((c) => c.provider === "google" && c.is_primary !== false)?.slug ?? null

  useEffect(() => {
    if (people.length > 0) {
      // Only on the way in — a re-entry mid-mode would capture the borrowed state.
      if (!snapshotRef.current && mineSlug) {
        snapshotRef.current = visibilitySnapshot()
        isolateCalendar(mineSlug)
      }
      return
    }
    if (snapshotRef.current) {
      restoreVisibility(snapshotRef.current)
      snapshotRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [people.length, mineSlug])

  const [query, setQuery] = useState("")
  const [focused, setFocused] = useState(false)

  // People already on your events, plus Google's directory for anyone who isn't.
  const known = useContactSuggestions()
  const remote = useGoogleContactSearch(query)
  const matches = useMemo(
    () =>
      filterContactSuggestions(
        [...known, ...remote],
        query,
        people.map((p) => p.email),
        5,
      ),
    [known, remote, query, people],
  )

  return (
    <div className="flex flex-col gap-1.5 px-5 pt-3 select-none">
      <span className="text-[10px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
        Show someone's time
      </span>

      <div className="relative">
        {/* The app's own search bar: `ghost={false}` keeps the field delimited
            when it isn't focused, and the icon sits over it the way the toolbar's
            search does. */}
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          ghost={false}
          value={query}
          disabled={full}
          placeholder={full ? `${MAX_OVERLAID} is the limit` : "Search for people"}
          className="pl-8 text-[13px]"
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => setFocused(true)}
          // Long enough for a click on a suggestion to land before the list goes.
          onBlur={() => setTimeout(() => setFocused(false), 150)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              const first = matches[0]
              // Enter takes the top suggestion, or a typed address as-is —
              // colleagues outside your events won't be in either list.
              if (first) add({ email: first.email, name: first.name ?? null })
              else if (query.includes("@")) add({ email: query, name: null })
              setQuery("")
            }
            if (e.key === "Escape") setQuery("")
          }}
        />

        {focused && query.trim() && (
          <div className="absolute top-full left-0 z-30 mt-1 w-full overflow-hidden rounded-md border border-divider bg-popover shadow-lg">
            {matches.length === 0 ? (
              <p className="px-2 py-2 text-[12px] text-muted-foreground">
                {query.includes("@") ? "Press Enter to add" : "No one matches"}
              </p>
            ) : (
              matches.map((c) => (
                <button
                  key={c.email}
                  type="button"
                  className="flex w-full items-baseline gap-1.5 px-2 py-1.5 text-left text-[12px] hover:bg-hover"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    add({ email: c.email, name: c.name ?? null })
                    setQuery("")
                  }}
                >
                  <span className="truncate">{c.name ?? c.email}</span>
                  {c.name && <span className="truncate text-muted-foreground">{c.email}</span>}
                </button>
              ))
            )}
          </div>
        )}
      </div>

      {people.length > 0 && (
        <div className="flex flex-col gap-1">
          {people.map((person) => (
            <div
              key={person.email}
              className="group flex items-center gap-1.5 text-[12px]"
              title={person.email}
            >
              {/* The colour their time is drawn in, so this list doubles as the
                  legend for what's on the grid. */}
              <span
                className="size-2 shrink-0 rounded-[2px]"
                style={{ background: colorOf(person.email) }}
                aria-hidden
              />
              <span className="min-w-0 grow truncate">{person.name ?? person.email}</span>
              {loading && (
                <span className="shrink-0 animate-pulse text-[10px] text-muted-foreground">
                  reading…
                </span>
              )}
              <Button
                variant="ghost"
                size="icon"
                className="size-5 shrink-0 opacity-0 group-hover:opacity-100"
                aria-label={`Stop showing ${person.name ?? person.email}`}
                onClick={() => remove(person.email)}
              >
                <CloseIcon className="size-3" />
              </Button>
            </div>
          ))}
          {/* Only worth a button once removing them one at a time is a chore. */}
          {people.length >= 2 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 self-start px-1 text-[11px] text-muted-foreground"
              onClick={clear}
            >
              Remove all
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
