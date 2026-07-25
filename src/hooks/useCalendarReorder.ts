import { useRef, useState } from "react"

import type { Calendar } from "@/lib/cal-source"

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
  // Whether the drop would land above (before) or below (after) the hovered row.
  const [dropBefore, setDropBefore] = useState(true)
  const dragRef = useRef<{ over: string | null; before: boolean } | null>(null)

  const commit = (groupCals: Calendar[], fromSlug: string, toSlug: string, before: boolean) => {
    if (fromSlug === toSlug) return
    const groupSlugs = groupCals.map((c) => c.slug)
    if (groupSlugs.indexOf(fromSlug) === -1 || groupSlugs.indexOf(toSlug) === -1) return
    const next = groupSlugs.filter((s) => s !== fromSlug)
    let insertAt = next.indexOf(toSlug)
    if (!before) insertAt += 1
    next.splice(insertAt, 0, fromSlug)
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
        dragRef.current = { over: null, before: true }
        setDragSlug(slug)
        document.body.style.userSelect = "none"
      }
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null
      const row = el?.closest("[data-cal-slug]") as HTMLElement | null
      const overSlug = row?.getAttribute("data-cal-slug") ?? null
      const overGroup = row?.getAttribute("data-cal-group") ?? null
      if (row && overSlug && overGroup === group && overSlug !== slug) {
        // Above the row's midline → insert before it; below → after.
        const rect = row.getBoundingClientRect()
        const before = ev.clientY < rect.top + rect.height / 2
        if (dragRef.current) {
          dragRef.current.over = overSlug
          dragRef.current.before = before
        }
        setDragOverSlug(overSlug)
        setDropBefore(before)
      } else {
        if (dragRef.current) dragRef.current.over = null
        setDragOverSlug(null)
      }
    }

    const onUp = () => {
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
      document.body.style.userSelect = ""
      const session = dragRef.current
      dragRef.current = null
      setDragSlug(null)
      setDragOverSlug(null)
      if (started && session?.over) commit(groupCals, slug, session.over, session.before)
    }

    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
  }

  const rowProps = (slug: string, group: string, groupCals: Calendar[]) => ({
    "data-cal-slug": slug,
    "data-cal-group": group,
    onMouseDown: (e: React.MouseEvent) => beginDrag(e, slug, group, groupCals),
  })

  return { dragSlug, dragOverSlug, dropBefore, rowProps }
}
