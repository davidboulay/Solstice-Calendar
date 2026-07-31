import { Component, type ErrorInfo, type ReactNode } from "react"

import { reportFrontendError } from "@/lib/report-error"

/**
 * Last line of defence against a white window.
 *
 * A throw during render unmounts the whole tree, and with nothing above it that
 * leaves a blank window with no way back — which is what a `useContext` guard
 * firing after a hot reload looked like: no message, no reload, nothing in the
 * log file. This catches it, says so, and offers a reload.
 *
 * Deliberately dependency-free below React: the fallback must not need the
 * providers or hooks that may be the very thing that threw, so it styles itself
 * from CSS custom properties and reloads with `location.reload()`.
 *
 * Still a class component because that is the only thing React lets you build a
 * boundary from.
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; label?: string },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Into the log file as well as the console: in a packaged build the console
    // is nowhere to be seen, so a crash otherwise leaves no trace at all.
    reportFrontendError(`render crash${this.props.label ? ` in ${this.props.label}` : ""}`, error, {
      componentStack: info.componentStack ?? undefined,
    })
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children

    const details = [error.name && `${error.name}: ${error.message}`, error.stack]
      .filter(Boolean)
      .join("\n\n")

    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-4 bg-background p-8 text-foreground">
        <div className="flex max-w-lg flex-col gap-2">
          <h1 className="text-lg font-semibold">Solstice hit an error</h1>
          <p className="text-sm text-muted-foreground">
            The window couldn't finish drawing. Reloading usually clears it — your calendars and
            events are untouched, they live on the server and in the local database.
          </p>
        </div>

        <pre className="max-h-48 max-w-lg overflow-auto rounded-md border border-divider bg-surface-track p-3 text-[11px] leading-snug select-text">
          {details || "No error details available."}
        </pre>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="h-8 cursor-pointer rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground"
          >
            Reload
          </button>
          <button
            type="button"
            onClick={() => void navigator.clipboard.writeText(details)}
            className="h-8 cursor-pointer rounded-md border border-border-button px-3 text-sm"
          >
            Copy details
          </button>
        </div>
      </div>
    )
  }
}
