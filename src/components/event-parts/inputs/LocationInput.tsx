import { useEffect, useRef, useState } from "react"

import { Command, CommandGroup, CommandItem, CommandList } from "@/components/ui/command"
import { InputGroup, InputGroupAddon, InputGroupTextarea } from "@/components/ui/input-group"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"

import { searchPlacesActiveSource } from "@/lib/cal-source"
import { cn } from "@/lib/utils"

import { PushpinIcon } from "@/icons/pushpin"
import { RoomIcon } from "@/icons/room"

export type RoomOption = { email: string; name: string }

export const LocationInput = ({
  value,
  onChange,
  onClose,
  readOnly,
  roomOptions,
  onSelectRoom,
  searchOnly,
}: {
  value?: string | null
  onChange: (location: string) => void
  onClose?: () => void
  readOnly?: boolean
  /** Bookable rooms (the user's resource calendars) offered as you type. */
  roomOptions?: RoomOption[]
  /** Add the chosen room to the event (as a resource attendee). */
  onSelectRoom?: (room: RoomOption) => void
  /** Pure search box (bound to its own query, not `value`) — used to add more
   * rooms/locations when a booked room already stands in for the location. */
  searchOnly?: boolean
}) => {
  const [query, setQuery] = useState("")
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLDivElement>(null)

  // Rooms match from the first letter (a short, closed set); places need ≥3.
  const q = query.trim().toLowerCase()
  const roomMatches =
    onSelectRoom && q
      ? (roomOptions ?? []).filter((r) => r.name.toLowerCase().includes(q)).slice(0, 6)
      : []

  // Debounced OpenStreetMap place search (keyless, backend) — only ≥3 chars, so
  // short queries surface rooms alone without noisy place hits.
  useEffect(() => {
    if (q.length < 3) {
      setSuggestions([])
      return
    }
    let cancelled = false
    const timer = setTimeout(() => {
      searchPlacesActiveSource(q)
        .then((results) => {
          if (!cancelled) setSuggestions(results)
        })
        .catch(() => {})
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [q])

  const inputGroup = (
    <InputGroup
      ref={anchorRef}
      className={cn(readOnly && "hover:border-transparent! focus-within:bg-transparent!")}
    >
      <InputGroupAddon>
        <PushpinIcon />
      </InputGroupAddon>
      <InputGroupTextarea
        placeholder={searchOnly ? "Add a room or location" : "Location"}
        // A location is sometimes a 200-character meeting URL (Google puts Zoom
        // links here). Wrapping one over six lines pushed everything else off
        // the panel, so it stays on one line, ellipsised, with the full value in
        // the tooltip — and scrolls sideways while being edited.
        rows={1}
        title={value ?? undefined}
        wrap="off"
        // Search boxes track their own query; a normal field mirrors the value.
        value={searchOnly ? query : (value ?? "")}
        readOnly={readOnly}
        className={cn(
          "hover:border-transparent! focus:bg-transparent! pl-2",
          "resize-none overflow-x-auto overflow-y-hidden whitespace-pre text-ellipsis",
        )}
        onChange={(e) => {
          setQuery(e.target.value)
          if (!searchOnly) onChange(e.target.value)
          setOpen(true)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && open) {
            e.preventDefault()
            setOpen(false)
            return
          }
          if (e.key === "Enter") {
            e.preventDefault()
            setOpen(false)
            onClose?.()
          }
        }}
      />
    </InputGroup>
  )

  if (readOnly) return inputGroup

  const hasContent = roomMatches.length > 0 || suggestions.length > 0

  return (
    <Popover open={open && hasContent} onOpenChange={setOpen}>
      <PopoverAnchor asChild>{inputGroup}</PopoverAnchor>
      <PopoverContent
        className="p-0 w-(--radix-popover-trigger-width)"
        align="start"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={(e) => {
          if (anchorRef.current?.contains(e.target as Node)) e.preventDefault()
        }}
      >
        <Command shouldFilter={false}>
          <CommandList>
            {roomMatches.length > 0 && (
              <CommandGroup heading="Rooms">
                {roomMatches.map((room) => (
                  <CommandItem
                    key={room.email}
                    value={`room:${room.email}`}
                    onSelect={() => {
                      onSelectRoom?.(room)
                      setQuery("")
                      setSuggestions([])
                      setOpen(false)
                    }}
                  >
                    <RoomIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="truncate text-sm">{room.name}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
            {suggestions.length > 0 && (
              <CommandGroup heading={roomMatches.length > 0 ? "Places" : undefined}>
                {suggestions.map((place) => (
                  <CommandItem
                    key={place}
                    value={place}
                    onSelect={() => {
                      onChange(place)
                      setQuery(searchOnly ? "" : place)
                      setSuggestions([])
                      setOpen(false)
                    }}
                  >
                    <span className="truncate text-sm">{place}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
