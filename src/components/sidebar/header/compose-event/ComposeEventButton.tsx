import { ReactNode, RefObject, useEffect, useRef } from "react"

import { useFlyAnimation } from "@/components/sidebar/header/FlyAnimation"
import { DragRegion } from "@/components/ui/drag-region"
import { ShortcutTooltip } from "@/components/ui/shortcut-tooltip"

import { useEventDraft, useEventText } from "@/contexts/EventDraftContext"

import { useBreakpoint } from "@/hooks/useBreakpoint"
import { useOnClickOutside } from "@/hooks/useOnClickOutside"
import { cn, isMacOS } from "@/lib/utils"

import { PlusIcon } from "@/icons/plus"

import { ComposeEventInput } from "./ComposeEventInput"

/**
 * Whether a click landed in a floating layer — a popover, a select menu, a
 * dialog. Radix renders those into <body>, so they're inside no ref of ours
 * even when opened from within the composer.
 */
function inPortalledLayer(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return !!target.closest(
    "[data-slot=popover-content], [data-slot=select-content], [role=dialog], [role=listbox]",
  )
}

export function ComposeEventButton() {
  const { isDrafting, setIsDrafting, draftHasContent } = useEventDraft()
  const { isFlying, cardRef } = useFlyAnimation()

  const { text } = useEventText()

  const expanded = isDrafting || isFlying

  const containerRef = useRef<HTMLDivElement>(null)

  const exitDraft = () => {
    setIsDrafting(false)
    containerRef.current?.querySelector("input")?.blur()
  }

  // What counts as "outside" has to be the whole composer, not just this input.
  // The card holding the event's fields is a *sibling* of this container (it's
  // rendered by SidebarHeader, below the toolbar), and the date picker and the
  // calendar/repeat menus it opens are portalled to <body>. So a mousedown on
  // any field, or on a day in the date picker, looked like a click away and
  // collapsed the composer — which is what made the panel unusable: one click
  // and it was gone, with the mini calendar sliding back into view.
  useOnClickOutside([containerRef, cardRef], (event) => {
    if (!isDrafting) return
    if (inPortalledLayer(event.target)) return
    // Only ever close an untouched composer. Anything typed — here or in the
    // fields below — is the user's work, and a stray click shouldn't drop it.
    if (text !== "" || draftHasContent()) return
    exitDraft()
  })

  useEffect(() => {
    if (isDrafting) {
      containerRef.current?.querySelector("input")?.focus()
    }
  }, [isDrafting])

  const isMd = useBreakpoint("md")

  return (
    <SidebarOverlay expanded={expanded}>
      {isMd && <Spacer grow={!expanded} />}

      <ShortcutTooltip open={expanded ? false : undefined} text="Create new event" shortcut="c">
        <ButtonContainer expanded={expanded} ref={containerRef}>
          <ComposeEventInput onExit={exitDraft} />
          <PlusButtonOverlay show={!expanded} />
        </ButtonContainer>
      </ShortcutTooltip>

      {!isMd && <Spacer grow={!expanded} />}
    </SidebarOverlay>
  )
}

// This grows to overlap the other elements in the header.
// This way, the user can fully focus on composing their event
// without the other toolbar buttons being in the way
const SidebarOverlay = ({ expanded, children }: { expanded: boolean; children: ReactNode }) => (
  <div
    className={cn(
      "absolute inset-0 flex justify-end transition duration-75 z-20 md:static md:w-full",
      {
        "pl-[70px]": isMacOS,
        "bg-transparent right-auto w-[105px] md:w-full": !expanded,
        "bg-background right-0": expanded,
      },
    )}
  >
    {children}
  </div>
)

const ButtonContainer = ({
  children,
  expanded,
  ref,
}: {
  children: ReactNode
  expanded: boolean
  ref: RefObject<HTMLDivElement | null>
}) => {
  return (
    <div
      ref={ref}
      className={cn(
        "relative transition-[flex-grow,flex-basis] duration-200 ease-out shrink-0",
        expanded ? "grow basis-0" : "grow-0 basis-[var(--control-height)]",
      )}
    >
      {children}
    </div>
  )
}

// Empty space filled by this, so that the window stays draggable
const Spacer = ({ grow }: { grow?: boolean }) => {
  return (
    <DragRegion
      className={cn("transition-[flex-grow] duration-200 ease-out", grow ? "grow" : "grow-0")}
    />
  )
}

// The compose "button" is just an ilusion.
// It's actually an input with this overlay so that it looks like a button:
// This makes it easier to animate the button -> input expansion
const PlusButtonOverlay = ({ show }: { show: boolean }) => {
  return (
    <div
      className={cn(
        "absolute left-0 top-0 size-control-height flex items-center justify-center pointer-events-none transition-opacity duration-150",
        show ? "opacity-100" : "opacity-0",
      )}
    >
      <PlusIcon className="size-4" />
    </div>
  )
}
