import React from "react"
import ReactDOM from "react-dom/client"

import { ErrorBoundary } from "@/components/ErrorBoundary"

import { CalendarStateProvider } from "@/contexts/CalendarStateContext"
import { PeopleOverlayProvider } from "@/contexts/PeopleOverlayContext"
import { SettingsProvider } from "@/contexts/SettingsContext"

import { preloadCalendarData, type Preload } from "@/lib/preload-data"
import { installGlobalErrorReporting } from "@/lib/report-error"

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

/** Suppress the webview's native context menu (Back / Reload / Inspect Element)
 * everywhere except editable fields, where the OS copy/paste menu is still
 * useful. Our custom (Radix) context menus open on their own and are
 * unaffected — they run before this document-level handler and don't rely on
 * the native menu. */
function suppressNativeContextMenu() {
  document.addEventListener("contextmenu", (e) => {
    const target = e.target as HTMLElement | null
    const editable =
      !!target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable ||
        !!target.closest("input, textarea, [contenteditable='true']"))
    if (!editable) e.preventDefault()
  })
}

/** Kill the webview's native drag-a-ghost behaviour outside editable fields.
 * The app's own event dragging is pointer-based, so any HTML5 dragstart (a
 * selected label, an image, a link) is an accident that lets UI elements be
 * "picked up" and dropped anywhere — including outside the grid. */
function suppressNativeDrag() {
  document.addEventListener("dragstart", (e) => {
    const target = e.target as HTMLElement | null
    const editable =
      !!target &&
      typeof target.closest === "function" &&
      !!target.closest("input, textarea, [contenteditable='true']")
    if (!editable) e.preventDefault()
  })
}

async function bootstrap() {
  installGlobalErrorReporting()
  suppressNativeContextMenu()
  suppressNativeDrag()

  const rootEl = document.getElementById("root")
  if (!rootEl) return null

  // The Meet overlay is a standalone, borderless window — render it directly,
  // skipping the calendar preload and providers it doesn't need.
  if (appWindow === "meet-overlay") {
    ReactDOM.createRoot(rootEl).render(
      <React.StrictMode>
        <ErrorBoundary label="meet overlay">
          <MeetOverlayWindow />
        </ErrorBoundary>
      </React.StrictMode>,
    )
    return
  }

  const preload = appWindow === "settings" ? {} : await preloadWithTimeout()

  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      {/* Outside the providers on purpose: a provider throwing (or a context
          guard firing) is precisely the case that used to blank the window. */}
      <ErrorBoundary label={appWindow === "settings" ? "settings window" : "main window"}>
        <SettingsProvider>
          <PeopleOverlayProvider>
            <CalendarStateProvider
              initialCalendars={preload.initialCalendars}
              initialDate={preload.initialDate}
            >
              {appWindow === "settings" ? <SettingsWindow /> : <AppWindow preload={preload} />}
            </CalendarStateProvider>
          </PeopleOverlayProvider>
        </SettingsProvider>
      </ErrorBoundary>
    </React.StrictMode>,
  )
}

// README screenshots: answer every RPC from a made-up week (src/demo). The
// flag is fixed at build time, so a real build drops this branch entirely.
if (import.meta.env.VITE_MOCK_BACKEND === "1") {
  void import("@/demo/mock-backend").then((m) => {
    m.installMockBackend()
    void bootstrap()
  })
} else {
  void bootstrap()
}
