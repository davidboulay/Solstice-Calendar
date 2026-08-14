import { GuestAvailability } from "@/components/event-parts/inputs/GuestAvailability"
import { Button } from "@/components/ui/button"

import type { EventAttendee } from "@/rpc/bindings"

import type { EventTime } from "@/lib/event-time"

import { ChevronLeftIcon } from "@/icons/chevron-left"

/**
 * Finding a time, as the whole panel rather than a section inside the form.
 *
 * It was a block under the guest list, which put a five-row grid in the middle of
 * a form you were reading top to bottom. Google splits it into tabs; those read
 * as two views of the same form, and it isn't obvious that one of them is where
 * you go to pick a time. So this takes the panel over completely, with one way
 * back — the same shape as opening a drawer and closing it again.
 */
export function FindTimePanel({
  calendarSlug,
  organizer,
  attendees,
  start,
  end,
  onPick,
  onBack,
}: {
  calendarSlug: string
  organizer?: EventAttendee | null
  attendees: EventAttendee[]
  start: EventTime
  end: EventTime
  onPick?: (startMs: number, endMs: number) => void
  onBack: () => void
}) {
  return (
    <div className="flex min-h-0 grow flex-col">
      <div className="flex items-center gap-1 border-b border-divider px-2 py-1.5">
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          aria-label="Back to event details"
          onClick={onBack}
        >
          <ChevronLeftIcon className="size-4" />
        </Button>
        <span className="text-[13px] font-semibold">Find a time</span>
      </div>

      <div className="min-h-0 grow overflow-y-auto p-3">
        {attendees.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">
            Add a guest first — there's nobody's time to compare with yet.
          </p>
        ) : (
          <GuestAvailability
            calendarSlug={calendarSlug}
            organizer={organizer}
            attendees={attendees}
            start={start}
            end={end}
            onPick={
              onPick &&
              ((pickedStart, pickedEnd) => {
                onPick(pickedStart, pickedEnd)
                // Straight back to the form: choosing a time is the errand, and
                // being returned to what you were doing is the point of a view
                // you can leave.
                onBack()
              })
            }
          />
        )}
      </div>
    </div>
  )
}
