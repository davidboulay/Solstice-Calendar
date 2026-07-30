import type { ResponseStatus } from "@/rpc/bindings"

import { RsvpBar } from "./RsvpBar"

/**
 * The "My response" bar pinned to the bottom of the event panel.
 *
 * One definition shared by the read view and the edit form: it used to be
 * written out twice, and the two had drifted into different tints, borders,
 * label sizes and layouts — so switching to edit mode visibly re-rendered the
 * same control as something else. Sits outside the scroll area in both, so your
 * response is always reachable without scrolling.
 */
export function RsvpFooter({
  status,
  isPendingInvite,
  onRsvp,
}: {
  status?: ResponseStatus | null
  isPendingInvite?: boolean
  onRsvp: (response: ResponseStatus) => void
}) {
  return (
    <div className="shrink-0 flex items-center justify-between border-t border-divider bg-surface-toolbar px-4">
      <span className="text-[13px] text-muted-foreground">
        {isPendingInvite ? "Going?" : "My response"}
      </span>
      <RsvpBar status={status} onRsvp={onRsvp} />
    </div>
  )
}
