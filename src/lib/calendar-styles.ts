import type { Calendar } from "@/lib/cal-source"

const DEFAULT_CALENDAR_COLOR = "var(--primary)"

export const getCalendarColor = (calendar: Calendar | undefined) => {
  return calendar?.color ?? DEFAULT_CALENDAR_COLOR
}
