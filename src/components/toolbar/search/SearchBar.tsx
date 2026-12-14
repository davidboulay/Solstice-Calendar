import { useEffect, useRef, useState } from "react"

import { Popover, PopoverAnchor } from "@/components/ui/popover"

import { useCalEvents } from "@/contexts/CalEventsContext"
import { useCalendarNavigation, useCalendars } from "@/contexts/CalendarStateContext"
import { useCreateEventGate } from "@/contexts/CreateEventGateContext"
import { useEventDraft } from "@/contexts/EventDraftContext"

import { useCalendarView } from "@/hooks/useCalendarView"
import { useDebouncedEffect } from "@/hooks/useDebouncedEffect"
import { useOnClickOutside } from "@/hooks/useOnClickOutside"
import { eventKey, rpcToCalendarEvent, type CalendarEvent } from "@/lib/cal-events"
import { searchEventsActiveSource } from "@/lib/cal-source"
import { getCalendarColor } from "@/lib/calendar-styles"
import { parseEventText } from "@/lib/magic-parser"
import { reportFrontendError } from "@/lib/report-error"

import { EventPopover } from "./EventPopover"
import { SearchInput } from "./SearchInput"
import { SearchResults } from "./SearchResults"

interface SearchBarProps {
  isSearching?: boolean
  isExiting?: boolean
  setIsExiting?: (v: boolean) => void
  setIsSearching?: (v: boolean) => void
  onClose?: () => void
  className?: string
  widthClassName?: string
  shortcutClassName?: string
  eventPopoverSide?: "left" | "right"
  showShortcut?: boolean
}

export function SearchBar({
  isSearching = false,
  isExiting = false,
  setIsExiting = () => {},
  setIsSearching = () => {},
  onClose,
  className,
  widthClassName,
  shortcutClassName,
  eventPopoverSide,
  showShortcut = true,
}: SearchBarProps = {}) {
  const { calendars } = useCalendars()
  const { calendarView } = useCalendarView()
  const { navigateToDate } = useCalendarNavigation()
  const { setActiveEventKey } = useCalEvents()
  const { openDraftFromText } = useEventDraft()
  const { canCreate, promptToConnect } = useCreateEventGate()

  const [query, setQuery] = useState("")
  const [results, setResults] = useState<CalendarEvent[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [activeEvent, setActiveEvent] = useState<CalendarEvent | null>(null)
  const [focusedIndex, setFocusedIndex] = useState(0)

  const containerRef = useRef<HTMLDivElement>(null)
  const resultsRef = useRef<HTMLDivElement>(null)
  const eventDetailRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const popoverDismissedRef = useRef(false)
  const itemRefs = useRef<Map<number, HTMLElement>>(new Map())

  const calendarSlugs = calendars.map((c) => c.slug)
  // The command bar's menu opens as soon as there's a phrase: its first row
  // creates an event from it, so it's useful even with no search hits.
  const hasResults = query.trim().length >= 2

  useEffect(() => {
    itemRefs.current.get(focusedIndex)?.scrollIntoView({ block: "nearest" })
  }, [focusedIndex])

  // Which row Enter acts on by default: a phrase with a date or time reads as
  // an event to create; anything else is a search, so the first hit wins when
  // there is one. Arrow keys still reach every row.
  useEffect(() => {
    const looksLikeEvent = parseEventText(query.trim()).start !== null
    setFocusedIndex(results.length > 0 && !looksLikeEvent ? 1 : 0)
  }, [query, results])

  const close = () => {
    setQuery("")
    setResults([])
    setActiveEvent(null)
    setFocusedIndex(0)
    inputRef.current?.blur()
    onClose?.()
  }

  // Clicking a result: in week/3-Day, reveal it on the calendar (navigate to its
  // date, frame the week) and open its detail there, dismissing search. In
  // month view there's no time grid to reveal it on, so keep the current
  // behavior — a detail popover beside the search menu.
  const handleSelectEvent = (event: CalendarEvent) => {
    if (calendarView === "month") {
      setActiveEvent((prev) => (prev && eventKey(prev) === eventKey(event) ? null : event))
      return
    }
    void navigateToDate(new Date(event.dateInfo.startMs))
    setActiveEventKey(eventKey(event))
    close()
  }

  const handleCreate = () => {
    const phrase = query
    close()
    if (!canCreate) {
      promptToConnect()
      return
    }
    openDraftFromText(phrase)
  }

  // Close search on Escape
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      if (!query && !activeEvent && !onClose) {
        inputRef.current?.blur()
        return
      }
      if (
        eventDetailRef.current?.contains(document.activeElement) &&
        document.activeElement?.matches("input, textarea, select")
      ) {
        return
      }
      if (popoverDismissedRef.current) {
        popoverDismissedRef.current = false
        return
      }
      close()
    }

    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [query, activeEvent, onClose])

  // Debounced search (min 2 chars). Each search takes a request id so a slow
  // reply for an older query can't overwrite the results of a newer one.
  const searchRequestRef = useRef(0)
  const calendarSlugKey = calendarSlugs.join("|")
  useDebouncedEffect(
    () => {
      const requestId = ++searchRequestRef.current
      if (query.length < 2) {
        setResults([])
        setIsLoading(false)
        return
      }

      setIsLoading(true)
      searchEventsActiveSource(calendarSlugs, query)
        .then((found) => {
          if (requestId !== searchRequestRef.current) return
          setResults(found.map(rpcToCalendarEvent))
        })
        .catch((e: unknown) => {
          if (requestId !== searchRequestRef.current) return
          reportFrontendError("searching events", e)
          setResults([])
        })
        .finally(() => {
          if (requestId === searchRequestRef.current) setIsLoading(false)
        })
    },
    [query, calendarSlugKey],
    300,
  )

  useOnClickOutside([containerRef, resultsRef, eventDetailRef], () => {
    if (query || activeEvent || onClose) {
      close()
    }
  })

  const calendarColor = (slug: string) => getCalendarColor(calendars.find((c) => c.slug === slug))

  return (
    <div ref={containerRef}>
      <Popover open={hasResults}>
        <PopoverAnchor>
          <SearchInput
            inputRef={inputRef}
            query={query}
            setQuery={setQuery}
            isSearching={isSearching}
            isExiting={isExiting}
            setIsExiting={setIsExiting}
            setIsSearching={setIsSearching}
            hasResults={hasResults}
            results={results}
            focusedIndex={focusedIndex}
            setFocusedIndex={setFocusedIndex}
            setActiveEvent={setActiveEvent}
            onSelectEvent={handleSelectEvent}
            onCreate={handleCreate}
            className={className}
            widthClassName={widthClassName}
            shortcutClassName={shortcutClassName}
            showShortcut={showShortcut}
          />
        </PopoverAnchor>
        <SearchResults
          resultsRef={resultsRef}
          containerRef={containerRef}
          results={results}
          query={query}
          isLoading={isLoading}
          activeEvent={activeEvent}
          onSelectEvent={handleSelectEvent}
          onCreate={handleCreate}
          focusedIndex={focusedIndex}
          setFocusedIndex={setFocusedIndex}
          itemRefs={itemRefs}
          calendarColor={calendarColor}
        />
      </Popover>

      <EventPopover
        activeEvent={activeEvent}
        setActiveEvent={setActiveEvent}
        popoverDismissedRef={popoverDismissedRef}
        inputRef={inputRef}
        eventDetailRef={eventDetailRef}
        resultsRef={resultsRef}
        side={eventPopoverSide}
      />
    </div>
  )
}
