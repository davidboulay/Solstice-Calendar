/**
 * Runs one job at a time. A request made while a job is in flight is queued
 * (requests that arrive together collapse into one follow-up run) instead of
 * being dropped, and every caller's promise resolves only after a run that
 * started after its request has finished.
 *
 * The argument is a list (e.g. calendars allowed past the mass-delete guard).
 * Among queued requests the latest non-empty list wins, so a plain request
 * arriving after a confirmation can't wipe the confirmation's list.
 *
 * `job` should handle its own errors; if it throws anyway the error goes to
 * whoever started that run, queued callers still resolve, and the queue drains.
 */
export function createSerialRunner(job: (args: string[]) => Promise<void>) {
  let running = false
  let queued: { args: string[]; waiters: Array<() => void> } | null = null

  return async function request(args: string[] = []): Promise<void> {
    if (running) {
      return new Promise<void>((resolve) => {
        if (queued === null) {
          queued = { args, waiters: [resolve] }
        } else {
          if (args.length > 0) queued.args = args
          queued.waiters.push(resolve)
        }
      })
    }

    running = true
    let current = args
    let waiters: Array<() => void> = []
    let failed = false
    let firstError: unknown = undefined
    let first = true
    try {
      for (;;) {
        try {
          await job(current)
        } catch (e) {
          if (first) {
            failed = true
            firstError = e
          }
        } finally {
          for (const w of waiters) w()
        }
        first = false
        const next: { args: string[]; waiters: Array<() => void> } | null = queued
        queued = null
        if (next === null) break
        current = next.args
        waiters = next.waiters
      }
    } finally {
      running = false
    }
    if (failed) throw firstError
  }
}
