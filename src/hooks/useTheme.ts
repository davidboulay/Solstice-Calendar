import { emit, listen } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { useEffect, useRef, useState } from "react"
import { z } from "zod"

import { rpc } from "@/rpc"
import { ACCENT_CHANGED, APPEARANCE_CHANGED, PALETTE_CHANGED } from "@/rpc/events"

import { useLocalStorage } from "@/hooks/useLocalStorage"

import {
  type Appearance,
  PALETTES,
  type Palette,
  type ResolvedAppearance,
  accentValue,
  themeId,
} from "@/themes/manifest"

const appearanceSchema = z.enum(["light", "dark", "system"])
const paletteSchema = z.enum(PALETTES)
const accentSchema = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i)
  .nullable()

function systemPrefersDark(): boolean {
  return window.matchMedia("(prefers-color-scheme: dark)").matches
}

// Single mutator for the appearance. localStorage is a flash-prevention cache
// (read by the inline script in index.html); ~/.config/…/config.toml (via
// rpc.config) is canonical. Every set goes through `setAppearance` below —
// nothing else writes either store. On mount we reconcile from TOML.
export function useTheme() {
  const [appearance, setAppearanceLocal] = useLocalStorage(
    "appearance",
    appearanceSchema,
    // Solstice Day by default; Night and "follow the system" are opt-in.
    "light" as Appearance,
  )
  const appearanceRef = useRef(appearance)
  appearanceRef.current = appearance
  const [palette, setPaletteLocal] = useLocalStorage(
    "palette",
    paletteSchema,
    "solstice" as Palette,
  )
  const paletteRef = useRef(palette)
  paletteRef.current = palette
  // A custom accent replacing the palette's own (null: the palette's).
  const [accent, setAccentLocal] = useLocalStorage("accent", accentSchema, null)
  const accentRef = useRef(accent)
  accentRef.current = accent

  // Live OS dark-mode state, tracked both via the webview's media query and
  // Tauri's window theme events (whichever the platform actually delivers).
  const [systemDark, setSystemDark] = useState(systemPrefersDark)
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)")
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq.addEventListener("change", onChange)
    const unlisten = getCurrentWindow().onThemeChanged(({ payload }) => {
      setSystemDark(payload === "dark")
    })
    return () => {
      mq.removeEventListener("change", onChange)
      void unlisten.then((fn) => fn())
    }
  }, [])

  const resolved: ResolvedAppearance =
    appearance === "system" ? (systemDark ? "dark" : "light") : appearance

  useEffect(() => {
    document.body.dataset.theme = themeId(palette, resolved)
    // Window chrome (titlebar / DWM / GTK CSD) follows the OS light/dark
    // setting, independent of the in-app choice.
    void getCurrentWindow().setTheme(null)
  }, [palette, resolved])

  // An inline --today on <body> wins over the theme file's value; scoped
  // previews (data-theme on their own box) keep the palette's unless given it.
  useEffect(() => {
    if (accent) document.body.style.setProperty("--today", accentValue(accent, resolved))
    else document.body.style.removeProperty("--today")
  }, [accent, resolved])

  // Reconcile with TOML on mount (TOML wins on conflict).
  useEffect(() => {
    let cancelled = false
    void rpc.config.get_appearance().then((toml) => {
      if (cancelled) return
      const parsed = appearanceSchema.safeParse(toml)
      if (parsed.success && parsed.data !== appearanceRef.current) {
        setAppearanceLocal(parsed.data)
      }
    })
    void rpc.config.get_palette().then((toml) => {
      if (cancelled) return
      const parsed = paletteSchema.safeParse(toml)
      if (parsed.success && parsed.data !== paletteRef.current) {
        setPaletteLocal(parsed.data)
      }
    })
    void rpc.config.get_accent().then((toml) => {
      if (cancelled) return
      const parsed = accentSchema.safeParse(toml ?? null)
      if (parsed.success && parsed.data !== accentRef.current) {
        setAccentLocal(parsed.data)
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Cross-window sync. Don't re-emit — would loop.
  useEffect(() => {
    const unlistenPromise = listen<Appearance>(APPEARANCE_CHANGED, (event) => {
      const parsed = appearanceSchema.safeParse(event.payload)
      if (parsed.success && parsed.data !== appearanceRef.current) {
        setAppearanceLocal(parsed.data)
      }
    })
    const unlistenPalette = listen<Palette>(PALETTE_CHANGED, (event) => {
      const parsed = paletteSchema.safeParse(event.payload)
      if (parsed.success && parsed.data !== paletteRef.current) {
        setPaletteLocal(parsed.data)
      }
    })
    const unlistenAccent = listen<string | null>(ACCENT_CHANGED, (event) => {
      const parsed = accentSchema.safeParse(event.payload)
      if (parsed.success && parsed.data !== accentRef.current) {
        setAccentLocal(parsed.data)
      }
    })
    return () => {
      void unlistenPromise.then((fn) => fn())
      void unlistenPalette.then((fn) => fn())
      void unlistenAccent.then((fn) => fn())
    }
  }, [])

  const setAppearance = (a: Appearance) => {
    setAppearanceLocal(a)
    void rpc.config
      .set_appearance(a)
      .then(() => {
        void emit(APPEARANCE_CHANGED, a)
      })
      .catch((err) => {
        console.error("Failed to persist appearance:", err)
      })
  }

  const setPalette = (p: Palette) => {
    setPaletteLocal(p)
    void rpc.config
      .set_palette(p)
      .then(() => {
        void emit(PALETTE_CHANGED, p)
      })
      .catch((err) => {
        console.error("Failed to persist palette:", err)
      })
  }

  const setAccent = (hex: string | null) => {
    setAccentLocal(hex)
    void rpc.config
      .set_accent(hex)
      .then(() => {
        void emit(ACCENT_CHANGED, hex)
      })
      .catch((err) => {
        console.error("Failed to persist accent:", err)
      })
  }

  // The mod+shift+t shortcut: flip between light and dark (an explicit choice,
  // leaving "system" mode).
  const toggleTheme = () => {
    setAppearance(resolved === "dark" ? "light" : "dark")
  }

  return {
    appearance,
    resolved,
    setAppearance,
    toggleTheme,
    palette,
    setPalette,
    accent,
    setAccent,
  }
}
