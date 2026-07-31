// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { markHealthy, noteCrash } from "@/lib/crash-loop"

import { ErrorBoundary } from "./ErrorBoundary"

const Boom = ({ message = "kaboom" }: { message?: string }) => {
  throw new Error(message)
}

describe("ErrorBoundary", () => {
  beforeEach(() => {
    // React logs caught errors to console.error; keep the test output readable.
    vi.spyOn(console, "error").mockImplementation(() => {})
    markHealthy() // no crash history leaking between tests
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
    fireEvent.click(screen.getByRole("button", { name: "Reload" }))
    expect(reload).toHaveBeenCalledOnce()
  })

  it("escalates when reloading clearly isn't working", () => {
    // The first crash offers the cheap options…
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByText("Solstice hit an error")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Restart Solstice" })).toBeNull()
    expect(screen.queryByRole("button", { name: /Reset preferences/ })).toBeNull()
    cleanup()

    // …a second crash in quick succession says so, and offers a real way out.
    // (The count survives a reload, which is the whole point.)
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByText("Solstice keeps hitting the same error")).toBeTruthy()
    expect(screen.getByText(/Reloading didn't clear it/)).toBeTruthy()
    expect(screen.getByRole("button", { name: "Restart Solstice" })).toBeTruthy()
    expect(screen.getByRole("button", { name: /Reset preferences/ })).toBeTruthy()
    // Reload is no longer offered — it is the thing that just failed.
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull()
  })

  it("treats a crash long after the last one as a fresh problem", () => {
    const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000
    noteCrash(twoHoursAgo) // stale history
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByText("Solstice hit an error")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Restart Solstice" })).toBeNull()
  })

  it("Try again re-renders the children rather than reloading", () => {
    let shouldThrow = true
    const Flaky = () => {
      if (shouldThrow) throw new Error("transient")
      return <p>recovered</p>
    }
    render(
      <ErrorBoundary>
        <Flaky />
      </ErrorBoundary>,
    )
    expect(screen.getByText("Solstice hit an error")).toBeTruthy()
    shouldThrow = false
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(screen.getByText("recovered")).toBeTruthy()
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
