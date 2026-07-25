import { useEffect, useState } from "react"

import { ComposeEventInner } from "@/components/event-parts/ComposeEvent"
import { Card } from "@/components/ui/card"

import { useEventDraft, useEventText } from "@/contexts/EventDraftContext"

import { cn } from "@/lib/utils"

import { FlyAnimationProvider, FlyToMinical, useFlyAnimation } from "./FlyAnimation"
import { SidebarToolbar } from "./SidebarToolbar"

export function SidebarHeader() {
  return (
    <FlyAnimationProvider>
      <SidebarHeaderContent />
    </FlyAnimationProvider>
  )
}

function SidebarHeaderContent() {
  const { isDrafting, setIsDrafting, setDefaultDraftEvent } = useEventDraft()
  const { setText } = useEventText()

  const { cardRef, hideCard, onCollapsed, flyRef, isFlying, startFlight } = useFlyAnimation()

  // Show the manual event form as soon as composing starts (from the + button
  // or the "c" shortcut) — alongside the natural-language input — so the user
  // can fill fields directly instead of only typing a phrase.
  const showDraft = isDrafting || isFlying

  // Stay true briefly after showDraft flips false, so the card
  // remains mounted while the collapse animation plays.
  const [renderDraft, setRenderDraft] = useState(showDraft)

  useEffect(() => {
    if (showDraft) {
      setRenderDraft(true)
    }
  }, [showDraft])

  return (
    <div className="flex flex-col px-5 pt-4 pb-0">
      <SidebarToolbar />

      <div
        className={cn(
          "grid transition-[grid-template-rows] duration-200 ease-out",
          showDraft ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
        onTransitionEnd={() => {
          if (!showDraft) {
            setRenderDraft(false)
            onCollapsed()
          }
        }}
      >
        <div className="overflow-hidden pt-4">
          {renderDraft && (
            <Card ref={cardRef} className={cn("p-0 flex flex-col gap-0", hideCard && "opacity-0")}>
              <ComposeEventInner
                onBeforeCreate={startFlight}
                onCreated={() => setIsDrafting(false)}
                onCancel={() => {
                  setIsDrafting(false)
                  setText("")
                  setDefaultDraftEvent()
                }}
                onTabOut={() => {
                  document.querySelector<HTMLInputElement>("[data-compose-event-input]")?.focus()
                }}
              />
            </Card>
          )}
        </div>
      </div>

      <FlyToMinical ref={flyRef} />
    </div>
  )
}
