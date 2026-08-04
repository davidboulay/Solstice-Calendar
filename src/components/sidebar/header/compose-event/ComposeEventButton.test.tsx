// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { createRef } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ComposeEventButton } from "./ComposeEventButton"

/**
 * The composer is two elements in different parts of the tree: this input in
 * the toolbar, and the card of event fields that SidebarHeader renders below
 * it. Anything the card opens — the date picker, the calendar menu — is
 * portalled to <body>. The tree here mirrors that.
 */
const cardRef = createRef<HTMLDivElement>()

const state = {
  isDrafting: true,
  text: "",
  hasContent: false,
  setIsDrafting: vi.fn(),
}

vi.mock("@/contexts/EventDraftContext", () => ({
  useEventDraft: () => ({
    isDrafting: state.isDrafting,
    setIsDrafting: state.setIsDrafting,
    draftHasContent: () => state.hasContent,
  }),
  useEventText: () => ({ text: state.text, setText: vi.fn() }),
}))

vi.mock("../FlyAnimation", () => ({
  useFlyAnimation: () => ({ isFlying: false, cardRef }),
}))

vi.mock("./ComposeEventInput", () => ({
  ComposeEventInput: () => <input data-compose-event-input aria-label="compose" />,
}))

vi.mock("@/components/ui/shortcut-tooltip", () => ({
  ShortcutTooltip: ({ children }: { children: React.ReactNode }) => children,
}))

vi.mock("@/hooks/useBreakpoint", () => ({ useBreakpoint: () => true }))

function renderComposer() {
  return render(
    <div>
      <ComposeEventButton />
      {/* SidebarHeader's compose card: a sibling, not a child. */}
      <div ref={cardRef}>
        <button aria-label="title field" />
      </div>
      <div aria-label="calendar grid" />
    </div>,
  )
}

/** A Radix popover: rendered into <body>, inside no ref of ours. */
function openPortalledPicker() {
  const layer = document.createElement("div")
  layer.setAttribute("data-slot", "popover-content")
  layer.innerHTML = '<button aria-label="day 12"></button>'
  document.body.append(layer)
  return layer
}

afterEach(cleanup)
beforeEach(() => {
  state.isDrafting = true
  state.text = ""
  state.hasContent = false
  state.setIsDrafting = vi.fn()
  document.querySelectorAll("[data-slot=popover-content]").forEach((el) => el.remove())
})

describe("ComposeEventButton click-away", () => {
  it("stays open when a field in the compose card is clicked", () => {
    // The bug: the card is a sibling of the input's container, so this counted
    // as clicking away and collapsed the whole composer — one click on any
    // field and the panel was gone.
    renderComposer()
    fireEvent.mouseDown(screen.getByLabelText("title field"))
    expect(state.setIsDrafting).not.toHaveBeenCalled()
  })

  it("stays open when a day in the portalled date picker is clicked", () => {
    renderComposer()
    const layer = openPortalledPicker()
    fireEvent.mouseDown(layer.querySelector("button")!)
    expect(state.setIsDrafting).not.toHaveBeenCalled()
  })

  it("still closes an untouched composer when the click is truly away", () => {
    renderComposer()
    fireEvent.mouseDown(screen.getByLabelText("calendar grid"))
    expect(state.setIsDrafting).toHaveBeenCalledWith(false)
  })

  it("keeps a composer that has typed work, wherever the click lands", () => {
    state.hasContent = true // a title typed into the card
    renderComposer()
    fireEvent.mouseDown(screen.getByLabelText("calendar grid"))
    expect(state.setIsDrafting).not.toHaveBeenCalled()
  })

  it("does nothing when not composing", () => {
    state.isDrafting = false
    renderComposer()
    fireEvent.mouseDown(screen.getByLabelText("calendar grid"))
    expect(state.setIsDrafting).not.toHaveBeenCalled()
  })
})
