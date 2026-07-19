import { addMonths, endOfMonth, startOfMonth, subMonths } from "date-fns"

import { rpcToCalendarEvent, type CalendarEvent } from "@/lib/cal-events"
import { listEventsRange } from "@/lib/cal-source"
import { DateRange } from "@/lib/types"

export const MONTHS_TO_LOAD = 2

export const getStartRangeForDate = (date: Date): DateRange => {
  return {
    start: startOfMonth(subMonths(date, MONTHS_TO_LOAD)),
    end: endOfMonth(addMonths(date, MONTHS_TO_LOAD)),
  }
}

export async function getCalendarEventsForRange(
  calendarSlugs: string[],
  start: Date,
  end: Date,
): Promise<CalendarEvent[]> {
  // Routes to the engine or caldir depending on the use_engine flag.
  const events = await listEventsRange(calendarSlugs, start, end)
  return events.map(rpcToCalendarEvent)
}
