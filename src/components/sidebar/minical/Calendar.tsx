import { endOfWeek, format, startOfWeek } from "date-fns"
import { ComponentProps, createContext, memo, useEffect, useRef } from "react"
import {
  Day,
  DayButton,
  DayPicker,
  getDefaultClassNames,
  Month,
  MonthCaption,
  Nav,
  Weekday,
} from "react-day-picker"

import { Button, buttonVariants } from "@/components/ui/button"

import { formatDateKey } from "@/lib/event-time"
import { cn } from "@/lib/utils"

import { ChevronDownIcon } from "@/icons/chevron-down"
import { ChevronLeftIcon } from "@/icons/chevron-left"
import { ChevronRightIcon } from "@/icons/chevron-right"

/** Maps date strings ("yyyy-MM-dd") to arrays of calendar hex colors for that date. */
const EventDotsContext = createContext<Map<string, string[]>>(new Map())
export const EventDotsProvider = EventDotsContext.Provider

// Map weekday abbreviations to day numbers (0=Sunday, 1=Monday, etc.)
// Adjust based on your formatWeekdayName formatter
// Weekday short names indexed by day number (0=Sun … 6=Sat)
const WEEKDAY_SHORT = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  captionLayout = "label",
  buttonVariant = "ghost",
  formatters,
  components,
  viewedRange,
  ...props
}: ComponentProps<typeof DayPicker> & {
  buttonVariant?: ComponentProps<typeof Button>["variant"]
  /** The date range the main view currently shows, when it isn't the selected
   * date's whole week (e.g. the three days of the 3-day view). */
  viewedRange?: { from: Date; to: Date }
}) {
  const defaultClassNames = getDefaultClassNames()

  // One marker, styled per-day (tiles, not a row ribbon — see
  // CalendarDayButton): the days the main view is currently showing. There used
  // to be a second, heavier tint on the week containing today, which meant that
  // whenever you navigated away the band stayed behind on today's week and the
  // week you were actually looking at was barely marked. Today keeps its own
  // filled block; it doesn't need a week around it.
  //
  // Date ranges, not week numbers: getWeek defaults to Sunday-start weeks while
  // the picker starts Monday, which shifted the marker by one row every Sunday.
  const weekOpts = { weekStartsOn: 1 as const }
  const selectedDate =
    props.mode === "single" && props.selected instanceof Date ? props.selected : undefined
  const viewed =
    viewedRange ??
    (selectedDate
      ? { from: startOfWeek(selectedDate, weekOpts), to: endOfWeek(selectedDate, weekOpts) }
      : undefined)
  const weekModifiers = viewed ? { viewedWeek: viewed } : {}

  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      fixedWeeks
      modifiers={{ ...weekModifiers, ...props.modifiers }}
      className={cn(
        "bg-background group/calendar p-3 [--cell-size:--spacing(8)] in-data-[slot=card-content]:bg-transparent in-data-[slot=popover-content]:bg-transparent",
        String.raw`rtl:**:[.rdp-button\_next>svg]:rotate-180`,
        String.raw`rtl:**:[.rdp-button\_previous>svg]:rotate-180`,
        className,
      )}
      weekStartsOn={1}
      captionLayout={captionLayout}
      formatters={{
        formatMonthDropdown: (date) => date.toLocaleString("default", { month: "short" }),
        formatWeekdayName: (date) => WEEKDAY_SHORT[date.getDay()][0],
        ...formatters,
      }}
      classNames={{
        root: cn("w-full"),
        months: cn("flex gap-4 flex-col md:flex-row relative", defaultClassNames.months),
        month: cn("flex flex-col w-full gap-4 h-auto overflow-hidden!"),
        nav: cn(
          "flex items-center gap-1 w-full absolute top-0 inset-x-0 justify-between",
          defaultClassNames.nav,
        ),
        button_previous: cn(
          buttonVariants({ variant: buttonVariant }),
          "size-(--cell-size) aria-disabled:opacity-50 p-0 select-none",
          defaultClassNames.button_previous,
        ),
        button_next: cn(
          buttonVariants({ variant: buttonVariant }),
          "size-(--cell-size) aria-disabled:opacity-50 p-0 select-none",
          defaultClassNames.button_next,
        ),
        month_caption: cn(
          "flex items-center justify-center h-(--cell-size) w-full px-(--cell-size)",
          defaultClassNames.month_caption,
        ),
        dropdowns: cn(
          "w-full flex items-center text-sm font-medium justify-center h-(--cell-size) gap-1.5",
          defaultClassNames.dropdowns,
        ),
        dropdown_root: cn(
          "relative has-focus:border-ring border border-input shadow-xs has-focus:ring-ring/50 has-focus:ring-[3px] rounded-md",
          defaultClassNames.dropdown_root,
        ),
        dropdown: cn("absolute bg-popover inset-0 opacity-0", defaultClassNames.dropdown),
        caption_label: cn(
          "select-none font-medium",
          captionLayout === "label"
            ? "text-sm"
            : "rounded-md pl-2 pr-1 flex items-center gap-1 text-sm [&>svg]:text-muted-foreground [&>svg]:size-3.5",
          defaultClassNames.caption_label,
        ),
        table: "w-full border-collapse",
        weekdays: cn("flex", defaultClassNames.weekdays),
        weekday: cn(
          "text-muted-foreground rounded-md flex-1 font-semibold select-none text-[10px] tracking-[0.06em] uppercase",
          defaultClassNames.weekday,
        ),
        week: cn("flex w-full mt-[3px] first:mt-0", defaultClassNames.week),
        week_number_header: cn("select-none w-(--cell-size)", defaultClassNames.week_number_header),
        week_number: cn(
          "text-[0.8rem] select-none text-muted-foreground",
          defaultClassNames.week_number,
        ),
        day: cn(
          "relative w-full h-full p-0 text-center [&:last-child[data-selected=true]_button]:rounded-r-md group/day select-none",
          props.showWeekNumber
            ? "[&:nth-child(2)[data-selected=true]_button]:rounded-l-md"
            : "[&:first-child[data-selected=true]_button]:rounded-l-md",
          defaultClassNames.day,
        ),
        range_start: cn("rounded-l-md bg-accent", defaultClassNames.range_start),
        range_middle: cn("rounded-none", defaultClassNames.range_middle),
        range_end: cn("rounded-r-md bg-accent", defaultClassNames.range_end),
        // today: cn("text-active", defaultClassNames.today),
        outside: cn(
          "text-muted-foreground aria-selected:text-muted-foreground",
          defaultClassNames.outside,
        ),
        disabled: cn("text-muted-foreground opacity-50", defaultClassNames.disabled),
        hidden: cn("invisible"),
        ...classNames,
      }}
      components={{
        Root: ({ className, rootRef, ...props }) => {
          return <div data-slot="calendar" ref={rootRef} className={cn(className)} {...props} />
        },
        Chevron: ({ className, orientation, ...props }) => {
          if (orientation === "left") {
            return <ChevronLeftIcon className={cn("size-4", className)} {...props} />
          }

          if (orientation === "right") {
            return <ChevronRightIcon className={cn("size-4", className)} {...props} />
          }

          return <ChevronDownIcon className={cn("size-4", className)} {...props} />
        },
        Month: ({ className, ...monthProps }) => {
          return <Month className={cn(className, "w-full")} {...monthProps} />
        },
        MonthCaption: ({ className, ...captionProps }) => {
          return (
            <MonthCaption {...captionProps} className="text-2xl font-bold pl-4">
              {format(captionProps.calendarMonth.date, "MMMM yyyy")}
            </MonthCaption>
          )
        },
        Nav: ({ className, ...props }) => {
          return <Nav className={cn(className, "w-auto left-auto right-0 pr-4")} {...props} />
        },
        PreviousMonthButton: ({ className, ...props }) => {
          return <Button variant="secondary" className={className} {...props} />
        },
        NextMonthButton: ({ className, ...props }) => {
          return <Button variant="secondary" className={className} {...props} />
        },
        WeekNumber: ({ children, ...props }) => {
          return (
            <td {...props}>
              <div className="flex size-(--cell-size) items-center justify-center text-center">
                {children}
              </div>
            </td>
          )
        },
        Weekday: ({ className, children, ...weekdayProps }) => {
          return (
            <Weekday {...weekdayProps} className={cn(className, "rounded-none")}>
              {children}
            </Weekday>
          )
        },
        DayButton: CalendarDayButton as typeof DayButton,
        Day: ({ className, ...dayProps }) => {
          return (
            <Day {...dayProps} className={cn(className, "flex justify-center bg-transparent!")} />
          )
        },
        ...components,
      }}
      {...props}
    />
  )
}

