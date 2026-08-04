import { useEffect, useState } from "react"

import { useSettings } from "@/contexts/SettingsContext"

import { getLocalTzid, getZoneAbbr } from "@/lib/event-time"
import { sunPhase } from "@/lib/sun-phase"
import { cn } from "@/lib/utils"

import { MoonIcon } from "@/icons/moon"
import { SunIcon } from "@/icons/sun"

// A compact list of the configured time zones with their current local time,
// shown under the mini-calendar. Only rendered when the user has added extra
// zones (otherwise it's just a redundant local clock).
export function TimezoneClock() {
  const { extraTimezones, timeFormat, timezoneLabels } = useSettings()
  const [now, setNow] = useState(() => new Date())

  // Tick often enough to catch the minute rollover without busy-waiting.
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(id)
  }, [])

  if (extraTimezones.length === 0) return null

  const zones = [getLocalTzid(), ...extraTimezones]

  const format = (tz: string) =>
    new Intl.DateTimeFormat("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: timeFormat === "12h" ? "h12" : "h23",
      timeZone: tz,
    }).format(now)

  return (
    <div className="px-5 py-3 flex flex-col gap-1 border-b border-divider">
      {zones.map((tz) => (
        <div key={tz} className="flex items-baseline justify-between gap-2">
          <span
            className="text-[11px] tracking-[0.06em] uppercase text-muted-foreground shrink-0"
            title={tz}
          >
            {timezoneLabels[tz] || getZoneAbbr(tz, now)}
          </span>
          <span className="flex items-baseline gap-1.5 shrink-0">
            {/* Whether their day is under way, at a glance — worth more than the
                clock itself when you're deciding whether to call someone. */}
            <DayNightIcon tz={tz} now={now} />
            <span className="text-[11px] font-semibold numerical">{format(tz)}</span>
          </span>
        </div>
      ))}
    </div>
  )
}

/** Sun or moon for the zone's current hour. Approximate — see lib/sun-phase. */
function DayNightIcon({ tz, now }: { tz: string; now: Date }) {
  const phase = sunPhase(tz, now)
  const Icon = phase === "day" ? SunIcon : MoonIcon
  return (
    <Icon
      className={cn(
        "size-3 shrink-0 translate-y-px",
        phase === "day" ? "text-warning" : "text-muted-foreground",
      )}
      aria-label={phase === "day" ? "Daytime" : "Night-time"}
    />
  )
}
