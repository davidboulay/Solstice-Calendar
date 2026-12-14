import { useState, useEffect } from "react"

const breakpoints = {
  /** At or above this the event panel docks beside the grid (sidebar 272 +
   * panel 360 + a week that still reads); below it the panel is a sheet. */
  inspector: 1200,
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