const CalendarDayButton = memo(function CalendarDayButton({
  className,
  day,
  modifiers,
  children,
  ...props
}: ComponentProps<typeof DayButton>) {
  const defaultClassNames = getDefaultClassNames()

  const ref = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (modifiers.focused) ref.current?.focus()
  }, [modifiers.focused])

  const dateKey = formatDateKey(day.date)

  return (
    <Button
      ref={ref}
      variant="ghost"
      size="icon-lg"
      data-date-key={dateKey}
      data-selected-single={
        modifiers.selected &&
        !modifiers.range_start &&
        !modifiers.range_end &&
        !modifiers.range_middle
      }
      data-range-start={modifiers.range_start}
      data-range-end={modifiers.range_end}
      data-range-middle={modifiers.range_middle}
      data-today={modifiers.today}
      className={cn(
        "data-[range-middle=true]:bg-accent data-[range-middle=true]:text-accent-foreground data-[range-start=true]:bg-primary data-[range-start=true]:text-primary-foreground data-[range-end=true]:bg-primary data-[range-end=true]:text-primary-foreground flex w-full min-w-(--cell-size) flex-col gap-1 leading-none font-normal group-data-[focused=true]/day:relative group-data-[focused=true]/day:z-10 data-[range-end=true]:rounded-md data-[range-end=true]:rounded-r-md data-[range-middle=true]:rounded-none data-[range-start=true]:rounded-md data-[range-start=true]:rounded-l-md p-1 size-8 rounded-[4px]! text-[11px] numerical",
        defaultClassNames.day,
        // The viewed range as per-day tiles (the buttons sit centred in wider
        // cells, so natural gaps separate them). Same tint the main grid gives
        // the day you're on, so the sidebar and the grid agree about where you
        // are.
        modifiers["viewedWeek"] && "bg-surface-today",
        // selected day: a heavier number, in the today red so the day you're
        // looking at is findable at a glance. No filled box — that belongs to
        // today alone, and two blocks would compete.
        "data-[selected-single=true]:font-semibold! data-[selected-single=true]:text-today!",
        // today: a solid --today block with --background text (design §3)
        "data-[today=true]:bg-today! data-[today=true]:text-primary-foreground! data-[today=true]:font-semibold",
        className,
      )}
      {...props}
      tabIndex={-1}
    >
      {children}
    </Button>
  )
})

export { Calendar, CalendarDayButton }
