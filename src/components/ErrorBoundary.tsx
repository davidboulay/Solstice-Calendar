import { Component, type ErrorInfo, type ReactNode } from "react"

import { HEALTHY_AFTER_MS, markHealthy, noteCrash, resetStoredPreferences } from "@/lib/crash-loop"
import { reportFrontendError } from "@/lib/report-error"

/**
 * Last line of defence against a white window.
 *
 * A throw during render unmounts the whole tree, and with nothing above it that
 * leaves a blank window with no way back — which is what a `useContext` guard
 * firing after a hot reload looked like: no message, no reload, nothing in the
 * log file. This catches it, says so, and offers a way out.
 *
 * The way out escalates, because "Reload" alone is useless against a
 * deterministic crash: reloading re-runs the same render and lands you right
 * back here. So the first crash offers Try again / Reload, and a second one in
 * quick succession admits that didn't work and offers a full restart, then
 * clearing the stored preferences that might be the cause.
 *
 * Deliberately dependency-free below React: the fallback must not need the
 * providers or hooks that may be the very thing that threw, so it styles itself
 * from CSS custom properties and imports the restart path lazily, at click time.
 *
 * Still a class component because that is the only thing React lets you build a
 * boundary from.
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; label?: string },
  { error: Error | null; crashes: number }
> {
  state: { error: Error | null; crashes: number } = { error: null, crashes: 0 }
  private healthyTimer: ReturnType<typeof setTimeout> | null = null

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidMount() {
    this.armHealthyTimer()
  }

  componentWillUnmount() {
    if (this.healthyTimer) clearTimeout(this.healthyTimer)
  }

  /** Once the app has rendered for a while without throwing, the crash history
   * is stale — otherwise an unrelated crash next week would present itself as a
   * loop. Not armed while the fallback is showing: that is not the app working. */
  private armHealthyTimer() {
    if (this.healthyTimer) clearTimeout(this.healthyTimer)
    if (this.state.error) return
    this.healthyTimer = setTimeout(markHealthy, HEALTHY_AFTER_MS)
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (this.healthyTimer) clearTimeout(this.healthyTimer)
    this.setState({ crashes: noteCrash() })
    // Into the log file as well as the console: in a packaged build the console
    // is nowhere to be seen, so a crash otherwise leaves no trace at all.
    reportFrontendError(`render crash${this.props.label ? ` in ${this.props.label}` : ""}`, error, {
      componentStack: info.componentStack ?? undefined,
    })
  }

  private tryAgain = () => {
    this.setState({ error: null }, () => this.armHealthyTimer())
  }

  private restart = () => {
    // Lazy: a broken rpc module must not stop this screen from rendering.
    void import("@/lib/updates").then((m) => m.restartApp())
  }

  private resetPreferences = () => {
    resetStoredPreferences()
    window.location.reload()
  }

  render() {
    const { error, crashes } = this.state
    if (!error) return this.props.children

    const details = [error.name && `${error.name}: ${error.message}`, error.stack]
      .filter(Boolean)
      .join("\n\n")
    const looping = crashes >= 2

    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-background p-8 text-foreground">
        <div className="flex max-w-lg flex-col gap-2">
          <h1 className="text-lg font-semibold">
            {looping ? "Solstice keeps hitting the same error" : "Solstice hit an error"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {looping
              ? "Reloading didn't clear it, so something it loads at startup is causing it. A full restart is the next thing to try. Your calendars and events are safe either way — they live on the server and in the local database."
              : "The window couldn't finish drawing. Reloading usually clears it — your calendars and events are untouched, they live on the server and in the local database."}
          </p>
        </div>

        <pre className="max-h-48 max-w-lg overflow-auto rounded-md border border-divider bg-surface-track p-3 text-[11px] leading-snug select-text">
          {details || "No error details available."}
        </pre>

        <div className="flex flex-wrap items-center justify-center gap-2">
          {looping ? (
            <button
              type="button"
              onClick={this.restart}
              className="h-8 cursor-pointer rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground"
            >
              Restart Solstice
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={this.tryAgain}
                className="h-8 cursor-pointer rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="h-8 cursor-pointer rounded-md border border-border-button px-3 text-sm"
              >
                Reload
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void navigator.clipboard.writeText(details)}
            className="h-8 cursor-pointer rounded-md border border-border-button px-3 text-sm"
          >
            Copy details
          </button>
        </div>

        {looping && (
          <div className="flex max-w-lg flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={this.resetPreferences}
              className="h-8 cursor-pointer rounded-md border border-border-button px-3 text-sm text-destructive"
            >
              Reset preferences and reload
            </button>
            <p className="text-center text-xs text-muted-foreground">
              Last resort: clears the preferences stored in this window — extra time zones, weather,
              reminder and refresh settings. Calendars, events and accounts are not touched.
            </p>
          </div>
        )}
      </div>
    )
  }
}
