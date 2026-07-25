import { listen } from "@tauri-apps/api/event"
import { useEffect } from "react"
import { Toaster } from "sonner"

import "@/global.css"

import { UpdateNotifier } from "@/components/UpdateNotifier"
import { AppToolbar } from "@/components/chrome/AppToolbar"
import { TitleBar } from "@/components/chrome/TitleBar"
import { PopoverEditEvent } from "@/components/event-parts/PopoverEditEvent"
import { PopoverNewEvent } from "@/components/event-parts/PopoverNewEvent"
import { SheetEvent } from "@/components/event-parts/SheetInfo"
import { Main } from "@/components/main/Main"
import { GlobalShortcuts } from "@/components/shortcuts/GlobalShortcuts"
import { Sidebar } from "@/components/sidebar/Sidebar"
import { MassDeleteConfirmDialog } from "@/components/sync/MassDeleteConfirmDialog"
import { openSettingsWindow } from "@/components/toolbar/SettingsButton"
import { DragRegion } from "@/components/ui/drag-region"

import { AgendaFocusProvider } from "@/contexts/AgendaFocusContext"
import { CalEventsProvider } from "@/contexts/CalEventsContext"
import { CreateEventGateProvider } from "@/contexts/CreateEventGateContext"
import { EventDraftProvider } from "@/contexts/EventDraftContext"
import { RecurrenceEditProvider } from "@/contexts/RecurrenceEditContext"
import { SyncProvider } from "@/contexts/SyncContext"

import { useBreakpoint } from "@/hooks/useBreakpoint"
import { useCalendarView } from "@/hooks/useCalendarView"
import { useMeetOverlayScheduler } from "@/hooks/useMeetOverlayScheduler"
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

  const isMd = useBreakpoint("md")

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
    <main className="flex flex-col h-screen overflow-hidden">
      <GlobalShortcuts onChangeCalendarView={setCalendarView} />
      <UpdateNotifier />

      {isMd ? (
        <>
          <TitleBar />
          <AppToolbar calendarView={calendarView} onChangeCalendarView={setCalendarView} />
          <div className="flex grow min-h-0">
            <Sidebar />
            <Main calendarView={calendarView} />
          </div>
          <PopoverEditEvent />
          <PopoverNewEvent />
        </>
      ) : (
        <>
          <DragRegion className="absolute h-4! w-full" />
          <div className="flex grow min-h-0">
            <Sidebar />
          </div>
          <SheetEvent />
        </>
      )}
    </main>
  )
}
