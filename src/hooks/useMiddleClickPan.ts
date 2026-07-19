import { useEffect, useRef, useState, type RefObject } from "react"

export type PanAnchor = { x: number; y: number }

// No scroll within this radius of the anchor; beyond it, speed grows with
// distance (browser-style autoscroll). Tuned for a comfortable feel.
const DEAD_ZONE = 14
const SPEED = 0.16

/**
 * Middle-mouse-button ("scroll button") autoscroll for a scrollable element.
 * Click the wheel button to drop an anchor and enter pan mode; moving the mouse
 * away from the anchor scrolls the container in that direction (both axes),
 * faster the further you go. Any click, or Escape, exits. Returns the anchor
 * point while active (null otherwise) so the caller can render a pan indicator.
 */
export function useMiddleClickPan(ref: RefObject<HTMLElement | null>): PanAnchor | null {
  const [anchor, setAnchor] = useState<PanAnchor | null>(null)
  const anchorRef = useRef<PanAnchor | null>(null)
  const posRef = useRef<PanAnchor>({ x: 0, y: 0 })
  const rafRef = useRef<number | null>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return

    const stop = () => {
      anchorRef.current = null
      setAnchor(null)
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
      rafRef.current = null
      document.body.style.cursor = ""
    }

    const step = () => {
      const a = anchorRef.current
      const target = ref.current
      if (!a || !target) return
      const dx = posRef.current.x - a.x
      const dy = posRef.current.y - a.y
      const sx = Math.abs(dx) > DEAD_ZONE ? (dx - Math.sign(dx) * DEAD_ZONE) * SPEED : 0
      const sy = Math.abs(dy) > DEAD_ZONE ? (dy - Math.sign(dy) * DEAD_ZONE) * SPEED : 0
      if (sx || sy) target.scrollBy(sx, sy)
      rafRef.current = requestAnimationFrame(step)
    }

    const onDown = (e: MouseEvent) => {
      // Already panning: any press exits.
      if (anchorRef.current) {
        e.preventDefault()
        stop()
        return
      }
      // Otherwise only a middle-button press inside the element starts it.
      if (e.button !== 1) return
      if (!(e.target instanceof Node) || !el.contains(e.target)) return
      e.preventDefault()
      const a = { x: e.clientX, y: e.clientY }
      anchorRef.current = a
      posRef.current = a
      setAnchor(a)
      document.body.style.cursor = "all-scroll"
      rafRef.current = requestAnimationFrame(step)
    }
    const onMove = (e: MouseEvent) => {
      posRef.current = { x: e.clientX, y: e.clientY }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") stop()
    }
    // Suppress the OS middle-click default (autoscroll widget / X11 paste).
    const onAux = (e: MouseEvent) => {
      if (e.button === 1) e.preventDefault()
    }

    window.addEventListener("mousedown", onDown)
    window.addEventListener("mousemove", onMove)
    window.addEventListener("keydown", onKey)
    el.addEventListener("auxclick", onAux)
    return () => {
      window.removeEventListener("mousedown", onDown)
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("keydown", onKey)
      el.removeEventListener("auxclick", onAux)
      stop()
    }
  }, [ref])

  return anchor
}
