import { useEffect, useRef } from "react"
import { createPortal } from "react-dom"

/**
 * A 4-way pan cursor shown while middle-click grab-panning. It follows the
 * pointer via direct style writes (no React state per move), so panning never
 * re-renders the calendar behind it.
 */
export function PanCursor({ active }: { active: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const posRef = useRef({ x: 0, y: 0 })

  useEffect(() => {
    const track = (e: MouseEvent) => {
      posRef.current = { x: e.clientX, y: e.clientY }
      const el = ref.current
      if (el) el.style.transform = `translate(${e.clientX}px, ${e.clientY}px) translate(-50%, -50%)`
    }
    window.addEventListener("mousemove", track)
    return () => window.removeEventListener("mousemove", track)
  }, [])

  if (!active) return null

  const { x, y } = posRef.current
  return createPortal(
    <div
      ref={ref}
      className="fixed left-0 top-0 z-[100] pointer-events-none"
      style={{ transform: `translate(${x}px, ${y}px) translate(-50%, -50%)` }}
      aria-hidden
    >
      <div className="size-9 rounded-full bg-foreground/70 shadow-lg flex items-center justify-center text-background">
        <svg
          viewBox="0 0 24 24"
          className="size-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M12 2v20M2 12h20M12 2 9 5m3-3 3 3M12 22l-3-3m3 3 3-3M2 12l3-3m-3 3 3 3M22 12l-3-3m3 3-3 3" />
        </svg>
      </div>
    </div>,
    document.body,
  )
}
