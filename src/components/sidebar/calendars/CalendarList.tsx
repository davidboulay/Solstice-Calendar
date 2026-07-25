import { useState } from "react"

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"

import type { Calendar } from "@/rpc/bindings"

import { useCalendars } from "@/contexts/CalendarStateContext"

import { useCalendarReorder } from "@/hooks/useCalendarReorder"
import { getCalendarColor } from "@/lib/calendar-styles"
import { cn } from "@/lib/utils"

import { CheckIcon } from "@/icons/check"
import { ChevronDownIcon } from "@/icons/chevron-down"
import { CloseIcon } from "@/icons/close"
import { EyeIcon } from "@/icons/eye"
import { EyeClosedIcon } from "@/icons/eye-closed"

const COLLAPSED_KEY = "collapsedCalendarGroups"

// Swatches offered in the calendar right-click menu (Google/Fantastical-like).
const COLOR_PALETTE = [
  "#4285f4",
  "#7986cb",
  "#33b679",
  "#0b8043",
  "#f4511e",
  "#e67c73",
  "#d50000",
  "#f6bf26",
  "#f09300",
  "#8e24aa",
  "#616161",
  "#3f51b5",
]

export function CalendarList() {
  const {
    calendars,
    isLoadingCalendars,
    hiddenCalendarSlugs,
    toggleCalendarVisibility,
    isolatedSlug,
    toggleIsolate,
    accountNameOverrides,
    sidebarHiddenSlugs,
    removeFromSidebar,
    reorderCalendars,
    calendarColorOverrides,
    setCalendarColor,
    resetCalendarColor,
  } = useCalendars()

  const { dragSlug, dragOverSlug, dropBefore, rowProps } = useCalendarReorder(
    calendars,
    reorderCalendars,
  )

  // Which account groups are collapsed (persisted across sessions).
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set<string>(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]"))
    } catch {
      return new Set()
    }
  })
  const toggleCollapsed = (account: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(account)) next.delete(account)
      else next.add(account)
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]))
      } catch {}
      return next
    })
  }

  if (isLoadingCalendars) {
    return <div className="grow" />
  }

  if (calendars.length === 0) {
    return null
  }

  // Group by account so the list reads like Google Calendar's "My calendars" /
  // "Other calendars" sections. Calendars without an account (e.g. local) fall
  // into an untitled group rendered without a header.
  const groups = new Map<string, Calendar[]>()
  for (const calendar of calendars) {
    // Calendars the user removed from the sidebar are recoverable from
    // Settings → Calendars, so keep them out of the panel entirely here.
    if (sidebarHiddenSlugs.has(calendar.slug)) continue
    const key = calendar.account ?? ""
    const list = groups.get(key) ?? []
    list.push(calendar)
    groups.set(key, list)
  }

  if (groups.size === 0) {
    return <div className="grow" />
  }

  return (
    <div className="grow overflow-auto select-none px-3 py-2 flex flex-col gap-4">
      {[...groups.entries()].map(([account, cals]) => {
        // Render in the user's persisted order (drag-reorderable); visibility
        // no longer moves rows, so a hidden calendar stays in place and a
        // restored one returns to exactly where it was.
        const isCollapsed = !!account && collapsed.has(account)
        return (
          <div key={account || "__local"} className="flex flex-col gap-0.5">
            {account && (
              <button
                type="button"
                onClick={() => toggleCollapsed(account)}
                aria-expanded={!isCollapsed}
                className="flex items-center gap-1 px-1 pb-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                <ChevronDownIcon
                  className={cn(
                    "size-3.5 shrink-0 transition-transform",
                    isCollapsed && "-rotate-90",
                  )}
                />
                <span className="truncate">
                  {accountNameOverrides[account] ?? cals[0]?.email ?? account}
                </span>
              </button>
            )}
            {!isCollapsed &&
              cals.map((calendar) => {
                const isHidden = hiddenCalendarSlugs.has(calendar.slug)
                const isIsolated = isolatedSlug === calendar.slug
                const color = getCalendarColor(calendar)
                const isDragging = dragSlug === calendar.slug
                const isDropTarget = dragOverSlug === calendar.slug && dragSlug !== calendar.slug
                return (
                  <ContextMenu key={calendar.slug}>
                    <ContextMenuTrigger asChild>
                      <div
                        {...rowProps(calendar.slug, account, cals)}
                        className={cn(
                          "group relative flex items-center gap-2.5 rounded-md px-1 py-1.5 transition-colors cursor-grab active:cursor-grabbing hover:bg-hover",
                          isDragging && "opacity-40",
                        )}
                      >
                        {isDropTarget && (
                          <span
                            className={cn(
                              "pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-primary",
                              dropBefore ? "-top-px" : "-bottom-px",
                            )}
                          />
                        )}
                        {/* Only the checkbox toggles visibility. The name is a plain
                        label so clicking it never hides the calendar, and so the
                        row's native drag can start from anywhere on it. */}
                        <button
                          type="button"
                          onClick={() => toggleCalendarVisibility(calendar.slug)}
                          aria-label={isHidden ? "Show calendar" : "Hide calendar"}
                          aria-pressed={!isHidden}
                          className="shrink-0"
                        >
                          <span
                            className={cn(
                              "size-4 grid place-content-center rounded-xs border transition-colors",
                              isHidden ? "border-input" : "border-transparent",
                            )}
                            style={
                              isHidden ? undefined : { backgroundColor: color, borderColor: color }
                            }
                          >
                            {!isHidden && <CheckIcon className="size-3.5 text-white" />}
                          </span>
                        </button>
                        <span
                          className={cn(
                            "min-w-0 grow text-sm font-medium truncate transition-colors",
                            isHidden ? "text-muted-foreground" : "text-foreground",
                          )}
                        >
                          {calendar.name ?? calendar.slug}
                        </span>
                        <button
                          type="button"
                          onClick={() => toggleIsolate(calendar.slug)}
                          title={isIsolated ? "Show all calendars" : "Show only this calendar"}
                          aria-label={isIsolated ? "Show all calendars" : "Show only this calendar"}
                          aria-pressed={isIsolated}
                          className={cn(
                            "shrink-0 grid place-content-center rounded-xs p-0.5 transition-colors",
                            isIsolated
                              ? "text-foreground"
                              : "text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground",
                          )}
                        >
                          {isIsolated ? (
                            <EyeIcon className="size-4" />
                          ) : (
                            <EyeClosedIcon className="size-4" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => removeFromSidebar(calendar.slug)}
                          title="Remove from sidebar (restore in Settings → Calendars)"
                          aria-label="Remove from sidebar"
                          className="shrink-0 grid place-content-center rounded-xs p-0.5 text-muted-foreground opacity-0 transition-colors group-hover:opacity-100 hover:text-foreground"
                        >
                          <CloseIcon className="size-4" />
                        </button>
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="w-56">
                      <ContextMenuLabel className="text-xs text-muted-foreground">
                        Color
                      </ContextMenuLabel>
                      <div className="grid grid-cols-6 gap-1 px-2 pb-1.5 pt-0.5">
                        {COLOR_PALETTE.map((c) => {
                          const active = color.toLowerCase() === c.toLowerCase()
                          return (
                            <button
                              key={c}
                              type="button"
                              onClick={() => setCalendarColor(calendar.slug, c)}
                              aria-label={`Set color ${c}`}
                              className={cn(
                                "size-5 rounded-full border border-black/10 grid place-content-center",
                                active &&
                                  "ring-2 ring-offset-1 ring-offset-popover ring-foreground",
                              )}
                              style={{ backgroundColor: c }}
                            >
                              {active && <CheckIcon className="size-3 text-white" />}
                            </button>
                          )
                        })}
                      </div>
                      {calendarColorOverrides[calendar.slug] && (
                        <ContextMenuItem onSelect={() => resetCalendarColor(calendar.slug)}>
                          Reset color
                        </ContextMenuItem>
                      )}
                      <ContextMenuSeparator />
                      <ContextMenuItem onSelect={() => toggleIsolate(calendar.slug)}>
                        {isIsolated ? "Show all calendars" : "Show only this calendar"}
                      </ContextMenuItem>
                      <ContextMenuItem onSelect={() => toggleCalendarVisibility(calendar.slug)}>
                        {isHidden ? "Show calendar" : "Hide calendar"}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        variant="destructive"
                        onSelect={() => removeFromSidebar(calendar.slug)}
                      >
                        Remove from sidebar
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                )
              })}
          </div>
        )
      })}
    </div>
  )
}
