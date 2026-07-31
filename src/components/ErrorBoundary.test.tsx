// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ErrorBoundary } from "./ErrorBoundary"

const Boom = ({ message = "kaboom" }: { message?: string }) => {
  throw new Error(message)
}

describe("ErrorBoundary", () => {
  beforeEach(() => {
    // React logs caught errors to console.error; keep the test output readable.
    vi.spyOn(console, "error").mockImplementation(() => {})
  })
  afterEach(() => {
    // Vitest isn't running with globals, so testing-library's automatic
    // cleanup never registers — without this, each render stacks up and the
    // queries below find several matches.
    cleanup()
    vi.restoreAllMocks()
  })

  it("shows its children when nothing is wrong", () => {
    render(
      <ErrorBoundary>
        <p>the calendar</p>
      </ErrorBoundary>,
    )
    expect(screen.getByText("the calendar")).toBeTruthy()
  })

  it("replaces a crash with something recoverable instead of a blank window", () => {
    render(
      <ErrorBoundary label="main window">
        <Boom message="context guard fired" />
      </ErrorBoundary>,
    )
    expect(screen.getByText("Solstice hit an error")).toBeTruthy()
    // The reason is shown, not swallowed — this is what a white screen withheld.
    expect(screen.getByText(/context guard fired/)).toBeTruthy()
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy()
    expect(screen.getByRole("button", { name: "Copy details" })).toBeTruthy()
  })

  it("reloads the window when asked", () => {
    const reload = vi.fn()
    Object.defineProperty(window, "location", {
      value: { ...window.location, reload },
      writable: true,
    })
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    )
    screen.getByRole("button", { name: "Reload" }).click()
    expect(reload).toHaveBeenCalledOnce()
  })

  it("reports the crash so it reaches the log file", () => {
    render(
      <ErrorBoundary label="settings window">
        <Boom message="nope" />
      </ErrorBoundary>,
    )
    // reportFrontendError logs through console.error before the log plugin.
    const calls = vi.mocked(console.error).mock.calls
    expect(calls.some((args) => String(args[0]).includes("render crash in settings window"))).toBe(
      true,
    )
  })
})
