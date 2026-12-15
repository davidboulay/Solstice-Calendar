import { Button } from "@/components/ui/button"
import { Kbd, KbdGroup } from "@/components/ui/kbd"
import { ShortcutTooltip } from "@/components/ui/shortcut-tooltip"

import { useCreateEventGate } from "@/contexts/CreateEventGateContext"
import { useEventDraft } from "@/contexts/EventDraftContext"

import { cn } from "@/lib/utils"

import { PlusIcon } from "@/icons/plus"

/** The one filled call-to-action: opens the new-event dialog on a blank draft.
 * (Typing a sentence in the command bar is the other way in.) It sits at the
 * top of the sidebar as "Create"; the toolbar shows its compact form only
 * while the sidebar is hidden. */
export function NewEventButton({
  label,
  className,
  labelClassName,
  elevated = false,
}: {
  label: string
  className?: string
  labelClassName?: string
  /** The sidebar's version: a raised card surface with an ink "+", instead
   * of the filled toolbar button. */
  elevated?: boolean
}) {
  const { openDraftFromText } = useEventDraft()
  const { canCreate, promptToConnect } = useCreateEventGate()

  return (
    <ShortcutTooltip text="New event" shortcut="c">
      <Button
        tabIndex={-1}
        aria-label="New event"
        className={cn(
          "gap-1.5 shrink-0 font-semibold",
          elevated &&
            "h-12 gap-2 self-start rounded-2xl bg-background pl-3.5 pr-3 text-sm text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.08),0_4px_14px_rgb(0_0_0/0.07)] ring-1 ring-divider transition-[box-shadow,translate] hover:bg-background hover:-translate-y-px hover:shadow-[0_2px_4px_rgb(0_0_0/0.08),0_8px_22px_rgb(0_0_0/0.1)] active:translate-y-0",
          className,
        )}
        onClick={() => {
          if (!canCreate) {
            promptToConnect()
            return
          }
          openDraftFromText("")
        }}
      >
        <PlusIcon className={elevated ? "size-5" : "size-4"} />
        <span className={labelClassName}>{label}</span>
        {/* The sidebar's Create shows its keys, as the search field does. */}
        {elevated && (
          <KbdGroup className="gap-0.5">
            <Kbd>Ctrl</Kbd>
            <Kbd>N</Kbd>
          </KbdGroup>
        )}
      </Button>
    </ShortcutTooltip>
  )
}
