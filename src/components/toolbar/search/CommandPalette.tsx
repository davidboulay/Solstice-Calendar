import * as DialogPrimitive from "@radix-ui/react-dialog"
import { useEffect, useRef, useState } from "react"

import { Command, CommandItem, CommandList } from "@/components/ui/command"
import { Kbd } from "@/components/ui/kbd"

import { useCalEvents } from "@/contexts/CalEventsContext"
import { useCalendarNavigation, useCalendars } from "@/contexts/CalendarStateContext"
import { useCreateEventGate } from "@/contexts/CreateEventGateContext"
import { useEventDraft } from "@/contexts/EventDraftContext"
import { useSettings } from "@/contexts/SettingsContext"

import { useDebouncedEffect } from "@/hooks/useDebouncedEffect"
import { eventKey, rpcToCalendarEvent, type CalendarEvent } from "@/lib/cal-events"
import { searchEventsActiveSource } from "@/lib/cal-source"
import { getCalendarColor, solsticeCalendarColor } from "@/lib/calendar-styles"
import { formatShortDate, formatTime, isAllDay } from "@/lib/event-time"
import { parseEventText } from "@/lib/magic-parser"
import { reportFrontendError } from "@/lib/report-error"

import { PlusIcon } from "@/icons/plus"
import { SearchIcon } from "@/icons/search"

/** Fired to open the palette: from Ctrl K (and its other bindings) and from
 * the toolbar's search field. */
const OPEN_EVENT = "solstice:open-command-palette"

export function openCommandPalette() {
  window.dispatchEvent(new Event(OPEN_EVENT))
}

/**
 * Search or create, in a window of its own in the middle of the screen (like
 * a launcher). Type to search every calendar; a phrase with a date or time
 * becomes the "Create" row, with its parse shown as chips. Arrow keys move,
 * Enter acts, Escape closes.
 */
