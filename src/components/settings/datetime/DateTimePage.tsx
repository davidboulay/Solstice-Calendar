import { useEffect, useId, useMemo, useState } from "react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import type { TimeFormat } from "@/rpc/bindings"

import { MAX_EXTRA_TIMEZONES, useSettings } from "@/contexts/SettingsContext"

import { getLocalTzid, getZoneAbbr, getZoneCity } from "@/lib/event-time"

import { CloseIcon } from "@/icons/close"
import { PlusIcon } from "@/icons/plus"

export function DateTimePage() {
  return (
    <div className="flex flex-col gap-6">
      <TimeFormatSection />
      <TimeZonesSection />
    </div>
  )
}

const TimeFormatSection = () => {
  const { timeFormat, setTimeFormat } = useSettings()

  return (
    <div className="flex flex-col gap-2 w-[300px]">
      <label className="text-sm">Time format</label>
      <Select value={timeFormat} onValueChange={(v) => setTimeFormat(v as TimeFormat)}>
        <SelectTrigger className="w-full" ghost={false}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="24h">24h</SelectItem>
          <SelectItem value="12h">12h</SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}

function allTimezones(): string[] {
  try {
    // Intl.supportedValuesOf is widely available; guard for older runtimes.
    const fn = (Intl as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf
    return fn ? fn("timeZone") : []
  } catch {
    return []
  }
}

const TimeZonesSection = () => {
  const { extraTimezones, setExtraTimezones } = useSettings()
  const [open, setOpen] = useState(false)

  const options = useMemo(
    () => allTimezones().filter((tz) => !extraTimezones.includes(tz)),
    [extraTimezones],
  )
  const atMax = extraTimezones.length >= MAX_EXTRA_TIMEZONES

  return (
    <div className="flex flex-col gap-2 w-[400px]">
      <label className="text-sm">Time zones</label>
      <p className="text-xs text-muted-foreground">
        Show up to {MAX_EXTRA_TIMEZONES} extra zones in the week view and event details. Every zone
        — including your own — can carry a custom name: type it in the <b>Label</b> field (up to 5
        characters, e.g. “PARIS” instead of “GMT+2”).
      </p>

      <div className="flex flex-col gap-1.5 mt-1">
        {/* Column caption making the editable label field discoverable. */}
        <div className="flex items-center gap-2 px-2">
          <span className="flex-1" />
          <span className="w-16 shrink-0 text-center text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
            Label
          </span>
          <span className="w-4 shrink-0" />
        </div>
        {/* The automatic local zone — always shown, labelable, not removable. */}
        <TimezoneRow tz={getLocalTzid()} local />
        {extraTimezones.map((tz) => (
          <TimezoneRow
            key={tz}
            tz={tz}
            onRemove={() => void setExtraTimezones(extraTimezones.filter((z) => z !== tz))}
          />
        ))}
      </div>

      {!atMax && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button variant="secondary" className="w-fit gap-1.5">
              <PlusIcon className="size-4" />
              Add time zone
            </Button>
          </PopoverTrigger>
          <PopoverContent
            className="p-0 w-[360px] max-h-[var(--radix-popover-content-available-height)] overflow-hidden"
            align="start"
          >
            <Command>
              <CommandInput placeholder="Search time zone…" />
              {/* Cap the list to the space the popover actually has (minus the
                  input) so it scrolls inside the window instead of overflowing. */}
              <CommandList className="max-h-[min(300px,calc(var(--radix-popover-content-available-height)-3rem))]">
                <CommandEmpty>No time zone found.</CommandEmpty>
                {options.map((tz) => (
                  <CommandItem
                    key={tz}
                    value={tz}
                    onSelect={() => {
                      void setExtraTimezones([...extraTimezones, tz])
                      setOpen(false)
                    }}
                  >
                    <span className="truncate">
                      {getZoneCity(tz)}
                      <span className="text-muted-foreground"> · {tz}</span>
                    </span>
                  </CommandItem>
                ))}
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      )}
    </div>
  )
}

const TimezoneRow = ({
  tz,
  local = false,
  onRemove,
}: {
  tz: string
  /** The automatic local zone: labelable like the others, but not removable. */
  local?: boolean
  onRemove?: () => void
}) => {
  // A short custom label (max 5 chars) overrides the default acronym everywhere
  // the zone is shown; empty falls back to the acronym (shown as the placeholder).
  const { timezoneLabels, setTimezoneLabel } = useSettings()
  const [label, setLabel] = useState(timezoneLabels[tz] ?? "")

  const commit = () => {
    const next = label.trim()
    if (next !== (timezoneLabels[tz] ?? "")) void setTimezoneLabel(tz, next)
  }

  return (
    <div className="flex items-center gap-2 rounded-md px-2 py-1.5 shadow-input-border">
      <span className="flex-1 truncate text-sm" title={tz}>
        {getZoneCity(tz)}
        {local && <span className="text-muted-foreground text-xs"> · automatic</span>}
      </span>
      <Input
        value={label}
        maxLength={5}
        placeholder={getZoneAbbr(tz)}
        title={`Custom name for this zone (e.g. PARIS) — shown everywhere instead of ${getZoneAbbr(tz)}`}
        onChange={(e) => setLabel(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit()
        }}
        className="w-16 shrink-0 text-center text-xs"
        ghost={false}
      />
      {onRemove ? (
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground cursor-default shrink-0"
          title="Remove"
          onClick={onRemove}
        >
          <CloseIcon className="size-4" />
        </button>
      ) : (
        <span className="w-4 shrink-0" />
      )}
    </div>
  )
}
