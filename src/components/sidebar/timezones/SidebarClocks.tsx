import { useEffect, useState } from "react"

import { useSettings } from "@/contexts/SettingsContext"

import { getLocalTzid, getZoneAbbr } from "@/lib/event-time"
import { sunPhase } from "@/lib/sun-phase"
import { cn } from "@/lib/utils"

import { MoonIcon } from "@/icons/moon"
import { SunIcon } from "@/icons/sun"

/** "Europe/Paris" → "Paris", "America/Argentina/Buenos_Aires" → "Buenos Aires". */
function cityName(tzid: string): string {
  const last = tzid.split("/").pop() ?? tzid
  return last.replace(/_/g, " ")
}

/**
 * Clocks under the month, as Google Calendar shows them: your own zone first,
 * then the extra zones from Settings, each with a day/night mark. With no
 * extra zones it still shows your own, so the sidebar always tells the time.
 */
export function SidebarClocks() {
  const { extraTimezones, timeFormat, timezoneLabels } = useSettings()
  const [now, setNow] = useState(() => new Date())

  // Tick often enough to catch the minute rollover without busy-waiting.
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(id)
  }, [])

  const local = getLocalTzid()
  const zones = [local, ...extraTimezones.filter((tz) => tz !== local)]

  const format = (tz: string) =>
    new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
      hourCycle: timeFormat === "12h" ? "h12" : "h23",
      timeZone: tz,
    }).format(now)

  return (
    <section aria-label="Time zones" className="flex flex-col gap-1.5 px-5">
      {zones.map((tz) => {
        const phase = sunPhase(tz, now)
        const Icon = phase === "day" ? SunIcon : MoonIcon
        return (
          <div key={tz} className="flex items-center gap-2 text-[13px]" title={tz}>
            <span className="min-w-0 grow truncate">
              {timezoneLabels[tz] || cityName(tz)}
              <span className="pl-1.5 text-xs text-muted-foreground">{getZoneAbbr(tz, now)}</span>
            </span>
            <span className="numerical font-medium">{format(tz)}</span>
            {/* Filled and in color, like Google Calendar's clocks: an amber
                sun by day, a periwinkle moon by night. Both read on Day and
                Night. */}
            <Icon
              className={cn(
                "size-3.5 shrink-0 fill-current",
                phase === "day" ? "text-[#f2a516]" : "text-[#7a8cf0]",
              )}
              aria-label={phase === "day" ? "Daytime" : "Night-time"}
            />
          </div>
        )
      })}
    </section>
  )
}
