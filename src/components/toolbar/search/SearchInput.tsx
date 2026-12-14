import { type Dispatch, type RefObject, type SetStateAction, useState } from "react"

import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"

import { eventKey, type CalendarEvent } from "@/lib/cal-events"
import { cn } from "@/lib/utils"

import { SearchIcon } from "@/icons/search"

export const SEARCH_INPUT_EL_ID = "global-search"

interface SearchInputProps {
  inputRef: RefObject<HTMLInputElement | null>
  query: string
  setQuery: (query: string) => void
  isSearching: boolean
  isExiting: boolean
  setIsExiting: (v: boolean) => void
  setIsSearching: (v: boolean) => void
  hasResults: boolean
  results: CalendarEvent[]
  focusedIndex: number
  setFocusedIndex: Dispatch<SetStateAction<number>>
  setActiveEvent: Dispatch<SetStateAction<CalendarEvent | null>>
  onSelectEvent: (event: CalendarEvent) => void
  /** Turn the query into a new event (the command bar's first row). */
  onCreate: () => void
  className?: string
  /** Width classes for the resting input (the exit animation uses its own).
   * Kept apart from className so a caller's widths never fight the default's
   * breakpoint variant. */
  widthClassName?: string
  /** Classes for the Ctrl K hint, e.g. to hide it where the input collapses. */
  shortcutClassName?: string
  showShortcut?: boolean
}

export function SearchInput({
  inputRef,
  query,
  setQuery,
  isSearching,
  isExiting,
  setIsExiting,
  setIsSearching,
  hasResults,
  results,
  focusedIndex,
  setFocusedIndex,
  setActiveEvent,
  onSelectEvent,
  onCreate,
  className,
  widthClassName = "w-36 xs:w-56",
  shortcutClassName,
  showShortcut = true,
}: SearchInputProps) {
  // Row 0 is "Create"; search results follow from row 1.
  const rowCount = results.length + 1
  const [isFocused, setIsFocused] = useState(false)

  return (
    <div className="relative">
      <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground pointer-events-none" />
      {showShortcut && (
        <Kbd
          className={cn(
            "absolute right-1.5 top-1/2 -translate-y-1/2 transition-opacity duration-75",
            {
              "opacity-0": isFocused,
            },
            shortcutClassName,
          )}
        >
          Ctrl K
        </Kbd>
      )}
      <Input
        id={SEARCH_INPUT_EL_ID}
        tabIndex={-1}
        ref={inputRef}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setActiveEvent(null)
        }}
        placeholder="Search or create…"
        autoFocus={isSearching && !isExiting}
        onFocus={() => setIsFocused(true)}
        onBlur={() => setIsFocused(false)}
        data-filled={query.length > 0 || undefined}
        onKeyDown={(e) => {
          if ((e.key === "ArrowDown" || e.key === "ArrowUp") && hasResults) {
            e.preventDefault()
            setFocusedIndex((i) =>
              e.key === "ArrowDown" ? (i + 1) % rowCount : (i - 1 + rowCount) % rowCount,
            )
          }
          if (e.key === "Enter" && hasResults) {
            e.preventDefault()
            if (focusedIndex === 0) {
              onCreate()
              return
            }
            const event = results[focusedIndex - 1]
            if (event) onSelectEvent(event)
          }
        }}
        className={cn(
          "border-none text-sm bg-secondary shadow-button-border transition-[width] duration-200 ease-out pl-8",
          isExiting ? "w-10" : cn(widthClassName, "starting:w-10"),
          className,
        )}
        onTransitionEnd={() => {
          if (isExiting) {
            setIsExiting(false)
            setIsSearching(false)
          }
        }}
      />
    </div>
  )
}
