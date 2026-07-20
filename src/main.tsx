import React from "react"
import ReactDOM from "react-dom/client"

import { CalendarStateProvider } from "@/contexts/CalendarStateContext"
import { SettingsProvider } from "@/contexts/SettingsContext"

import { preloadCalendarData, type Preload } from "@/lib/preload-data"

import { AppWindow } from "@/windows/AppWindow"
import { MeetOverlayWindow } from "@/windows/MeetOverlayWindow"
import { SettingsWindow } from "@/windows/SettingsWindow"

const params = new URLSearchParams(window.location.search)
const appWindow = params.get("appWindow")

/** Never let the first paint wait forever on preload: if the initial data fetch
 * stalls (a slow/stuck backend RPC), render with empty data after a short
 * timeout and let the contexts lazy-load. A blank window is worse than a
 * momentarily-empty one. */
async function preloadWithTimeout(): Promise<Preload> {
  const timeout = new Promise<Preload>((resolve) => setTimeout(() => resolve({}), 4000))
  try {
    return await Promise.race([preloadCalendarData(), timeout])
  } catch {
    return {}
  }
}

async function bootstrap() {
  const rootEl = document.getElementById("root")
  if (!rootEl) return null

  // The Meet overlay is a standalone, borderless window — render it directly,
  // skipping the calendar preload and providers it doesn't need.
  if (appWindow === "meet-overlay") {
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <MeetOverlayWindow />
      </React.StrictMode>,
    )
    return
  }

  const preload = appWindow === "settings" ? {} : await preloadWithTimeout()

  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <SettingsProvider>
        <CalendarStateProvider
          initialCalendars={preload.initialCalendars}
          initialDate={preload.initialDate}
        >
          {appWindow === "settings" ? <SettingsWindow /> : <AppWindow preload={preload} />}
        </CalendarStateProvider>
      </SettingsProvider>
    </React.StrictMode>,
  )
}

void bootstrap()
