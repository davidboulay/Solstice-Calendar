// Weather via Open-Meteo (https://open-meteo.com) — free, no API key required,
// CORS-enabled. Location is auto-detected from the user's IP (ipwho.is, with
// geojs.io and ipapi.co as fallbacks, then the system time zone's city) unless they set a manual location (city
// name or "lat,lon") in settings.

export type DailyWeather = {
  dateKey: string // "YYYY-MM-DD", matches formatDateKey()
  tempMax: number
  tempMin: number
  code: number // WMO weather code
}

/** Temperature unit for the forecast. Defaults to Celsius (Open-Meteo's default). */
export type WeatherUnit = "celsius" | "fahrenheit"

export type Located = {
  lat: number
  lon: number
  /** Human-readable label including country, e.g. "Paris, France". */
  label: string
  /** "auto" (IP) or "manual" (geocoded / coordinates). */
  source: "auto" | "manual"
}

function joinParts(...parts: (string | null | undefined)[]): string {
  return parts.filter((p): p is string => !!p && p.trim().length > 0).join(", ")
}

// Resolve the forecast location. With a manual value, accept "lat,lon" or a
// city name (geocoded via Open-Meteo); otherwise geolocate from the IP. The
// returned `label` always includes the country when known, so the user can
// confirm we matched the right city (e.g. Paris, France vs Paris, US).
export async function resolveWeatherLocation(manual: string): Promise<Located | null> {
  const q = manual.trim()
  if (q) {
    const coords = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/)
    if (coords) {
      return { lat: Number(coords[1]), lon: Number(coords[2]), label: q, source: "manual" }
    }
    return geocodeCity(q, "manual")
  }

  // No manual location — geolocate from IP. All providers are keyless and
  // CORS-enabled; tried in order because their free tiers rate-limit per IP
  // (ipapi.co in particular 429s after ~1k requests/day).
  for (const locate of IP_GEO_PROVIDERS) {
    try {
      const located = await locate()
      if (located) return located
    } catch {
      // try the next provider
    }
  }

  // Every IP service failed. They are on most ad/tracker blocklists (Pi-hole,
  // AdGuard and the like answer 0.0.0.0 for them), so fall back to the city of
  // the system time zone, e.g. Europe/Paris → Paris: close enough for a
  // forecast, and the geocoder is Open-Meteo's own, which blocklists leave alone.
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? ""
  const city = tz.includes("/") ? tz.split("/").pop()?.replaceAll("_", " ") : undefined
  return city ? geocodeCity(city, "auto") : null
}

