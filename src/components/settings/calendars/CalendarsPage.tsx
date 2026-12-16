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
import { getProviderDisplayName, getProviderIcon } from "@/lib/providers"
import { cn } from "@/lib/utils"

import { CalendarIcon } from "@/icons/calendar"
import { ChevronDownIcon } from "@/icons/chevron-down"
import { ChevronUpIcon } from "@/icons/chevron-up"
import { MoreHorizIcon } from "@/icons/more-horiz"
import { PlusIcon } from "@/icons/plus"
import { RssIcon } from "@/icons/rss"

type Reorder = ReturnType<typeof useCalendarReorder>

export function CalendarsPage() {
  const { calendars, reorderCalendars, accountOrder, reorderAccounts } = useCalendars()
  const reorder = useCalendarReorder(calendars, reorderCalendars)
  const [showAdd, setShowAdd] = useState(false)

  // One group per account, in the left panel's order: the accounts the user
  // has ordered first, the rest after them as they come. Within a group, the
  // sidebar's order: own, shared, rooms, then subscriptions.
  const byAccount = new Map<string, Calendar[]>()
  for (const c of byCalendarPriority(calendars)) {
    const key = c.account ?? ""
    byAccount.set(key, [...(byAccount.get(key) ?? []), c])
  }
  const rank = (account: string) => {
    const i = accountOrder.indexOf(account)
    return i === -1 ? Number.POSITIVE_INFINITY : i
  }
  const groups = [...byAccount.entries()]
    .map(([account, cals], i) => ({ account, cals, i }))
    .sort((a, b) => rank(a.account) - rank(b.account) || a.i - b.i)
  const ordered = groups.map((g) => g.account)

  // Swap with the neighbour and save the whole order, so the left panel and
  // this page agree from then on.
  const move = (account: string, by: -1 | 1) => {
    const from = ordered.indexOf(account)
    const to = from + by
    if (from === -1 || to < 0 || to >= ordered.length) return
    const next = [...ordered]
    ;[next[from], next[to]] = [next[to], next[from]]
    reorderAccounts(next)
  }

  return (
    <div className="flex flex-col gap-6">
      {groups.length > 0 && (
        <div className="flex flex-col gap-4">
          {groups.map(({ account, cals }, i) => (
            <CalendarGroup
              key={account}
              account={account}
              calendars={cals}
              reorder={reorder}
              onUp={i > 0 ? () => move(account, -1) : undefined}
              onDown={i < groups.length - 1 ? () => move(account, 1) : undefined}
            />
          ))}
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
  account,
  calendars,
  reorder,
  onUp,
  onDown,
}: {
  account: string
  calendars: Calendar[]
  reorder: Reorder
  /** Move this account up or down; absent at the top or bottom. */
  onUp?: () => void
  onDown?: () => void
}) {
  const first = calendars[0]
  const provider = first?.provider ?? null
  const Icon = provider ? getProviderIcon(provider) : null
  const name = provider
    ? first?.account_name || first?.email || account
    : first?.account_name || "On this device"
  const kind = provider ? getProviderDisplayName(provider) : "Local calendars"
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-sm">
        {Icon ? (
          <Icon className="size-4 shrink-0" />
        ) : (
          <CalendarIcon className="size-4 shrink-0 text-muted-foreground" />
        )}
        <span className="truncate font-medium">{name}</span>
        {name !== kind && <span className="truncate text-muted-foreground">{kind}</span>}
        <span className="grow" />
        <MoveButton label={`Move ${name} up`} disabled={!onUp} onClick={onUp}>
          <ChevronUpIcon className="size-4" />
        </MoveButton>
        <MoveButton label={`Move ${name} down`} disabled={!onDown} onClick={onDown}>
          <ChevronDownIcon className="size-4" />
        </MoveButton>
      </div>
      <div className="flex flex-col gap-1">
        {calendars.map((calendar) => (
          <CalendarDropdownMenuWrapper
            key={calendar.slug}
            calendar={calendar}
            group={account}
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

function MoveButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string
  disabled: boolean
  onClick?: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 text-muted-foreground"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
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
