import { InputGroupAddon } from "@/components/ui/input-group"
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select"

import type { EventVisibility } from "@/rpc/bindings"

import { cn } from "@/lib/utils"

import { ClockIcon } from "@/icons/clock"
import { EyeIcon } from "@/icons/eye"

/**
 * The two things an event says about you rather than about itself: whether it
 * makes you look busy, and who may read it.
 *
 * Both have a provider notion of "the default", which is what an event that has
 * never been asked carries — so neither control invents a value, and in the read
 * view a row only appears when the answer isn't the assumption.
 */
export const BusySelect = ({
  busy,
  onChange,
  readOnly,
}: {
  busy: boolean
  onChange: (busy: boolean) => void
  readOnly?: boolean
}) => (
  <Select value={busy ? "busy" : "free"} onValueChange={(v) => onChange(v === "busy")}>
    <SelectTrigger
      aria-label="Show me as"
      className={cn("w-full justify-start pl-0", readOnly && "pointer-events-none")}
    >
      <InputGroupAddon>
        <ClockIcon />
      </InputGroupAddon>
      <div className="grow text-left">{busy ? "Busy" : "Free"}</div>
    </SelectTrigger>
    <SelectContent>
      <SelectItem value="busy">Busy</SelectItem>
      <SelectItem value="free">Free</SelectItem>
    </SelectContent>
  </Select>
)

const VISIBILITY_LABELS: Record<EventVisibility, string> = {
  default: "Default visibility",
  public: "Public",
  private: "Private",
  // Not offered below — Google Calendar can set it, and an event that already
  // carries it keeps it rather than being quietly downgraded to private.
  confidential: "Confidential",
}

export const VisibilitySelect = ({
  visibility,
  onChange,
  readOnly,
}: {
  visibility: EventVisibility
  onChange: (visibility: EventVisibility) => void
  readOnly?: boolean
}) => (
  <Select value={visibility} onValueChange={(v) => onChange(v as EventVisibility)}>
    <SelectTrigger
      aria-label="Visibility"
      className={cn("w-full justify-start pl-0", readOnly && "pointer-events-none")}
    >
      <InputGroupAddon>
        <EyeIcon />
      </InputGroupAddon>
      <div className={cn("grow text-left", visibility === "default" && "text-muted-foreground")}>
        {VISIBILITY_LABELS[visibility]}
      </div>
    </SelectTrigger>
    <SelectContent>
      <SelectItem value="default">Default visibility</SelectItem>
      <SelectItem value="public">Public</SelectItem>
      <SelectItem value="private">Private</SelectItem>
      {visibility === "confidential" && <SelectItem value="confidential">Confidential</SelectItem>}
    </SelectContent>
  </Select>
)
