import { ReactNode, useRef, useState } from "react"

import { CalendarItem } from "@/components/event-parts/inputs/CalendarSelect"
import { AddAccountModal } from "@/components/settings/accounts/AddAccountModal"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

import { useCalendars } from "@/contexts/CalendarStateContext"
import { useSettings } from "@/contexts/SettingsContext"

import { useCalendarReorder } from "@/hooks/useCalendarReorder"
import type { Calendar } from "@/lib/cal-source"
import { byCalendarPriority } from "@/lib/calendar-order"
import { getProviderDisplayName } from "@/lib/providers"
import { cn } from "@/lib/utils"

import { MoreHorizIcon } from "@/icons/more-horiz"
import { PlusIcon } from "@/icons/plus"
import { RssIcon } from "@/icons/rss"

type Reorder = ReturnType<typeof useCalendarReorder>

export function CalendarsPage() {
  const { calendars, reorderCalendars } = useCalendars()
  const reorder = useCalendarReorder(calendars, reorderCalendars)
  const [showAdd, setShowAdd] = useState(false)

  // The sidebar's order: own, shared, rooms, then subscriptions.
  const remoteCalendars = byCalendarPriority(calendars.filter((c) => c.provider !== null))
  const localCalendars = calendars.filter((c) => c.provider === null)
  const calendarsByProvider = Object.groupBy(remoteCalendars, (c) => c.provider as string)

  return (
    <div className="flex flex-col gap-6">
      {!!calendars.length && (
        <div className="flex flex-col gap-4">
          {Object.entries(calendarsByProvider).map(([provider, cals]) => (
            <CalendarGroup
              key={provider}
              title={getProviderDisplayName(provider)}
              group={provider}
              calendars={cals ?? []}
              reorder={reorder}
            />
          ))}

          {localCalendars.length > 0 && (
            <CalendarGroup
              title="Local-only"
              group=""
              calendars={localCalendars}
              reorder={reorder}
            />
          )}
        </div>
      )}

      {!calendars.length && (
        <div className="text-sm text-muted-foreground">
          No calendars yet. Connect an account or create a local calendar to get started.
        </div>
      )}

      <Button className="self-start gap-2" onClick={() => setShowAdd(true)}>
        <PlusIcon className="size-4" />
        Add calendar
      </Button>

      {showAdd && <AddAccountModal showLocalOnlyOption onClose={() => setShowAdd(false)} />}

      <Tooltip>
        <TooltipTrigger asChild>
          <span className="self-start hidden">
            <Button variant="secondary" className="gap-2" disabled>
              <RssIcon className="size-4" />
              Add subscription
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>Coming soon</TooltipContent>
      </Tooltip>
    </div>
  )
}

function CalendarGroup({
  title,
  group,
  calendars,
  reorder,
}: {
  title: string
  group: string
  calendars: Calendar[]
  reorder: Reorder
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm text-muted-foreground">{title}</span>
      <div className="flex flex-col gap-1">
        {calendars.map((calendar) => (
          <CalendarDropdownMenuWrapper
            key={calendar.slug}
            calendar={calendar}
            group={group}
            groupCals={calendars}
            reorder={reorder}
          >
            <CalendarItem calendar={calendar} />
          </CalendarDropdownMenuWrapper>
        ))}
      </div>
    </div>
  )
}

function CalendarDropdownMenuWrapper({
  calendar,
  group,
  groupCals,
  reorder,
  children,
}: {
  calendar: Calendar
  group: string
  groupCals: Calendar[]
  reorder: Reorder
  children: ReactNode
}) {
  const { defaultCalendar, setDefaultCalendar } = useSettings()
  const {
    calendarColorOverrides,
    setCalendarColor,
    resetCalendarColor,
    calendarNameOverrides,
    setCalendarName,
    resetCalendarName,
    sidebarHiddenSlugs,
    removeFromSidebar,
    restoreToSidebar,
  } = useCalendars()
  const isDefault = defaultCalendar === calendar.slug
  const hasColorOverride = calendar.slug in calendarColorOverrides
  const hasNameOverride = calendar.slug in calendarNameOverrides
  const isSidebarHidden = sidebarHiddenSlugs.has(calendar.slug)
  const colorInputRef = useRef<HTMLInputElement>(null)
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameValue, setRenameValue] = useState("")

  // <input type=color> needs a concrete hex; fall back to a neutral when the
  // color is a CSS var or unset.
  const swatchValue =
    calendar.color && /^#[0-9a-f]{6}$/i.test(calendar.color) ? calendar.color : "#3b82f6"

  const isDragging = reorder.dragSlug === calendar.slug
  const isDropTarget = reorder.dragOverSlug === calendar.slug && reorder.dragSlug !== calendar.slug

  return (
    <div
      {...reorder.rowProps(calendar.slug, group, groupCals)}
      className={cn(
        "relative flex items-center gap-3 rounded-md cursor-grab active:cursor-grabbing transition-colors",
        isDragging && "opacity-40",
      )}
    >
      {isDropTarget && (
        <span
          className={cn(
            "pointer-events-none absolute inset-x-0 h-0.5 rounded-full bg-primary",
            reorder.dropBefore ? "-top-0.5" : "-bottom-0.5",
          )}
        />
      )}
      <div className="grow min-w-0">{children}</div>

      {isSidebarHidden && <span className="text-xs text-muted-foreground">Hidden</span>}
      {isDefault && <span className="text-xs text-muted-foreground">Default</span>}

      {/* Hidden native picker, opened from the menu. */}
      <input
        ref={colorInputRef}
        type="color"
        value={swatchValue}
        onChange={(e) => setCalendarColor(calendar.slug, e.target.value)}
        className="sr-only"
        aria-hidden
        tabIndex={-1}
      />

      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-7 w-7">
            <MoreHorizIcon className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onSelect={(e) => {
              e.preventDefault()
              setRenameValue(calendar.name ?? calendar.slug)
              setRenameOpen(true)
            }}
          >
            Rename…
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={isDefault}
            onClick={() => void setDefaultCalendar(calendar.slug)}
          >
            Set as default
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={(e) => {
              e.preventDefault()
              colorInputRef.current?.click()
            }}
          >
            Change color…
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!hasColorOverride}
            onClick={() => resetCalendarColor(calendar.slug)}
          >
            Reset color
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() =>
              isSidebarHidden ? restoreToSidebar(calendar.slug) : removeFromSidebar(calendar.slug)
            }
          >
            {isSidebarHidden ? "Show in sidebar" : "Remove from sidebar"}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename calendar</DialogTitle>
            <DialogDescription>
              Choose a display name for this calendar. It's stored locally and doesn't change
              anything on the server.
            </DialogDescription>
          </DialogHeader>
          <Input
            ghost={false}
            autoFocus
            value={renameValue}
            placeholder={calendar.name ?? calendar.slug}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                setCalendarName(calendar.slug, renameValue)
                setRenameOpen(false)
              }
            }}
          />
          <DialogFooter className="flex gap-2">
            <Button
              variant="secondary"
              disabled={!hasNameOverride}
              onClick={() => {
                resetCalendarName(calendar.slug)
                setRenameOpen(false)
              }}
            >
              Reset to default
            </Button>
            <Button
              onClick={() => {
                setCalendarName(calendar.slug, renameValue)
                setRenameOpen(false)
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
