import { useRef } from "react"

import { useAgendaSelection } from "@/contexts/AgendaFocusContext"
import { useCalEvents } from "@/contexts/CalEventsContext"
import { useCalendarNavigation, useCalendars } from "@/contexts/CalendarStateContext"

import { useDayRangeLayout } from "@/hooks/cal-events/useDayRangeLayout"
import { useEventsWithDraft } from "@/hooks/cal-events/useEventsWithDraft"
import { useInfiniteDays } from "@/hooks/cal-events/useInfiniteDays"
import { useIsDimmed } from "@/hooks/useIsDimmed"
import { eventKey } from "@/lib/cal-events"
import { formatDateKey } from "@/lib/event-time"

import { WeekTimeGrid } from "./WeekTimeGrid"

export function WeekView({ visibleDays = 7 }: { visibleDays?: number } = {}) {
  const { calendars } = useCalendars()
  const { activeDate, navigateToDate, setActiveDate } = useCalendarNavigation()
  const { calendarEvents, toggleActiveEventKey, activeEvent } = useCalEvents()
  const { selectedEventKey } = useAgendaSelection()

  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const { days } = useInfiniteDays({ scrollContainerRef, activeDate })
  const { events, draftCalEvent } = useEventsWithDraft(calendarEvents)
  const layout = useDayRangeLayout(days, events, calendars)
  const dimmed = useIsDimmed()

  return (
    <div className="relative h-full w-full min-w-0">
      <WeekTimeGrid
        days={days}
        timedByDay={layout.timedByDay}
        allDayItems={layout.allDayItems}
        activeEventKey={activeEvent ? eventKey(activeEvent) : null}
        selectedEventKey={selectedEventKey}
        activeDateKey={formatDateKey(activeDate)}
        scrollContainerRef={scrollContainerRef}
        onDayClick={navigateToDate}
        // Scroll-tracking only updates the active date for the header — it must
        // NOT re-scroll (navigateToDate would force a horizontal jump).
        onScrollActiveChange={setActiveDate}
        onEventClick={toggleActiveEventKey}
        draftEvent={draftCalEvent}
        dimmed={dimmed}
        visibleDays={visibleDays}
      />
    </div>
  )
}
