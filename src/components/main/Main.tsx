import { useEffect, useRef } from "react"

import { ImportingNotice } from "@/components/main/ImportingNotice"
import { ThreeDayView } from "@/components/main/ThreeDayView"
import { MonthView } from "@/components/main/month-view/MonthView"
import { WeekView } from "@/components/main/week-view/WeekView"
import { openSettingsWindow } from "@/components/toolbar/SettingsButton"

import { useCalendars } from "@/contexts/CalendarStateContext"

import { useOpenEventDeepLink } from "@/hooks/useOpenEventDeepLink"
import { CalendarView } from "@/lib/calendar-view"

export function Main({ calendarView }: { calendarView: CalendarView }) {
  useOpenEventDeepLink()

  // With no calendars yet, guide the user straight to setup: open Settings on
  // the Calendars tab (once per launch).
  const { calendars, isLoadingCalendars } = useCalendars()
  const promptedRef = useRef(false)
  useEffect(() => {
    if (isLoadingCalendars || promptedRef.current) return
    if (calendars.length === 0) {
      promptedRef.current = true
      void openSettingsWindow("calendars")
    }
  }, [calendars, isLoadingCalendars])

  return (
    <div className="flex flex-col grow min-w-0 min-h-0 select-none bg-surface-grid">
      <div className="relative grow min-h-0">
        {calendarView === "week" && <WeekView />}
        {calendarView === "3day" && <ThreeDayView />}
        {calendarView === "month" && <MonthView />}
        <ImportingNotice />
      </div>
    </div>
  )
}
