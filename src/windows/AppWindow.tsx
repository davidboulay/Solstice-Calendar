import { listen } from "@tauri-apps/api/event"
import { useEffect } from "react"
import { Toaster } from "sonner"

import "@/global.css"

import { UpdateNotifier } from "@/components/UpdateNotifier"
import { AppToolbar } from "@/components/chrome/AppToolbar"
import { EventInspector } from "@/components/event-parts/EventInspector"
import { NewEventDialog } from "@/components/event-parts/NewEventDialog"
import { SheetEvent } from "@/components/event-parts/SheetInfo"
import { Main } from "@/components/main/Main"
import { GlobalShortcuts } from "@/components/shortcuts/GlobalShortcuts"
import { Sidebar } from "@/components/sidebar/Sidebar"
import { MassDeleteConfirmDialog } from "@/components/sync/MassDeleteConfirmDialog"
import { openSettingsWindow } from "@/components/toolbar/SettingsButton"
import { CommandPalette } from "@/components/toolbar/search/CommandPalette"

import { AgendaFocusProvider } from "@/contexts/AgendaFocusContext"
import { CalEventsProvider } from "@/contexts/CalEventsContext"
import { CreateEventGateProvider } from "@/contexts/CreateEventGateContext"
import { EventDraftProvider } from "@/contexts/EventDraftContext"
import { RecurrenceEditProvider } from "@/contexts/RecurrenceEditContext"
import { SyncProvider } from "@/contexts/SyncContext"

import { useBreakpoint } from "@/hooks/useBreakpoint"
import { useCalendarView } from "@/hooks/useCalendarView"
import { useMeetOverlayScheduler } from "@/hooks/useMeetOverlayScheduler"
import { useSidebarCollapsed } from "@/hooks/useSidebarCollapsed"
import { Preload } from "@/lib/preload-data"

export function AppWindow({ preload }: { preload: Preload }) {
  return (
    <CalEventsProvider initialEvents={preload.initialEvents} initialRange={preload.initialRange}>
      <SyncProvider>
        <RecurrenceEditProvider>
          <EventDraftProvider>
            <CreateEventGateProvider>
              <AgendaFocusProvider>
                <App />
              </AgendaFocusProvider>
            </CreateEventGateProvider>
          </EventDraftProvider>
        </RecurrenceEditProvider>
        <MassDeleteConfirmDialog />
        <Toaster richColors position="bottom-right" />
      </SyncProvider>
    </CalEventsProvider>
  )
}

function App() {
  const { calendarView, setCalendarView } = useCalendarView()

  // The sidebar stays at any window width (only Ctrl B or its button hides
  // it). When the window narrows, the calendar keeps readable columns and
  // scrolls sideways instead: days never go under DAY_WIDTH_MIN in the week
  // views, and the month grid has a minimum width of its own.
  const [sidebarCollapsed, setSidebarCollapsed] = useSidebarCollapsed()
  const showSidebar = !sidebarCollapsed
  // Event details dock beside the grid when there's width for both; below that
  // the same panel slides over the calendar as a sheet.
  const dockInspector = useBreakpoint("inspector")

  // Pop the full-screen "meeting starting" overlay a few minutes before any
  // video-call event begins.
  useMeetOverlayScheduler()

  // Open the Settings window when the tray "Settings" item is clicked. Lives in
  // the main window (which owns window creation); the settings window itself
  // doesn't render <App />, so this won't double-fire.
  useEffect(() => {
    const unlisten = listen("open-settings", () => void openSettingsWindow())
    return () => {
      void unlisten.then((fn) => fn())
    }
  }, [])

  return (
    <main className="flex h-screen overflow-hidden">
      <GlobalShortcuts onChangeCalendarView={setCalendarView} />
      <UpdateNotifier />

      {showSidebar && <Sidebar onCollapse={() => setSidebarCollapsed(true)} />}
      <div className="flex flex-col grow min-w-0">
        <AppToolbar
          calendarView={calendarView}
          onChangeCalendarView={setCalendarView}
          onShowSidebar={sidebarCollapsed ? () => setSidebarCollapsed(false) : undefined}
        />
        <div className="flex grow min-h-0">
          <div className="flex flex-col grow min-w-0">
            <Main calendarView={calendarView} />
          </div>
          {dockInspector && <EventInspector />}
        </div>
      </div>
      {!dockInspector && <SheetEvent />}
      <NewEventDialog />
      <CommandPalette />
    </main>
  )
}