/** A city name to coordinates via Open-Meteo's geocoder. */
async function geocodeCity(name: string, source: Located["source"]): Promise<Located | null> {
  try {
    const r = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=1`,
    )
    const j = await r.json()
    const hit = j?.results?.[0]
    if (hit) {
      return {
        lat: hit.latitude,
        lon: hit.longitude,
        label: joinParts(hit.name, hit.admin1, hit.country),
        source,
      }
    }
  } catch {
    // no match, or offline
  }
  return null
}

const IP_GEO_PROVIDERS: Array<() => Promise<Located | null>> = [
  async () => {
    const j = await (await fetch("https://ipwho.is/")).json()
    if (j?.success === false || typeof j?.latitude !== "number") return null
    return {
      lat: j.latitude,
      lon: j.longitude,
      label: joinParts(j.city, j.region, j.country),
      source: "auto",
    }
  },
  async () => {
    // geojs returns coordinates as strings.
    const j = await (await fetch("https://get.geojs.io/v1/ip/geo.json")).json()
    const lat = Number(j?.latitude)
    const lon = Number(j?.longitude)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
    return { lat, lon, label: joinParts(j.city, j.region, j.country), source: "auto" }
  },
  async () => {
    const j = await (await fetch("https://ipapi.co/json/")).json()
    if (typeof j?.latitude !== "number" || typeof j?.longitude !== "number") return null
    return {
      lat: j.latitude,
      lon: j.longitude,
      label: joinParts(j.city, j.region, j.country_name),
      source: "auto",
    }
  },
]

async function fetchForecast(lat: number, lon: number, unit: WeatherUnit): Promise<DailyWeather[]> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=16` +
    // The last 7 days too, so the days just behind you keep their weather.
    `&past_days=7` +
    (unit === "fahrenheit" ? "&temperature_unit=fahrenheit" : "")
  const r = await fetch(url)
  const j = await r.json()
  const d = j?.daily
  if (!Array.isArray(d?.time)) return []
  // The tail of the 16-day window can come back as nulls; drop those days so
  // the UI hides them instead of rendering a bogus 0°.
  return d.time.flatMap((t: string, i: number) => {
    const max = d.temperature_2m_max[i]
    const min = d.temperature_2m_min[i]
    const code = d.weather_code[i]
    if (typeof max !== "number" || typeof min !== "number" || typeof code !== "number") return []
    return [{ dateKey: t, tempMax: Math.round(max), tempMin: Math.round(min), code }]
  })
}

export type Forecast = {
  days: DailyWeather[]
  /** The resolved location (with coordinates), so callers can deep-link to a
   * weather site for the right place. Null when resolution failed. */
  location: Located | null
}

// Cache the forecast briefly so view switches / remounts don't refetch (and to
// stay well under ipapi.co's free limit). Keyed by the manual-location string.
let cache: { key: string; ts: number; data: Forecast } | null = null
const CACHE_MS = 30 * 60 * 1000

export function clearWeatherCache() {
  cache = null
}

export async function getForecast(
  manualLocation: string,
  unit: WeatherUnit = "celsius",
): Promise<Forecast> {
  // Key by location AND unit so toggling C/F refetches in the right unit.
  const key = `${unit}:${manualLocation.trim()}`
  const now = Date.now()
  if (cache && cache.key === key && now - cache.ts < CACHE_MS) return cache.data

  const loc = await resolveWeatherLocation(manualLocation.trim())
  if (!loc) return { days: [], location: null }
  const days = await fetchForecast(loc.lat, loc.lon, unit)
  const data: Forecast = { days, location: loc }
  cache = { key, ts: now, data }
  return data
}

/** A deep link to a normal weather site (weather.com) for the given place,
 * using coordinates so it resolves anywhere in the world. The `unit` query
 * param forces the temperature unit (m = metric/°C, e = imperial/°F) so the
 * site matches the app's setting instead of the browser locale's default. */
export function weatherSiteUrl(location: Located | null, unit: WeatherUnit = "celsius"): string {
  const u = unit === "fahrenheit" ? "e" : "m"
  if (location) {
    return `https://weather.com/weather/today/l/${location.lat},${location.lon}?unit=${u}`
  }
  return `https://weather.com?unit=${u}`
}

// WMO weather code → emoji + label. See Open-Meteo docs for the code table.
export function weatherCodeToEmoji(code: number): string {
  if (code === 0) return "☀️"
  if (code === 1 || code === 2) return "⛅"
  if (code === 3) return "☁️"
  if (code === 45 || code === 48) return "🌫️"
  if (code >= 51 && code <= 57) return "🌦️"
  if (code >= 61 && code <= 67) return "🌧️"
  if (code >= 71 && code <= 77) return "🌨️"
  if (code >= 80 && code <= 82) return "🌦️"
  if (code === 85 || code === 86) return "🌨️"
  if (code >= 95) return "⛈️"
  return "☁️"
}

export function weatherCodeToLabel(code: number): string {
  if (code === 0) return "Clear sky"
  if (code === 1) return "Mainly clear"
  if (code === 2) return "Partly cloudy"
  if (code === 3) return "Overcast"
  if (code === 45 || code === 48) return "Fog"
  if (code >= 51 && code <= 57) return "Drizzle"
  if (code >= 61 && code <= 67) return "Rain"
  if (code >= 71 && code <= 77) return "Snow"
  if (code >= 80 && code <= 82) return "Rain showers"
  if (code === 85 || code === 86) return "Snow showers"
  if (code >= 95) return "Thunderstorm"
  return "Cloudy"
}
