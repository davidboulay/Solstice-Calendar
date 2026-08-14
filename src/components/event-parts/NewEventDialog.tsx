import { useEffect, useRef } from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

import { useCalEvents } from "@/contexts/CalEventsContext"
import { useEventDraft } from "@/contexts/EventDraftContext"

import { ComposeEventInner } from "./ComposeEvent"

/** The create-an-event form, as a centered modal over the calendar. */
export function NewEventDialog() {
  const {
    draftPopoverOpen,
    setDraftPopoverOpen,
    draftEvent,
    confirmDiscardOpen,
    requestCloseDraft,
    discardDraft,
    confirmAddDraft,
  } = useEventDraft()
  const { activeEvent } = useCalEvents()
  const summaryRef = useRef<HTMLTextAreaElement>(null)

  // Focus the summary textarea after the context menu finishes restoring focus
  useEffect(() => {
    if (!draftPopoverOpen) return
    const timer = setTimeout(() => {
      summaryRef.current?.focus()
    }, 300)
    return () => clearTimeout(timer)
  }, [draftPopoverOpen])

  // Auto-close if edit popover opens (mutual exclusion)
  useEffect(() => {
    if (activeEvent && draftPopoverOpen) {
      setDraftPopoverOpen(false)
    }
  }, [activeEvent])

  return (
    <>
      {/* A centered modal rather than a card pinned to the clicked slot. At
          350px the form had become a very long column — and a new event is a
          task you're doing, not a thing you're glancing at beside the grid, so
          it can have the screen's middle and the width to lay out in two. */}
      <Dialog
        // Not modal. A modal Radix dialog puts `pointer-events: none` on <body>
        // for as long as it's open (and can leave it there if it unmounts while
        // another layer is closing) — which makes the grid behind it dead, so
        // clicking an event to open its details does nothing. Composing an event
        // doesn't need to seize the window; clicking away already asks whether to
        // keep the draft.
        modal={false}
        open={draftPopoverOpen}
        onOpenChange={(open) => {
          if (!open) requestCloseDraft()
        }}
      >
        <DialogContent
          showCloseButton={false}
          className="flex max-h-[85vh] w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[640px]"
          onOpenAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => {
            // A portalled Select (calendar, repeat, reminders) counts as inside
            // the form, not as a click away from it.
            const target = e.target as HTMLElement
            if (target.closest("[data-radix-popper-content-wrapper],[role='listbox']")) {
              e.preventDefault()
            }
          }}
        >
          <DialogTitle className="sr-only">New event</DialogTitle>
          <DialogDescription className="sr-only">
            Fill in the details, then add it to your calendar.
          </DialogDescription>
          <ComposeEventInner
            wide
            summaryRef={summaryRef}
            onCreated={() => setDraftPopoverOpen(false)}
            onCancel={() => setDraftPopoverOpen(false)}
          />
        </DialogContent>
      </Dialog>

      {/* Standalone — NOT nested in the Popover. Nesting it inside the (still
          mounted) popover let the popover's onPointerDownOutside swallow clicks
          on these buttons, so the prompt appeared dead. */}
      <Dialog open={confirmDiscardOpen} onOpenChange={(o) => !o && discardDraft()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add this event?</DialogTitle>
            <DialogDescription>
              You started creating "{draftEvent.summary?.trim() || "Untitled"}". Add it to your
              calendar, or discard it?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex gap-2">
            <Button variant="secondary" onClick={discardDraft}>
              Discard
            </Button>
            <Button onClick={confirmAddDraft}>Add event</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
