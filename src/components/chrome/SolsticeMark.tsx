import { cn } from "@/lib/utils"

/**
 * The Solstice mark, "Apex": the sun at the highest point of its arc (which is
 * what a solstice is), white on the Solstice red tile. Same drawing as the app icon
 * (src-tauri/icons/master.svg) on a 100×100 box; flat shapes only, so it stays
 * sharp down to 16px.
 */
export function SolsticeMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 100 100" className={cn("shrink-0", className)} aria-hidden="true">
      {/* Always the Solstice red, like the app and tray icons, whatever the theme. */}
      <rect width="100" height="100" rx="22" fill="#b0392a" />
      <path
        d="M20 74 Q50 6 80 74"
        fill="none"
        stroke="#ffffff"
        strokeWidth="7"
        strokeLinecap="round"
        strokeOpacity="0.55"
      />
      <circle cx="50" cy="40" r="11" fill="#ffffff" />
    </svg>
  )
}
