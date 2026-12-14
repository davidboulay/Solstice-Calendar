import { DependencyList, useEffect, useRef } from "react"

/** Runs `callback` once `deps` have stopped changing for `delay` ms. Skips the
 * first render. A pending run is cancelled on unmount, not flushed: the
 * component is gone, so its callback has nothing left to update. */
export const useDebouncedEffect = (callback: () => void, deps: DependencyList, delay: number) => {
  const isFirstRender = useRef(true)

  useEffect(() => {
    // Skip on first render
    if (isFirstRender.current) {
      isFirstRender.current = false
      return
    }

    const timeout = setTimeout(callback, delay)
    return () => clearTimeout(timeout)
  }, deps)
}
