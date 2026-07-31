// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { z } from "zod"

import { useLocalStorage } from "./useLocalStorage"

const view = z.enum(["week", "3day", "month"])

/** Two independent components reading the same key, as the toolbar and the mini
 * calendar do. */
function Toolbar() {
  const [v, setV] = useLocalStorage("view", view, "month")
  return (
    <button aria-label="toolbar" onClick={() => setV("3day")}>
      {v}
    </button>
  )
}
function Minical() {
  const [v] = useLocalStorage("view", view, "month")
  return <span aria-label="minical">{v}</span>
}

afterEach(cleanup)
beforeEach(() => localStorage.clear())

describe("useLocalStorage", () => {
  it("reads the stored value", () => {
    localStorage.setItem("view", JSON.stringify("week"))
    render(<Minical />)
    expect(screen.getByLabelText("minical").textContent).toBe("week")
  })

  it("falls back to the default for a missing, malformed or invalid value", () => {
    render(<Minical />)
    expect(screen.getByLabelText("minical").textContent).toBe("month")
    cleanup()

    localStorage.setItem("view", "not json at all")
    render(<Minical />)
    expect(screen.getByLabelText("minical").textContent).toBe("month")
    cleanup()

    localStorage.setItem("view", JSON.stringify("fortnight"))
    render(<Minical />)
    expect(screen.getByLabelText("minical").textContent).toBe("month")
  })

  it("tells every other reader about a write", () => {
    // The actual bug: switching the view in the toolbar left the mini calendar
    // on the value it mounted with, so it highlighted the wrong days.
    render(
      <>
        <Toolbar />
        <Minical />
      </>,
    )
    expect(screen.getByLabelText("minical").textContent).toBe("month")

    fireEvent.click(screen.getByLabelText("toolbar"))

    expect(screen.getByLabelText("toolbar").textContent).toBe("3day")
    expect(screen.getByLabelText("minical").textContent).toBe("3day")
    expect(localStorage.getItem("view")).toBe(JSON.stringify("3day"))
  })

  it("stops listening once unmounted", () => {
    const { unmount } = render(<Minical />)
    unmount()
    // Writing now must not throw or touch a dead component.
    render(<Toolbar />)
    fireEvent.click(screen.getByLabelText("toolbar"))
    expect(screen.getByLabelText("toolbar").textContent).toBe("3day")
  })

  it("picks up a change made in another window", () => {
    render(<Minical />)
    fireEvent(
      window,
      Object.assign(new Event("storage"), { key: "view", newValue: JSON.stringify("week") }),
    )
    expect(screen.getByLabelText("minical").textContent).toBe("week")
  })
})
