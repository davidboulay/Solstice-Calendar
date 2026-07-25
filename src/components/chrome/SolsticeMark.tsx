import { cn } from "@/lib/utils"

/**
 * The Solstice mark: a red disc above a horizontal bar — the sun at the
 * solstice, the same two shapes the grid uses for the now-dot and now-line.
 * Geometry per the design handoff (§10) on a 100×100 box; nothing else — no
 * outline, no gradient. The bar takes --foreground so the silhouette reads in
 * both appearances (and in monochrome contexts the disc may too).
 */
export function SolsticeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" className={cn("shrink-0", className)} aria-hidden="true">
      <circle cx="50" cy="42" r="15" fill="var(--today)" />
      <rect x="16" y="62" width="68" height="5" fill="var(--foreground)" />
    </svg>
  )
}
