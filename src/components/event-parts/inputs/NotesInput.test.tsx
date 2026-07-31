// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { NotesInput } from "./NotesInput"

afterEach(cleanup)

/** The editable div, as the user sees it. */
const editor = () => screen.getByRole("textbox", { name: "Notes" })

describe("NotesInput — rich (Google/Outlook, where the provider stores HTML)", () => {
  it("shows formatted notes as formatting, not as markup", () => {
    render(<NotesInput rich value="<b>Agenda</b><br>- intro" onChange={vi.fn()} />)
    expect(editor().innerHTML).toBe("<b>Agenda</b><br>- intro")
    // The point of the change: no angle brackets on screen.
    expect(editor().textContent).toBe("Agenda- intro")
  })

  it("escapes plain-text notes and keeps their line breaks", () => {
    render(<NotesInput rich value={"a < b\nsecond line"} onChange={vi.fn()} />)
    expect(editor().innerHTML).toBe("a &lt; b<br>second line")
  })

  it("sanitizes what it emits, so a paste can't smuggle anything in", () => {
    const onChange = vi.fn()
    render(<NotesInput rich value="" onChange={onChange} />)
    // What a paste from a web page looks like once the browser has inserted it.
    editor().innerHTML =
      '<b>Agenda</b><script>fetch("//evil")</script><img src="https://tracker/p.gif">' +
      '<span style="color:red" class="x" onmouseover="evil()">note</span>'
    fireEvent.input(editor())

    const emitted = onChange.mock.calls.at(-1)?.[0] as string
    expect(emitted).toContain("<b>Agenda</b>")
    expect(emitted).not.toContain("script")
    expect(emitted).not.toContain("evil")
    expect(emitted).not.toContain("img")
    expect(emitted).not.toMatch(/style|class|on\w+=/)
    // The words survive even though the wrapper didn't.
    expect(emitted).toContain("note")
  })

  it("keeps the formatting WebKit produces for bold/italic/lists", () => {
    const onChange = vi.fn()
    render(<NotesInput rich value="" onChange={onChange} />)
    // Verified against WebKitGTK: it emits tags, not inline styles.
    editor().innerHTML = "<b>b</b><i>i</i><u>u</u><ul><li>a<br></li></ul>x<div><br></div>"
    fireEvent.input(editor())
    expect(onChange.mock.calls.at(-1)?.[0]).toBe(
      "<b>b</b><i>i</i><u>u</u><ul><li>a<br></li></ul>x<div><br></div>",
    )
  })

  it("does not rewrite the DOM when its own value comes back", () => {
    // The caret lives in that DOM. Re-assigning innerHTML on every render sends
    // it to the start, which makes typing impossible.
    const onChange = vi.fn()
    const { rerender } = render(<NotesInput rich value="<b>a</b>" onChange={onChange} />)
    editor().innerHTML = "<b>a</b>b"
    fireEvent.input(editor())
    const emitted = onChange.mock.calls.at(-1)?.[0] as string

    rerender(<NotesInput rich value={emitted} onChange={onChange} />)
    // Untouched: same node, same content, caret intact.
    expect(editor().innerHTML).toBe("<b>a</b>b")
  })

  it("still accepts an external change", () => {
    const { rerender } = render(<NotesInput rich value="<b>a</b>" onChange={vi.fn()} />)
    rerender(<NotesInput rich value="<i>elsewhere</i>" onChange={vi.fn()} />)
    expect(editor().innerHTML).toBe("<i>elsewhere</i>")
  })
})

describe("NotesInput — plain (iCloud/local, where DESCRIPTION is TEXT)", () => {
  it("edits in a textarea, so no markup is ever written to iCalendar", () => {
    const onChange = vi.fn()
    render(<NotesInput value={"a < b\nline"} onChange={onChange} />)
    const box = screen.getByPlaceholderText("Notes") as HTMLTextAreaElement
    expect(box.tagName).toBe("TEXTAREA")
    expect(box.value).toBe("a < b\nline") // verbatim, not escaped
    fireEvent.change(box, { target: { value: "plain text" } })
    expect(onChange).toHaveBeenCalledWith("plain text")
  })
})

describe("NotesInput — read only", () => {
  it("renders HTML notes as formatting", () => {
    render(<NotesInput readOnly value="<b>Agenda</b>" onChange={vi.fn()} />)
    expect(screen.getByText("Agenda").tagName).toBe("B")
  })

  it("shows nothing at all when there are no notes", () => {
    const { container } = render(<NotesInput readOnly value="   " onChange={vi.fn()} />)
    expect(container.firstChild).toBeNull()
  })
})

describe("NotesInput — the toolbar", () => {
  const withExec = () => {
    const exec = vi.fn().mockReturnValue(true)
    // happy-dom has no execCommand; the toolbar's whole job is to call it.
    Object.defineProperty(document, "execCommand", { value: exec, writable: true })
    return exec
  }

  it("offers the same controls Google Calendar does", () => {
    render(<NotesInput rich value="" onChange={vi.fn()} />)
    for (const label of [
      "Bold",
      "Italic",
      "Underline",
      "Numbered list",
      "Bulleted list",
      "Insert link",
      "Clear formatting",
    ]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy()
    }
  })

  it("runs the command and reports the result", () => {
    const exec = withExec()
    const onChange = vi.fn()
    render(<NotesInput rich value="" onChange={onChange} />)
    // mousedown, not click: a click blurs the editor and drops the selection
    // before the command can run, which is why the button binds mousedown.
    fireEvent.mouseDown(screen.getByRole("button", { name: "Bold" }))
    expect(exec).toHaveBeenCalledWith("bold", false, undefined)
    expect(onChange).toHaveBeenCalled()

    fireEvent.mouseDown(screen.getByRole("button", { name: "Bulleted list" }))
    expect(exec).toHaveBeenCalledWith("insertUnorderedList", false, undefined)
  })

  it("adds a link, filling in the scheme", () => {
    const exec = withExec()
    render(<NotesInput rich value="" onChange={vi.fn()} />)
    fireEvent.mouseDown(screen.getByRole("button", { name: "Insert link" }))
    const field = screen.getByPlaceholderText("Paste or type a link")
    fireEvent.change(field, { target: { value: "meet.jit.si/Room" } })
    fireEvent.click(screen.getByRole("button", { name: "Add" }))
    expect(exec).toHaveBeenCalledWith("createLink", false, "https://meet.jit.si/Room")
  })

  it("ignores a link that isn't one, instead of writing rubbish", () => {
    const exec = withExec()
    render(<NotesInput rich value="" onChange={vi.fn()} />)
    fireEvent.mouseDown(screen.getByRole("button", { name: "Insert link" }))
    fireEvent.change(screen.getByPlaceholderText("Paste or type a link"), {
      target: { value: "not a link" },
    })
    fireEvent.click(screen.getByRole("button", { name: "Add" }))
    expect(exec).not.toHaveBeenCalledWith("createLink", false, expect.anything())
  })

  it("has no toolbar on a plain-text calendar", () => {
    render(<NotesInput value="" onChange={vi.fn()} />)
    expect(screen.queryByRole("button", { name: "Bold" })).toBeNull()
  })
})
