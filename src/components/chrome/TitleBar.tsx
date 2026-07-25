import { DragRegion } from "@/components/ui/drag-region"

/**
 * The 44px title bar: a drag region across the window with a plain wordmark
 * centered (the mark stays in the toolbar, not here — design handoff §10).
 * Window controls are drawn by the platform.
 */
export function TitleBar() {
  return (
    <div className="relative h-11 shrink-0 flex items-center justify-center bg-surface-toolbar">
      <DragRegion className="absolute inset-0" />
      <span className="relative text-[13px] text-muted-foreground pointer-events-none select-none">
        Solstice
      </span>
    </div>
  )
}
