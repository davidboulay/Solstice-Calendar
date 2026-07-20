import { useRef, useState } from "react"

import type { Calendar } from "@/rpc/bindings"

/** Rebuild the global slug order after reordering one group in place. Slugs in
 * the reordered group are re-emitted in their new order at the same slots; every
 * other calendar keeps its position. */
function rebuildOrder(allSlugs: string[], groupSlugs: string[], newGroupOrder: string[]): string[] {
  const groupSet = new Set(groupSlugs)
  const queue = [...newGroupOrder]
  return allSlugs.map((s) => (groupSet.has(s) ? (queue.shift() ?? s) : s))
}

/**
 * Pointer-based drag reorder shared by the sidebar and the Calendars settings.
 * Native HTML5 drag-and-drop doesn't initiate reliably in the WebKitGTK webview,
 * so we track the pointer over rows tagged with `data-cal-slug` /
 * `data-cal-group` and reorder within the same group only.
 *
 * Usage: spread the returned `rowProps(slug, group, groupCals)` onto each row
 * and read `dragSlug` / `dragOverSlug` for visual feedback.
 */
export function useCalendarReorder(
  allCalendars: Calendar[],
  reorderCalendars: (orderedSlugs: string[]) => void,
) {
  const [dragSlug, setDragSlug] = useState<string | null>(null)
  const [dragOverSlug, setDragOverSlug] = useState<string | null>(null)
  const dragRef = useRef<{ over: string | null } | null>(null)

  const commit = (groupCals: Calendar[], fromSlug: string, toSlug: string) => {
    if (fromSlug === toSlug) return
    const groupSlugs = groupCals.map((c) => c.slug)
    const from = groupSlugs.indexOf(fromSlug)
    const to = groupSlugs.indexOf(toSlug)
    if (from === -1 || to === -1) return
    const next = [...groupSlugs]
    next.splice(from, 1)
    next.splice(to, 0, fromSlug)
    reorderCalendars(
      rebuildOrder(
        allCalendars.map((c) => c.slug),
        groupSlugs,
        next,
      ),
    )
  }

  const beginDrag = (e: React.MouseEvent, slug: string, group: string, groupCals: Calendar[]) => {
    if (e.button !== 0) return
    // Clicks on inner buttons keep their own behavior.
    if ((e.target as HTMLElement).closest("button")) return
    const startY = e.clientY
    const startX = e.clientX
    let started = false

    const onMove = (ev: MouseEvent) => {
      if (!started) {
        if (Math.abs(ev.clientY - startY) < 4 && Math.abs(ev.clientX - startX) < 4) return
        started = true
        dragRef.current = { over: null }
        setDragSlug(slug)
        document.body.style.userSelect = "none"
      }
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null
      const row = el?.closest("[data-cal-slug]")
      const overSlug = row?.getAttribute("data-cal-slug") ?? null
      const overGroup = row?.getAttribute("data-cal-group") ?? null
      if (overSlug && overGroup === group && overSlug !== slug) {
        if (dragRef.current) dragRef.current.over = overSlug
        setDragOverSlug(overSlug)
      } else {
        if (dragRef.current) dragRef.current.over = null
        setDragOverSlug(null)
      }
    }

    const onUp = () => {
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
      document.body.style.userSelect = ""
      const over = dragRef.current?.over ?? null
      dragRef.current = null
      setDragSlug(null)
      setDragOverSlug(null)
      if (started && over) commit(groupCals, slug, over)
    }

    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
  }

  const rowProps = (slug: string, group: string, groupCals: Calendar[]) => ({
    "data-cal-slug": slug,
    "data-cal-group": group,
    onMouseDown: (e: React.MouseEvent) => beginDrag(e, slug, group, groupCals),
  })

  return { dragSlug, dragOverSlug, rowProps }
}
