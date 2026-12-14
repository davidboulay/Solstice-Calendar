import { format } from "date-fns"

import type { MonthDay } from "@/hooks/cal-events/useMonthGrid"
import { cn } from "@/lib/utils"

export function TopLeftDate({
  day,
  isActive,
  dimmed,
  onClick,
}: {
  day: MonthDay
  isActive: boolean
  dimmed: boolean
  onClick: () => void
}) {
  return (
    <div
      className={cn(
        "numerical flex items-center justify-end gap-1 p-1 cursor-default border-r border-divider last:border-r-0",
        day.isWeekend && "bg-weekend",
        isActive && "shadow-[inset_0_2px_0_var(--foreground)]",
      )}
      onClick={onClick}
    >
      {day.date.getDate() === 1 && (
        <span className="text-xs text-muted-foreground">{format(day.date, "MMMM")}</span>
      )}
      <span
        className={cn(
          "text-xs min-w-6 h-6 px-1 flex items-center justify-center rounded-[7px]",
          day.isToday && "bg-today text-white font-semibold",
          isActive && !day.isToday && "font-bold text-foreground",
          dimmed && "opacity-50",
        )}
      >
        {format(day.date, "d")}
      </span>
    </div>
  )
}
