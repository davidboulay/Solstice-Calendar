import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react"

import { SearchResultEventBlock } from "@/components/events-blocks/search-result/EventBlock"
import { Command, CommandEmpty, CommandItem, CommandList } from "@/components/ui/command"
import { PopoverContent } from "@/components/ui/popover"

import { useSettings } from "@/contexts/SettingsContext"

import { eventKey, type CalendarEvent } from "@/lib/cal-events"
import { formatShortDate, formatTime } from "@/lib/event-time"
import { parseEventText } from "@/lib/magic-parser"
import { cn } from "@/lib/utils"

import { PlusIcon } from "@/icons/plus"

interface SearchResultsProps {
  resultsRef: RefObject<HTMLDivElement | null>
  containerRef: RefObject<HTMLDivElement | null>
  results: CalendarEvent[]
  query: string
  isLoading: boolean
  activeEvent: CalendarEvent | null
  onSelectEvent: (event: CalendarEvent) => void
  onCreate: () => void
  focusedIndex: number
  setFocusedIndex: Dispatch<SetStateAction<number>>
  itemRefs: MutableRefObject<Map<number, HTMLElement>>
  calendarColor: (slug: string) => string
}

export function SearchResults({
  resultsRef,
  containerRef,
  results,
  query,
  isLoading,
  activeEvent,
  onSelectEvent,
  onCreate,
  focusedIndex,
  setFocusedIndex,
  itemRefs,
  calendarColor,
}: SearchResultsProps) {
  const { timeFormat } = useSettings()

  // What the phrase would create, shown as chips under the Create row so you
  // see the parse before pressing Enter.
  const parsed = parseEventText(query.trim())
  const chips = [
    parsed.start && formatShortDate(parsed.start),
    parsed.start &&
      `${formatTime(parsed.start, timeFormat)}${parsed.end ? ` – ${formatTime(parsed.end, timeFormat)}` : ""}`,
    parsed.recurrence && "Repeats",
    parsed.location,
  ].filter((c): c is string => !!c)

  return (
    <PopoverContent
      ref={resultsRef}
      className="p-0 w-[420px] z-40 rounded-xl"
      align="end"
      onOpenAutoFocus={(e) => e.preventDefault()}
      onInteractOutside={(e) => {
        if (containerRef.current?.contains(e.target as Node)) {
          e.preventDefault()
        }
      }}
    >
      <Command
        shouldFilter={false}
        value={String(focusedIndex)}
        onValueChange={(v) => setFocusedIndex(Number(v))}
      >
        <CommandList className="p-1.5">
          <div className="px-2 pt-1.5 pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
            Create
          </div>
          <CommandItem
            value="0"
            ref={(el) => {
              if (el) itemRefs.current.set(0, el)
              else itemRefs.current.delete(0)
            }}
            onSelect={onCreate}
            className="flex flex-col items-start gap-1.5 cursor-pointer rounded-lg px-2.5 py-2"
          >
            <span className="flex w-full items-center gap-2">
              <PlusIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="grow truncate font-semibold">{parsed.summary || query.trim()}</span>
              <span className="shrink-0 text-[11px] text-muted-foreground">Enter to create</span>
            </span>
            {chips.length > 0 && (
              <span className="flex flex-wrap gap-1.5 pl-6">
                {chips.map((c) => (
                  <span
                    key={c}
                    className="rounded-md bg-background px-1.5 py-0.5 text-[11px] numerical shadow-button-border"
                  >
                    {c}
                  </span>
                ))}
              </span>
            )}
          </CommandItem>
          <div className="px-2 pt-2.5 pb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
            Matching events
          </div>
          {results.length === 0 && !isLoading && (
            <CommandEmpty className="px-2 py-2 text-left text-sm text-muted-foreground">
              No events found.
            </CommandEmpty>
          )}
          {results.map((event, i) => {
            const index = i + 1
            const key = eventKey(event)
            const isActive = !!activeEvent && eventKey(activeEvent) === key
            return (
              <CommandItem
                key={key}
                value={String(index)}
                ref={(el) => {
                  if (el) itemRefs.current.set(index, el)
                  else itemRefs.current.delete(index)
                }}
                onSelect={() => onSelectEvent(event)}
                className={cn("flex items-center gap-2 cursor-pointer", isActive && "bg-accent!")}
              >
                <SearchResultEventBlock
                  event={event}
                  color={calendarColor(event.calendar_slug)}
                  timeFormat={timeFormat}
                />
              </CommandItem>
            )
          })}
        </CommandList>
      </Command>
    </PopoverContent>
  )
}
