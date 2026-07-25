import { useEffect, useState } from "react"

/** Fired by the toolbar's Now/Today button after it recenters the view. */
export const NOW_PULSE_EVENT = "solstice:now-pulse"

/**
 * Counts Now/Today recenter pulses for ~2s of attention animation, resetting
 * to 0 afterwards. Each pulse increments the counter, so keying an animated
 * element on it replays the animation on every click.
 */
export function useNowPulse(enabled = true): number {
  const [pulse, setPulse] = useState(0)

  useEffect(() => {
    if (!enabled) return
    let timeout: ReturnType<typeof setTimeout> | undefined
    const onPulse = () => {
      setPulse((n) => n + 1)
      clearTimeout(timeout)
      timeout = setTimeout(() => setPulse(0), 2100)
    }
    window.addEventListener(NOW_PULSE_EVENT, onPulse)
    return () => {
      window.removeEventListener(NOW_PULSE_EVENT, onPulse)
      clearTimeout(timeout)
    }
  }, [enabled])

  return pulse
}
