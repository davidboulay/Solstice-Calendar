import { useEffect, useId, useState } from "react"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import type { WeatherUnit } from "@/contexts/SettingsContext"
import { useSettings } from "@/contexts/SettingsContext"

import { clearWeatherCache, resolveWeatherLocation } from "@/lib/weather"

type WeatherStatus =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "ok"; label: string; source: "auto" | "manual" }
  | { state: "error" }

export function WeatherPage() {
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
