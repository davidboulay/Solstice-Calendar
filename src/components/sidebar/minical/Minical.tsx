import { addDays, addMonths, format, subMonths } from "date-fns"
import { useCallback } from "react"

import { Button } from "@/components/ui/button"

import { useCalendarNavigation } from "@/contexts/CalendarStateContext"

import { useCalendarView } from "@/hooks/useCalendarView"

import { ChevronLeftIcon } from "@/icons/chevron-left"
import { ChevronRightIcon } from "@/icons/chevron-right"

import { Calendar, EventDotsProvider } from "./Calendar"
import { MonthGlyph } from "./MonthGlyph"
import { useEventDotsByDate } from "./useEventDotsByDate"

const HiddenComponent = () => <></>

export function Minical() {
  const { activeDate, navigateToDate } = useCalendarNavigation()
  const eventDotsByDate = useEventDotsByDate()
  const { calendarView } = useCalendarView()
  // In 3-day view the main grid shows activeDate + the two following days —
  // tint exactly those, not the whole week.
  const viewedRange =
    calendarView === "3day" ? { from: activeDate, to: addDays(activeDate, 2) } : undefined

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
    <div data-slot="minical" className="pt-1 px-5 select-none">
      {/* Month and year on the left, arrows on the right, as in Google
          Calendar's mini month. */}
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 pl-1 text-[13px] font-semibold">
          <MonthGlyph month={activeDate.getMonth()} className="size-4" />
          {format(activeDate, "MMMM yyyy")}
        </span>
        <ArrowKeys />
      </div>

      <EventDotsProvider value={eventDotsByDate}>
        <Calendar
          mode="single"
          selected={activeDate}
          viewedRange={viewedRange}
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

/** Month stepper. Left/right rather than up/down: a month is a step sideways
 * along the year, the same direction the grid moves when you page through it. */
const ArrowKeys = () => {
  const { activeDate, navigateToDate } = useCalendarNavigation()

  return (
    <div className="flex items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        round
        tabIndex={-1}
        aria-label="Previous month"
        onClick={() => navigateToDate(subMonths(activeDate, 1))}
      >
        <ChevronLeftIcon className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        round
        tabIndex={-1}
        aria-label="Next month"
        onClick={() => navigateToDate(addMonths(activeDate, 1))}
      >
        <ChevronRightIcon className="size-4" />
      </Button>
    </div>
  )
}
