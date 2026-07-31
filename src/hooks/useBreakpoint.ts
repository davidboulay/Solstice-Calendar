import { useState, useEffect } from "react"

const breakpoints = {
  /** Below this the sidebar is dropped so the calendar keeps its width. Chosen
   * to fit the narrowest screens still in real use (1366×768 laptops, 1280×800
   * handhelds) with room to spare: 300px of sidebar plus a week grid. */
  sidebar: 900,
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
  "2xl": 1536,
} as const

type Breakpoint = keyof typeof breakpoints

export function useBreakpoint(breakpoint: Breakpoint): boolean {
  const [matches, setMatches] = useState(false)

  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${breakpoints[breakpoint]}px)`)
    setMatches(mq.matches)

    const handler = (e: MediaQueryListEvent) => setMatches(e.matches)
    mq.addEventListener("change", handler)
    return () => mq.removeEventListener("change", handler)
  }, [breakpoint])

  return matches
}
