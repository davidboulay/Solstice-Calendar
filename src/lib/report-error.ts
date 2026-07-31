/**
 * Getting frontend failures into the log file.
 *
 * The Rust side already logs to a rotating file in the app's log directory; the
 * webview had no way in, so anything that went wrong in the UI existed only in a
 * console nobody can open in a packaged build. A crash left the window blank and
 * the log silent.
 */

/** Never let logging be the thing that breaks: the plugin is loaded lazily and
 * every failure is swallowed. */
async function toLogFile(line: string) {
  try {
    const { error } = await import("@tauri-apps/plugin-log")
    await error(line)
  } catch {
    // Not running under Tauri, or the plugin isn't permitted — console only.
  }
}

/** Report a frontend failure to the console and the log file. */
export function reportFrontendError(
  what: string,
  err: unknown,
  extra?: Record<string, string | undefined>,
) {
  const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  const stack = err instanceof Error ? err.stack : undefined
  const parts = [
    `frontend: ${what} — ${message}`,
    ...Object.entries(extra ?? {})
      .filter(([, v]) => !!v)
      .map(([k, v]) => `${k}: ${v}`),
    stack,
  ].filter(Boolean)

  console.error(`[${what}]`, err, extra ?? "")
  void toLogFile(parts.join("\n"))
}

/**
 * Catch what an error boundary structurally cannot: throws from event handlers,
 * timers and rejected promises. These don't blank the window, so there's no UI
 * to show — but they're exactly the failures that used to vanish without trace.
 *
 * Idempotent, so a second call (or a hot reload) doesn't double-report.
 */
let installed = false
export function installGlobalErrorReporting() {
  if (installed) return
  installed = true

  window.addEventListener("error", (e) => {
    // Resource load failures (a missing image) also fire this with no `error`.
    if (!e.error && !e.message) return
    reportFrontendError("uncaught error", e.error ?? e.message, {
      at: e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : undefined,
    })
  })

  window.addEventListener("unhandledrejection", (e) => {
    reportFrontendError("unhandled promise rejection", e.reason)
  })
}
