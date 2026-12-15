import { emit } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"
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

import { EngineSyncBlocked } from "@/rpc/bindings"
import { CALENDAR_DATA_CHANGED } from "@/rpc/events"

import { useCalendars } from "@/contexts/CalendarStateContext"
import { useSettings } from "@/contexts/SettingsContext"

import { syncActiveSource } from "@/lib/cal-source"
import { createSerialRunner } from "@/lib/serial-runner"

interface SyncContextType {
  requestSync: () => Promise<void>
  syncNow: () => Promise<void>
  /** Refresh after a local mutation. The engine's incremental sync is cheap,
   * so this simply runs a full pass. */
  syncCalendars: (slugs: string[]) => Promise<void>
  isSyncing: boolean
  /** The running sync is the first one for calendars that were just added
   * (a newly connected account). Its events aren't in the store yet, so the
   * UI says it is importing instead of showing empty calendars. */
  isImporting: boolean
  syncError: string | null
  /** When the last refresh finished (ms since epoch), or null before the first. */
  lastSyncedAt: number | null
  /** When the next automatic refresh is due (ms since epoch); null while
   * auto-sync is off or before the first refresh. */
  nextSyncAt: number | null
  /** Server-side deletions held back by the mass-delete guard, awaiting the
   * user's confirmation. */
  pendingMassDelete: EngineSyncBlocked[] | null
  confirmMassDelete: () => Promise<void>
  cancelMassDelete: () => void
}

const SyncContext = createContext({} as SyncContextType)

export function useSync() {
  return useContext(SyncContext)
}

export function SyncProvider({ children }: { children: ReactNode }) {
  const { calendars, isLoadingCalendars } = useCalendars()
  const { autoSyncEnabled, settingsLoaded, syncIntervalMinutes } = useSettings()

  const [isSyncing, setIsSyncing] = useState(false)
  const [isImporting, setIsImporting] = useState(false)
  // Calendar slugs seen so far; null until the first calendar load. A slug
  // missing from this set is a calendar added while the app runs.
  const knownSlugsRef = useRef<Set<string> | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)
  const [pendingMassDelete, setPendingMassDelete] = useState<EngineSyncBlocked[] | null>(null)
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null)
  // Timestamp of the last sweep, to throttle focus-triggered syncs.
  const lastFullSyncRef = useRef(0)
  const autoSyncEnabledRef = useRef(autoSyncEnabled)
  useEffect(() => {
    autoSyncEnabledRef.current = autoSyncEnabled
  }, [autoSyncEnabled])

  // A stable key for the *set* of calendars (their slugs). Reloads that return
  // the same calendars produce the same key, so they don't re-trigger sync;
  // it changes only when an account/calendar is genuinely added or removed.
  const calendarKey = useMemo(
    () =>
      calendars
        .map((c) => c.slug)
        .sort()
        .join("|"),
    [calendars],
  )

  // One sync at a time. A request made mid-sync (a confirmed mass delete, a
  // post-edit refresh) is queued and run right after, rather than dropped;
  // its promise resolves once that queued sync has actually run.
  const [runSync] = useState(() =>
    createSerialRunner(async (allowMassDelete) => {
      lastFullSyncRef.current = Date.now()
      setIsSyncing(true)
      setSyncError(null)
      try {
        const blocked = await syncActiveSource(allowMassDelete)
        setPendingMassDelete(blocked.length > 0 ? blocked : null)
        await emit(CALENDAR_DATA_CHANGED, null)
      } catch (e) {
        setSyncError(e instanceof Error ? e.message : String(e))
      } finally {
        setIsSyncing(false)
        // Also on failure: the next automatic try is timed from this attempt.
        setLastSyncedAt(Date.now())
      }
    }),
  )

  const requestSync = useCallback(() => runSync(), [runSync])
  const syncNow = useCallback(() => runSync(), [runSync])
  const syncCalendars = useCallback((_slugs: string[]) => runSync(), [runSync])

  // The user confirmed the held-back deletions: re-sync with those calendars
  // allowed so the guard lets them through.
  const confirmMassDelete = useCallback(async () => {
    const blocked = pendingMassDelete
    if (blocked === null) return
    setPendingMassDelete(null)
    await runSync(blocked.map((b) => b.calendar_slug))
  }, [pendingMassDelete, runSync])

  // "Not now": keep the local copies. The guard will ask again if the provider
  // still omits those events on a later sync.
  const cancelMassDelete = useCallback(() => {
    setPendingMassDelete(null)
  }, [])

  useEffect(() => {
    // Wait for the first real calendar load: before it the list is empty, and
    // counting that as "no calendars" would make every launch an import.
    if (!settingsLoaded || isLoadingCalendars) return
    const slugs = calendarKey ? calendarKey.split("|") : []
    const known = knownSlugsRef.current
    knownSlugsRef.current = new Set(slugs)
    if (!calendarKey) return
    const added = known !== null && slugs.some((slug) => !known.has(slug))
    if (!added) {
      void runSync()
      return
    }
    setIsImporting(true)
    void runSync().finally(() => setIsImporting(false))
    // Keyed on the calendar *set*, not the array reference, so a content-only
    // reload (CALENDAR_DATA_CHANGED) doesn't kick off another sync.
  }, [runSync, settingsLoaded, isLoadingCalendars, calendarKey])

  // Refresh when the window regains focus, but throttled — otherwise routine
  // focus changes (closing a dialog, alt-tabbing) would re-run the whole sweep
  // every time. The throttle tracks the configured interval but never waits
  // longer than 5 min, so returning to the window still feels fresh even when
  // the periodic interval is long.
  const focusThrottleMs = Math.min(syncIntervalMinutes * 60_000, 5 * 60_000)
  useEffect(() => {
    const unlisten = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (focused && settingsLoaded && Date.now() - lastFullSyncRef.current > focusThrottleMs) {
        void runSync()
      }
    })
    return () => {
      unlisten.then((fn) => fn())
    }
  }, [runSync, settingsLoaded, focusThrottleMs])

  // Gentle periodic refresh so calendars stay current even if the window is
  // never refocused and nothing is edited. Cadence is user-configurable
  // (Settings → sync interval); there's no server push, so this bounds how
  // stale incoming changes can get. Timed from the last refresh (manual ones
  // included), so the countdown shown beside the sync button is exact.
  const nextSyncAt =
    settingsLoaded && autoSyncEnabled && lastSyncedAt !== null
      ? lastSyncedAt + syncIntervalMinutes * 60_000
      : null
  useEffect(() => {
    if (nextSyncAt === null) return
    const id = setTimeout(
      () => {
        if (autoSyncEnabledRef.current) void runSync()
      },
      Math.max(0, nextSyncAt - Date.now()),
    )
    return () => clearTimeout(id)
  }, [runSync, nextSyncAt])

  const value = useMemo<SyncContextType>(
    () => ({
      requestSync,
      syncNow,
      syncCalendars,
      isSyncing,
      isImporting,
      syncError,
      lastSyncedAt,
      nextSyncAt,
      pendingMassDelete,
      confirmMassDelete,
      cancelMassDelete,
    }),
    [
      requestSync,
      syncNow,
      syncCalendars,
      isSyncing,
      isImporting,
      syncError,
      lastSyncedAt,
      nextSyncAt,
      pendingMassDelete,
      confirmMassDelete,
      cancelMassDelete,
    ],
  )

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>
}
