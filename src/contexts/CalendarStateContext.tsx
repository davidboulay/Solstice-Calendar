import { emit, listen } from "@tauri-apps/api/event"
import {
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { z } from "zod"

import { rpc } from "@/rpc"
import {
  CALENDAR_COLOR_OVERRIDES_CHANGED,
  CALENDAR_DATA_CHANGED,
  CALENDAR_NAME_OVERRIDES_CHANGED,
  ACCOUNT_ORDER_CHANGED,
  CALENDAR_ORDER_CHANGED,
  SIDEBAR_HIDDEN_CHANGED,
} from "@/rpc/events"

import { useLocalStorage } from "@/hooks/useLocalStorage"
import type { Calendar } from "@/lib/cal-source"
import { loadCalendars } from "@/lib/cal-source"
import { logger } from "@/lib/logger"
import { reportFrontendError } from "@/lib/report-error"

// --- Calendars context (changes rarely) ---

interface CalendarsContextType {
  calendars: Calendar[]
  isLoadingCalendars: boolean
  reloadCalendars: () => Promise<void>
  /** Slugs of calendars the user has hidden from the views. */
  hiddenCalendarSlugs: Set<string>

  /** Un-hide a calendar (checkbox, isolation, or panel removal). True if it was
   * hidden and is now visible. */
  revealCalendar: (slug: string) => boolean
  toggleCalendarVisibility: (slug: string) => void
  /** Slug of the calendar currently isolated (only it visible), or null. */
  isolatedSlug: string | null
  /** Show only this calendar, or release with null. */
  isolateCalendar: (slug: string | null) => void
  /** Capture which calendars are shown/hidden and what's isolated. */
  visibilitySnapshot: () => { hidden: string[]; isolated: string | null }
  restoreVisibility: (snap: { hidden: string[]; isolated: string | null }) => void
  /**
   * Toggle "isolate" for a calendar: when turned on, only that calendar is
   * shown and all others hidden; when turned off, the prior visibility set is
   * restored.
   */
  toggleIsolate: (slug: string) => void
  /** Local color overrides keyed by calendar slug (persisted, applied on top
   * of the server-provided color). */
  calendarColorOverrides: Record<string, string>
  setCalendarColor: (slug: string, color: string) => void
  resetCalendarColor: (slug: string) => void
  /** Local display-name overrides keyed by calendar slug (persisted, shown in
   * place of the provider-supplied name, which is often odd — e.g. Google's
   * primary calendar is named after your email). */
  calendarNameOverrides: Record<string, string>
  setCalendarName: (slug: string, name: string) => void
  resetCalendarName: (slug: string) => void
  /** Set an account's display name (persisted on the account itself; shown as
   * the sidebar group label). An empty name resets to the account's address. */
  setAccountName: (accountId: string, name: string) => Promise<void>
  /** Persisted sidebar order (calendar slugs). `calendars` is sorted by it;
   * unknown slugs fall to the end in their natural order. */
  calendarOrder: string[]
  /** Persist a new order. Pass the full list of slugs in the desired order. */
  reorderCalendars: (orderedSlugs: string[]) => void
  /** Persisted display order of the account groups (account ids); groups not
   * listed keep their natural order after the listed ones. */
  accountOrder: string[]
  reorderAccounts: (orderedAccountIds: string[]) => void
  /** Calendars fully removed from the left panel (distinct from the
   * show/hide *visibility* toggle). Still recoverable from Settings. */
  sidebarHiddenSlugs: Set<string>
  /** Remove a calendar from the left panel entirely. */
  removeFromSidebar: (slug: string) => void
  /** Bring a removed calendar back into the left panel. */
  restoreToSidebar: (slug: string) => void
}

const CalendarsContext = createContext({} as CalendarsContextType)

export function useCalendars() {
  return useContext(CalendarsContext)
}

// --- Navigation context (changes on every date navigation) ---

interface CalendarNavigationContextType {
  activeDate: Date
  setActiveDate: (date: Date) => void
  navigateToDate: (date: Date) => Promise<void>
  registerScrollToDate: (fn: (date: Date, behavior?: ScrollBehavior) => void) => void
  /** Registered by the week view; scrolls the time grid to the current hour. */
  registerScrollToNow: (fn: (() => void) | null) => void
  scrollToNow: () => void
  /** Whether the current-time line is within the time grid's viewport (week/3-Day). */
  nowLineVisible: boolean
  setNowLineVisible: (visible: boolean) => void
  isNavigating: () => boolean
  setIsNavigating: (value: boolean) => void
}

const CalendarNavigationContext = createContext({} as CalendarNavigationContextType)

export function useCalendarNavigation() {
  return useContext(CalendarNavigationContext)
}

/** @deprecated Use useCalendars() or useCalendarNavigation() directly */
export function useCalendarState() {
  const calendars = useCalendars()
  const navigation = useCalendarNavigation()
  return { ...calendars, ...navigation }
}

// --- Provider ---

interface CalendarStateProviderProps {
  children: ReactNode
  initialCalendars?: Calendar[]
  initialDate?: Date
}

export function CalendarStateProvider({
  children,
  initialCalendars,
  initialDate,
}: CalendarStateProviderProps) {
  const [activeDate, setActiveDate] = useState<Date>(() => initialDate ?? new Date())
  const [baseCalendars, setBaseCalendars] = useState<Calendar[]>(() => initialCalendars ?? [])
  const [isLoadingCalendars, setIsLoadingCalendars] = useState(() => initialCalendars === undefined)

  // Local, user-set color overrides applied on top of the server color.
  const [calendarColorOverrides, setColorOverrides] = useLocalStorage(
    "calendarColorOverrides",
    z.record(z.string(), z.string()),
    {} as Record<string, string>,
  )

  // Local, user-set display-name overrides applied on top of the provider name.
  const [calendarNameOverrides, setNameOverrides] = useLocalStorage(
    "calendarNameOverrides",
    z.record(z.string(), z.string()),
    {} as Record<string, string>,
  )

  // Persisted sidebar order (slugs). Calendars are sorted by this so a manual
  // drag-reorder sticks across reloads; anything not in the list keeps its
  // natural order at the end (new calendars append).
  const [calendarOrder, setCalendarOrder] = useLocalStorage(
    "calendarOrder",
    z.array(z.string()),
    [] as string[],
  )

  const calendars = useMemo(() => {
    const withOverrides = baseCalendars.map((c) => {
      const color = calendarColorOverrides[c.slug]
      const name = calendarNameOverrides[c.slug]?.trim()
      if (!color && !name) return c
      return { ...c, ...(color ? { color } : {}), ...(name ? { name } : {}) }
    })
    if (calendarOrder.length === 0) return withOverrides
    const rank = new Map(calendarOrder.map((slug, i) => [slug, i]))
    // Stable sort: known slugs by saved rank, unknown ones after, preserving
    // their original relative order.
    return withOverrides
      .map((c, i) => ({ c, i }))
      .sort((a, b) => {
        const ra = rank.get(a.c.slug) ?? Number.POSITIVE_INFINITY
        const rb = rank.get(b.c.slug) ?? Number.POSITIVE_INFINITY
        return ra === rb ? a.i - b.i : ra - rb
      })
      .map(({ c }) => c)
  }, [baseCalendars, calendarColorOverrides, calendarNameOverrides, calendarOrder])

  const reorderCalendars = useCallback(
    (orderedSlugs: string[]) => {
      setCalendarOrder(orderedSlugs)
      void emit(CALENDAR_ORDER_CHANGED, orderedSlugs)
    },
    [setCalendarOrder],
  )

  // Display order of the account GROUPS in the left panel (account ids).
  // Groups the user hasn't ordered keep their natural (backend) order after
  // the ordered ones.
  const [accountOrder, setAccountOrder] = useLocalStorage(
    "accountOrder",
    z.array(z.string()),
    [] as string[],
  )
  const reorderAccounts = useCallback(
    (orderedAccountIds: string[]) => {
      setAccountOrder(orderedAccountIds)
      void emit(ACCOUNT_ORDER_CHANGED, orderedAccountIds)
    },
    [setAccountOrder],
  )

  // Calendars removed from the left panel entirely (distinct from the
  // visibility toggle). Recoverable from the Calendars settings tab.
  const [sidebarHiddenList, setSidebarHiddenList] = useLocalStorage(
    "sidebarHiddenCalendars",
    z.array(z.string()),
    [] as string[],
  )
  const sidebarHiddenSlugs = useMemo(() => new Set(sidebarHiddenList), [sidebarHiddenList])

  const removeFromSidebar = useCallback(
    (slug: string) => {
      const next = sidebarHiddenList.includes(slug)
        ? sidebarHiddenList
        : [...sidebarHiddenList, slug]
      setSidebarHiddenList(next)
      void emit(SIDEBAR_HIDDEN_CHANGED, next)
    },
    [sidebarHiddenList, setSidebarHiddenList],
  )
  const restoreToSidebar = useCallback(
    (slug: string) => {
      const next = sidebarHiddenList.filter((s) => s !== slug)
      setSidebarHiddenList(next)
      void emit(SIDEBAR_HIDDEN_CHANGED, next)
    },
    [sidebarHiddenList, setSidebarHiddenList],
  )

  const setCalendarColor = useCallback(
    (slug: string, color: string) => {
      const next = { ...calendarColorOverrides, [slug]: color }
      setColorOverrides(next)
      void emit(CALENDAR_COLOR_OVERRIDES_CHANGED, next)
    },
    [calendarColorOverrides, setColorOverrides],
  )
  const resetCalendarColor = useCallback(
    (slug: string) => {
      const next = { ...calendarColorOverrides }
      delete next[slug]
      setColorOverrides(next)
      void emit(CALENDAR_COLOR_OVERRIDES_CHANGED, next)
    },
    [calendarColorOverrides, setColorOverrides],
  )

  const setCalendarName = useCallback(
    (slug: string, name: string) => {
      const next = { ...calendarNameOverrides }
      const trimmed = name.trim()
      if (trimmed) next[slug] = trimmed
      else delete next[slug]
      setNameOverrides(next)
      void emit(CALENDAR_NAME_OVERRIDES_CHANGED, next)
    },
    [calendarNameOverrides, setNameOverrides],
  )
  const resetCalendarName = useCallback(
    (slug: string) => {
      const next = { ...calendarNameOverrides }
      delete next[slug]
      setNameOverrides(next)
      void emit(CALENDAR_NAME_OVERRIDES_CHANGED, next)
    },
    [calendarNameOverrides, setNameOverrides],
  )

  // Account display names live on the engine account (they survive
  // reconnects and are what the sidebar group headers show). An empty name
  // resets to the account's address.
  const setAccountName = useCallback(
    async (accountId: string, name: string) => {
      const trimmed = name.trim()
      const fallback = baseCalendars.find((c) => c.account === accountId)?.email ?? accountId
      await rpc.engine.rename_account(accountId, trimmed || fallback)
      // Names flow through the calendar list; nudge every window to reload it.
      await loadCalendarsFromStore()
      await emit(CALENDAR_DATA_CHANGED, null)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [baseCalendars],
  )

  // These overrides are edited in the separate Settings window but must be
  // reflected live in the main window's sidebar/views. localStorage alone
  // doesn't notify other webview windows, so mirror changes over Tauri events.
  useEffect(() => {
    const unlistenColors = listen<Record<string, string>>(
      CALENDAR_COLOR_OVERRIDES_CHANGED,
      (event) => setColorOverrides(event.payload),
    )
    const unlistenCalNames = listen<Record<string, string>>(
      CALENDAR_NAME_OVERRIDES_CHANGED,
      (event) => setNameOverrides(event.payload),
    )
    const unlistenOrder = listen<string[]>(CALENDAR_ORDER_CHANGED, (event) =>
      setCalendarOrder(event.payload),
    )
    const unlistenAccountOrder = listen<string[]>(ACCOUNT_ORDER_CHANGED, (event) =>
      setAccountOrder(event.payload),
    )
    const unlistenSidebarHidden = listen<string[]>(SIDEBAR_HIDDEN_CHANGED, (event) =>
      setSidebarHiddenList(event.payload),
    )
    return () => {
      void unlistenColors.then((fn) => fn())
      void unlistenCalNames.then((fn) => fn())
      void unlistenOrder.then((fn) => fn())
      void unlistenAccountOrder.then((fn) => fn())
      void unlistenSidebarHidden.then((fn) => fn())
    }
  }, [setColorOverrides, setNameOverrides, setCalendarOrder, setSidebarHiddenList])

  // The user's real, persisted visibility choices.
  const [hiddenSlugs, setHiddenSlugs] = useLocalStorage("hiddenCalendars", z.array(z.string()), [])

  // Isolation ("show only this calendar") is a transient overlay: it's never
  // persisted, so it resets on quit and the persisted hidden set always holds
  // the user's real choices. This keeps the left panel and the calendar in
  // sync on reload.
  const [isolatedSlug, setIsolatedSlug] = useState<string | null>(null)

  // The checkbox/visibility set: the isolation overlay when active, otherwise
  // the persisted hidden set. This is the base the visibility toggle reads and
  // writes — it deliberately excludes the sidebar-removed set so removing a
  // calendar from the panel never leaks into the real visibility choices.
  const visibilityHidden = useMemo(() => {
    if (isolatedSlug) {
      return new Set(calendars.map((c) => c.slug).filter((s) => s !== isolatedSlug))
    }
    return new Set(hiddenSlugs)
  }, [isolatedSlug, hiddenSlugs, calendars])

  // Effective visibility for the views: also treat sidebar-removed calendars as
  // hidden, so a calendar pulled out of the panel disappears from the grid too.
  // Restoring it drops it back to whatever visibility it had before.
  const hiddenCalendarSlugs = useMemo(() => {
    if (sidebarHiddenSlugs.size === 0) return visibilityHidden
    const next = new Set(visibilityHidden)
    for (const slug of sidebarHiddenSlugs) next.add(slug)
    return next
  }, [visibilityHidden, sidebarHiddenSlugs])

  const toggleCalendarVisibility = useCallback(
    (slug: string) => {
      // Toggle within whatever is currently visible (materializing the
      // isolation overlay if active), drop isolation, and persist — so the
      // checkbox behaves WYSIWYG.
      const next = new Set(visibilityHidden)
      if (next.has(slug)) next.delete(slug)
      else next.add(slug)
      setIsolatedSlug(null)
      setHiddenSlugs([...next])
    },
    [visibilityHidden, setHiddenSlugs],
  )

  /**
   * Make a calendar visible, whatever is hiding it.
   *
   * Called after creating an event on a calendar the user had unchecked: the
   * event saved correctly and appeared nowhere, which reads exactly like the
   * save having failed. Three things can hide it — the persisted checkbox set,
   * an active "show only this" isolation, and removal from the panel — so all
   * three are cleared. Returns whether anything actually changed, so the caller
   * can explain the sidebar moving on its own.
   */
  const revealCalendar = useCallback(
    (slug: string): boolean => {
      const hiddenByCheckbox = visibilityHidden.has(slug)
      const hiddenByIsolation = !!isolatedSlug && isolatedSlug !== slug
      const hiddenFromSidebar = sidebarHiddenSlugs.has(slug)
      if (!hiddenByCheckbox && !hiddenByIsolation && !hiddenFromSidebar) return false

      if (hiddenFromSidebar) restoreToSidebar(slug)
      if (hiddenByIsolation) setIsolatedSlug(null)
      if (hiddenByCheckbox) {
        // Materialize the current visibility (which may be the isolation
        // overlay) minus this calendar, exactly as the checkbox does.
        const next = new Set(visibilityHidden)
        next.delete(slug)
        setIsolatedSlug(null)
        setHiddenSlugs([...next])
      }
      return true
    },
    [visibilityHidden, isolatedSlug, sidebarHiddenSlugs, restoreToSidebar, setHiddenSlugs],
  )

  const toggleIsolate = useCallback((slug: string) => {
    setIsolatedSlug((prev) => (prev === slug ? null : slug))
  }, [])

  // Set or clear it outright. The overlay needs that rather than a toggle: it
  // isolates when someone's time goes on the grid and releases when they come
  // off, and a toggle would flip the wrong way if the state already matched.
  const isolateCalendar = useCallback((slug: string | null) => setIsolatedSlug(slug), [])

  /**
   * The whole visibility picture, for a mode that means to hand it back.
   *
   * Isolation alone wasn't enough to restore: checking a calendar back on while
   * the overlay was up both cleared the isolation and edited the saved hidden
   * list, so leaving the overlay had nothing to return to. This captures both.
   */
  const visibilitySnapshot = useCallback(
    () => ({ hidden: [...hiddenSlugs], isolated: isolatedSlug }),
    [hiddenSlugs, isolatedSlug],
  )

  const restoreVisibility = useCallback(
    (snap: { hidden: string[]; isolated: string | null }) => {
      setHiddenSlugs(snap.hidden)
      setIsolatedSlug(snap.isolated)
    },
    [setHiddenSlugs],
  )

  const scrollToDateRef = useRef<((date: Date, behavior?: ScrollBehavior) => void) | null>(null)
  const scrollToNowRef = useRef<(() => void) | null>(null)
  const [nowLineVisible, setNowLineVisible] = useState(false)
  const isNavigatingRef = useRef(true)
  const navigationTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Loads can overlap (CALENDAR_DATA_CHANGED often fires several times in a
  // row) and resolve out of order: only the latest request may apply its list.
  const calendarLoadIdRef = useRef(0)
  const loadCalendarsFromStore = async () => {
    const loadId = ++calendarLoadIdRef.current
    try {
      const result = await loadCalendars()
      if (loadId !== calendarLoadIdRef.current) return
      logger.debug("Calendars loaded from store:", result.length)
      setBaseCalendars(result)
    } catch (e) {
      if (loadId === calendarLoadIdRef.current) reportFrontendError("loading calendars", e)
    } finally {
      if (loadId === calendarLoadIdRef.current) setIsLoadingCalendars(false)
    }
  }

  useEffect(() => {
    if (initialCalendars === undefined) {
      void loadCalendarsFromStore()
    }

    // One-time migration: account names used to live in localStorage; push
    // them onto the engine accounts (where they now persist) and clear the key.
    const legacy = localStorage.getItem("accountNameOverrides")
    if (legacy) {
      localStorage.removeItem("accountNameOverrides")
      try {
        const parsed: unknown = JSON.parse(legacy)
        if (parsed && typeof parsed === "object") {
          void (async () => {
            for (const [account, name] of Object.entries(parsed as Record<string, unknown>)) {
              if (typeof name === "string" && name.trim()) {
                await rpc.engine.rename_account(account, name.trim()).catch(() => {})
              }
            }
            await loadCalendarsFromStore()
          })()
        }
      } catch {
        /* malformed legacy value — nothing to migrate */
      }
    }

    const unlistenReload = listen(CALENDAR_DATA_CHANGED, () => {
      void loadCalendarsFromStore()
    })

    return () => {
      unlistenReload.then((fn) => fn())
    }
  }, [])

  const registerScrollToDate = useCallback((fn: (date: Date) => void) => {
    scrollToDateRef.current = fn
  }, [])

  const registerScrollToNow = useCallback((fn: (() => void) | null) => {
    scrollToNowRef.current = fn
  }, [])

  const scrollToNow = useCallback(() => {
    scrollToNowRef.current?.()
  }, [])

  const isNavigating = useCallback(() => isNavigatingRef.current, [])

  const setIsNavigating = useCallback((value: boolean) => {
    isNavigatingRef.current = value
  }, [])

  const lastNavigateTimeRef = useRef(0)
  const RAPID_NAV_THRESHOLD_MS = 200

  const navigateToDate = useCallback(async (date: Date) => {
    // Cancel any pending timeout from a previous navigation
    if (navigationTimeoutRef.current) {
      clearTimeout(navigationTimeoutRef.current)
    }

    // Use instant scrolling when navigations happen in quick succession
    // to avoid stacking smooth scroll animations (causes GPU artifacts)
    const now = Date.now()
    const isRapid = now - lastNavigateTimeRef.current < RAPID_NAV_THRESHOLD_MS
    lastNavigateTimeRef.current = now
    const behavior: ScrollBehavior = isRapid ? "instant" : "smooth"

    isNavigatingRef.current = true

    // Use requestAnimationFrame to ensure DOM has updated before scrolling
    requestAnimationFrame(() => {
      setActiveDate(date)
      scrollToDateRef.current?.(date, behavior)
    })

    // Clear flag after scroll animation completes
    navigationTimeoutRef.current = setTimeout(() => {
      isNavigatingRef.current = false
    }, 500)
  }, [])

  const calendarsValue = useMemo(
    () => ({
      calendars,
      isLoadingCalendars,
      reloadCalendars: loadCalendarsFromStore,
      hiddenCalendarSlugs,
      toggleCalendarVisibility,
      revealCalendar,
      isolatedSlug,
      toggleIsolate,
      isolateCalendar,
      visibilitySnapshot,
      restoreVisibility,
      calendarColorOverrides,
      setCalendarColor,
      resetCalendarColor,
      calendarNameOverrides,
      setCalendarName,
      resetCalendarName,
      setAccountName,
      calendarOrder,
      reorderCalendars,
      accountOrder,
      reorderAccounts,
      sidebarHiddenSlugs,
      removeFromSidebar,
      restoreToSidebar,
    }),
    [
      calendars,
      isLoadingCalendars,
      hiddenCalendarSlugs,
      toggleCalendarVisibility,
      revealCalendar,
      isolatedSlug,
      isolateCalendar,
      visibilitySnapshot,
      restoreVisibility,
      toggleIsolate,
      calendarColorOverrides,
      setCalendarColor,
      resetCalendarColor,
      calendarNameOverrides,
      setCalendarName,
      resetCalendarName,
      setAccountName,
      calendarOrder,
      reorderCalendars,
      accountOrder,
      reorderAccounts,
      sidebarHiddenSlugs,
      removeFromSidebar,
      restoreToSidebar,
    ],
  )

  const navigationValue = useMemo(
    () => ({
      activeDate,
      setActiveDate,
      navigateToDate,
      registerScrollToDate,
      registerScrollToNow,
      scrollToNow,
      nowLineVisible,
      setNowLineVisible,
      isNavigating,
      setIsNavigating,
    }),
    [activeDate, nowLineVisible],
  )

  return (
    <CalendarsContext.Provider value={calendarsValue}>
      <CalendarNavigationContext.Provider value={navigationValue}>
        {children}
      </CalendarNavigationContext.Provider>
    </CalendarsContext.Provider>
  )
}
