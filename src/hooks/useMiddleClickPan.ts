import { useEffect, useRef, useState, type RefObject } from "react"

/**
 * Grab-pan (hand tool) with the middle mouse button. Press and hold the wheel
 * button over the element, then drag: the content follows the pointer 1:1 on
 * both axes (no acceleration — direct and predictable). Releasing the button
 * (or Escape) stops. Returns whether a pan is in progress so the caller can
 * show a pan cursor.
 */
export function useMiddleClickPan(ref: RefObject<HTMLElement | null>): boolean {
  const [active, setActive] = useState(false)
  const activeRef = useRef(false)
  const lastRef = useRef({ x: 0, y: 0 })

  useEffect(() => {
    const el = ref.current
    if (!el) return

    const start = (x: number, y: number) => {
      activeRef.current = true
      lastRef.current = { x, y }
      setActive(true)
      document.body.style.cursor = "grabbing"
    }
    const stop = () => {
      if (!activeRef.current) return
      activeRef.current = false
      setActive(false)
      document.body.style.cursor = ""
    }

    const onDown = (e: MouseEvent) => {
      if (e.button !== 1) return // middle button only
      if (!(e.target instanceof Node) || !el.contains(e.target)) return
      e.preventDefault()
      start(e.clientX, e.clientY)
    }
    const onMove = (e: MouseEvent) => {
      if (!activeRef.current) return
      const dx = e.clientX - lastRef.current.x
      const dy = e.clientY - lastRef.current.y
      lastRef.current = { x: e.clientX, y: e.clientY }
      // Content follows the hand: dragging right reveals content to the left.
      ref.current?.scrollBy(-dx, -dy)
    }
    const onUp = (e: MouseEvent) => {
      if (e.button === 1) stop()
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
    window.addEventListener("mouseup", onUp)
    window.addEventListener("keydown", onKey)
    el.addEventListener("auxclick", onAux)
    return () => {
      window.removeEventListener("mousedown", onDown)
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
      window.removeEventListener("keydown", onKey)
      el.removeEventListener("auxclick", onAux)
      document.body.style.cursor = ""
    }
  }, [ref])

  return active
}
