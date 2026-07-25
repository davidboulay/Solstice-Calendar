import { addMonths, subMonths } from "date-fns"
import { useCallback } from "react"

import { Button } from "@/components/ui/button"

import { useCalendarNavigation } from "@/contexts/CalendarStateContext"

import { ChevronDownIcon } from "@/icons/chevron-down"
import { ChevronUpIcon } from "@/icons/chevron-up"

import { Calendar, EventDotsProvider } from "./Calendar"
import { useEventDotsByDate } from "./useEventDotsByDate"

const HiddenComponent = () => <></>

export function Minical() {
  const { activeDate, navigateToDate } = useCalendarNavigation()
  const eventDotsByDate = useEventDotsByDate()

  const handleDateSelect = useCallback(
    (date: Date) => {
      navigateToDate(date)
      // Remove focus from the day button so global shortcuts (arrows, etc.) work
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur()
      }
    },
    [navigateToDate],
  )

  return (
    <div data-slot="minical" className="pt-2 select-none">
      {/* No month heading here — the toolbar owns it (design handoff §3). */}
      <div className="flex items-center justify-end px-3 pb-1">
        <ArrowKeys />
      </div>

      <EventDotsProvider value={eventDotsByDate}>
        <Calendar
          mode="single"
          selected={activeDate}
          onSelect={handleDateSelect}
          month={activeDate}
          onMonthChange={handleDateSelect}
          className="bg-transparent p-0"
          required
          components={{
            MonthCaption: HiddenComponent,
            Nav: HiddenComponent,
          }}
        />
      </EventDotsProvider>
    </div>
  )
}

const ArrowKeys = () => {
  const { activeDate, navigateToDate } = useCalendarNavigation()

  return (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        round
        tabIndex={-1}
        onClick={() => navigateToDate(subMonths(activeDate, 1))}
      >
        <ChevronUpIcon className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        round
        tabIndex={-1}
        onClick={() => navigateToDate(addMonths(activeDate, 1))}
      >
        <ChevronDownIcon className="size-4" />
      </Button>
    </div>
  )
}