export function CommandPalette() {
  const { calendars } = useCalendars()
  const { navigateToDate } = useCalendarNavigation()
  const { setActiveEventKey } = useCalEvents()
  const { openDraftFromText } = useEventDraft()
  const { canCreate, promptToConnect } = useCreateEventGate()
  const { timeFormat } = useSettings()

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<CalendarEvent[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [focused, setFocused] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onOpen = () => {
      setOpen(true)
      // Already open: select the text so typing replaces it.
      inputRef.current?.select()
    }
    window.addEventListener(OPEN_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_EVENT, onOpen)
  }, [])

  const close = () => {
    setOpen(false)
    setQuery("")
    setResults([])
    setFocused(0)
  }

  const phrase = query.trim()
  const hasPhrase = phrase.length >= 2
  const parsed = parseEventText(phrase)
  const chips = [
    parsed.start && formatShortDate(parsed.start),
    parsed.start &&
      `${formatTime(parsed.start, timeFormat)}${parsed.end ? ` – ${formatTime(parsed.end, timeFormat)}` : ""}`,
    parsed.recurrence && "Repeats",
    parsed.location,
  ].filter((c): c is string => !!c)

  // Enter's default row: a phrase with a date or time reads as an event to
  // create; anything else is a search, so the first hit wins when there is one.
  useEffect(() => {
    setFocused(results.length > 0 && parsed.start === null ? 1 : 0)
  }, [query, results])

  // Debounced search; a request id keeps a slow reply for an older query from
  // overwriting the results of a newer one.
  const requestRef = useRef(0)
  const slugs = calendars.map((c) => c.slug)
  const slugKey = slugs.join("|")
  useDebouncedEffect(
    () => {
      const id = ++requestRef.current
      if (query.length < 2) {
        setResults([])
        setIsLoading(false)
        return
      }
      setIsLoading(true)
      searchEventsActiveSource(slugs, query)
        .then((found) => {
          if (id === requestRef.current) setResults(found.map(rpcToCalendarEvent))
        })
        .catch((e: unknown) => {
          if (id !== requestRef.current) return
          reportFrontendError("searching events", e)
          setResults([])
        })
        .finally(() => {
          if (id === requestRef.current) setIsLoading(false)
        })
    },
    [query, slugKey],
    200,
  )

  const create = () => {
    const text = query
    close()
    if (!canCreate) {
      promptToConnect()
      return
    }
    openDraftFromText(text)
  }

  // Reveal it on the calendar and open it in the event panel.
  const select = (event: CalendarEvent) => {
    close()
    void navigateToDate(new Date(event.dateInfo.startMs))
    setActiveEventKey(eventKey(event))
  }

  const colorOf = (e: CalendarEvent) =>
    solsticeCalendarColor(getCalendarColor(calendars.find((c) => c.slug === e.calendar_slug)))
  const calendarName = (e: CalendarEvent) =>
    calendars.find((c) => c.slug === e.calendar_slug)?.name ?? ""

  const rowCount = results.length + 1

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/25 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            inputRef.current?.focus()
          }}
          className="fixed left-1/2 top-[14vh] z-50 w-[min(640px,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-2xl border border-divider bg-background shadow-[0_24px_60px_rgb(0_0_0/0.22)] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 duration-150"
        >
          <DialogPrimitive.Title className="sr-only">Search or create</DialogPrimitive.Title>
          <Command
            shouldFilter={false}
            value={String(focused)}
            onValueChange={(v) => setFocused(Number(v))}
          >
            <label className="flex h-[60px] items-center gap-3 border-b border-divider px-[18px]">
              <SearchIcon className="size-5 shrink-0 text-muted-foreground" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search events, or describe a new one…"
                aria-label="Search or describe an event"
                spellCheck={false}
                autoComplete="off"
                className="grow bg-transparent text-[17px] outline-none placeholder:text-muted-foreground"
                onKeyDown={(e) => {
                  if (!hasPhrase) return
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault()
                    setFocused((i) =>
                      e.key === "ArrowDown" ? (i + 1) % rowCount : (i - 1 + rowCount) % rowCount,
                    )
                  }
                  if (e.key === "Enter") {
                    e.preventDefault()
                    if (focused === 0) create()
                    else if (results[focused - 1]) select(results[focused - 1])
                  }
                }}
              />
              <Kbd>Esc</Kbd>
            </label>

            {hasPhrase ? (
              <CommandList className="max-h-[min(420px,60vh)] p-2.5">
                <Heading>Create</Heading>
                <CommandItem
                  value="0"
                  onSelect={create}
                  className="flex flex-col items-start gap-2 rounded-[10px] px-3 py-2.5 cursor-pointer"
                >
                  <span className="flex w-full items-center gap-2.5">
                    <PlusIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="grow truncate text-[15px] font-semibold">
                      {parsed.summary || phrase}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">Enter to create</span>
                  </span>
                  {chips.length > 0 && (
                    <span className="flex flex-wrap gap-1.5 pl-[26px]">
                      {chips.map((c) => (
                        <span
                          key={c}
                          className="rounded-md bg-background px-2 py-0.5 text-xs numerical shadow-button-border"
                        >
                          {c}
                        </span>
                      ))}
                    </span>
                  )}
                </CommandItem>

                <Heading>Matching events</Heading>
                {results.length === 0 && (
                  <div className="px-3 py-2 text-sm text-muted-foreground">
                    {isLoading ? "Searching…" : "No events found."}
                  </div>
                )}
                {results.map((event, i) => (
                  <CommandItem
                    key={eventKey(event)}
                    value={String(i + 1)}
                    onSelect={() => select(event)}
                    className="grid grid-cols-[10px_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-[10px] px-3 py-2 cursor-pointer"
                  >
                    <span
                      className="size-2 rounded-full"
                      style={{ backgroundColor: colorOf(event) }}
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">
                        {event.summary || "(untitled)"}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {calendarName(event)}
                      </span>
                    </span>
                    <span className="text-xs text-muted-foreground numerical whitespace-nowrap">
                      {isAllDay(event.start)
                        ? formatShortDate(event.start)
                        : `${formatShortDate(event.start)} · ${formatTime(event.start, timeFormat)}`}
                    </span>
                  </CommandItem>
                ))}
              </CommandList>
            ) : (
              <div className="flex flex-col gap-1 px-[18px] py-4 text-sm text-muted-foreground">
                <span>Search every calendar.</span>
                <span>
                  Or describe an event to create it, e.g.{" "}
                  <span className="text-foreground">Lunch with Ana Fri 12:30 at Café Lisboa</span>
                </span>
              </div>
            )}
          </Command>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

function Heading({ children }: { children: string }) {
  return (
    <div className="px-3 pt-2 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
      {children}
    </div>
  )
}
