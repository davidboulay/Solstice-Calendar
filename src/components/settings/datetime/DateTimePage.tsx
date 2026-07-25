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

import type { WeatherUnit } from "@/contexts/SettingsContext"
import { MAX_EXTRA_TIMEZONES, useSettings } from "@/contexts/SettingsContext"

import { getLocalTzid, getZoneAbbr, getZoneCity } from "@/lib/event-time"
import { clearWeatherCache, resolveWeatherLocation } from "@/lib/weather"

import { CloseIcon } from "@/icons/close"
import { PlusIcon } from "@/icons/plus"

export function DateTimePage() {
  return (
    <div className="flex flex-col gap-6">
      <TimeFormatSection />
      <TimeZonesSection />
      <WeatherSection />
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

type WeatherStatus =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "ok"; label: string; source: "auto" | "manual" }
  | { state: "error" }

const WeatherSection = () => {
  const {
    weatherEnabled,
    setWeatherEnabled,
    weatherLocation,
    setWeatherLocation,
    weatherAutoLocation,
    setWeatherAutoLocation,
    weatherUnit,
    setWeatherUnit,
  } = useSettings()
  const [location, setLocation] = useState(weatherLocation)
  const [status, setStatus] = useState<WeatherStatus>({ state: "idle" })
  const id = useId()

  // Resolve the effective location (auto → IP; manual → typed value) and report
  // what we matched, so the user can confirm e.g. "Paris, France" not Paris, US.
  const resolve = async (auto: boolean, manual: string) => {
    clearWeatherCache()
    setStatus({ state: "loading" })
    const resolved = await resolveWeatherLocation(auto ? "" : manual.trim())
    setStatus(
      resolved
        ? { state: "ok", label: resolved.label, source: resolved.source }
        : { state: "error" },
    )
  }

  const updateManual = async () => {
    const next = location.trim()
    if (next !== weatherLocation) await setWeatherLocation(next)
    await resolve(false, next)
  }

  const changeMode = async (auto: boolean) => {
    await setWeatherAutoLocation(auto)
    await resolve(auto, location)
  }

  // Refresh the shown location on open and whenever the mode flips.
  useEffect(() => {
    if (weatherEnabled) void resolve(weatherAutoLocation, weatherLocation)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weatherEnabled, weatherAutoLocation])

  return (
    <div className="flex flex-col gap-2 w-[400px]">
      <div className="flex items-center gap-3">
        <Checkbox
          id={id}
          checked={weatherEnabled}
          onCheckedChange={(checked) => void setWeatherEnabled(checked === true)}
          className="cursor-pointer"
        />
        <Label htmlFor={id} className="cursor-pointer text-sm">
          Show weather in the week view
        </Label>
      </div>
      <p className="text-xs text-muted-foreground pl-7">
        Forecast from Open-Meteo (no account needed).
      </p>
      {weatherEnabled && (
        <div className="flex flex-col gap-3 pl-7">
          <div className="flex flex-col gap-1.5">
            <label className="text-sm">Location</label>
            <Select
              value={weatherAutoLocation ? "auto" : "manual"}
              onValueChange={(v) => void changeMode(v === "auto")}
            >
              <SelectTrigger className="w-full" ghost={false}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">Auto-detect (follows you when travelling)</SelectItem>
                <SelectItem value="manual">Manual</SelectItem>
              </SelectContent>
            </Select>

            {!weatherAutoLocation && (
              <div className="flex gap-2">
                <Input
                  value={location}
                  ghost={false}
                  placeholder="City or lat,lon (e.g. Paris or 48.85,2.35)"
                  className="flex-1"
                  onChange={(e) => setLocation(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void updateManual()
                  }}
                />
                <Button
                  variant="secondary"
                  disabled={status.state === "loading"}
                  onClick={() => void updateManual()}
                >
                  {status.state === "loading" ? "Checking…" : "Update"}
                </Button>
              </div>
            )}

            <WeatherStatusLine status={status} auto={weatherAutoLocation} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-sm">Temperature unit</label>
            <Select
              value={weatherUnit}
              onValueChange={(v) => void setWeatherUnit(v as WeatherUnit)}
            >
              <SelectTrigger className="w-full" ghost={false}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="celsius">Celsius (°C)</SelectItem>
                <SelectItem value="fahrenheit">Fahrenheit (°F)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      )}
    </div>
  )
}

const WeatherStatusLine = ({ status, auto }: { status: WeatherStatus; auto: boolean }) => {
  if (status.state === "idle") return null
  if (status.state === "loading") {
    return (
      <span className="text-xs text-muted-foreground">
        {auto ? "Detecting your location…" : "Checking location…"}
      </span>
    )
  }
  if (status.state === "error") {
    return (
      <span className="text-xs text-error">
        {auto
          ? "Couldn't detect your location automatically — switch to Manual and enter a city."
          : 'Couldn\'t find that location — try a different city or use "lat,lon".'}
      </span>
    )
  }
  return (
    <span className="text-xs text-muted-foreground">
      📍 {status.label}
      {status.source === "auto" && " · auto-detected, refreshes hourly"}
    </span>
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
        Label your own zone, and show up to {MAX_EXTRA_TIMEZONES} extra zones in the week view and
        event details — each with a custom label if you like.
      </p>

      <div className="flex flex-col gap-1.5 mt-1">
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
