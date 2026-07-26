import { useEffect, useId, useState } from "react"
import { toast } from "sonner"

import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"

import { rpc } from "@/rpc"

// Google features ride the OAuth consent granted when a Google account is
// connected (Settings → Calendars) — there is no separate sign-in. This page
// only exposes the per-feature toggles.
export function GoogleFeaturesPage() {
  const [connected, setConnected] = useState(false)
  const [meetEnabled, setMeetEnabled] = useState(true)
  const [contactsEnabled, setContactsEnabled] = useState(true)

  const refresh = () =>
    rpc.google
      .meet_status()
      .then((s) => {
        setConnected(s.connected)
        setMeetEnabled(s.meet_enabled)
        setContactsEnabled(s.contacts_enabled)
      })
      .catch(() => {})

  useEffect(() => {
    void refresh()
  }, [])

  // Optimistically update the toggles, then persist (revert on failure).
  const updateFeatures = (meet: boolean, contacts: boolean) => {
    const prevMeet = meetEnabled
    const prevContacts = contactsEnabled
    setMeetEnabled(meet)
    setContactsEnabled(contacts)
    rpc.google.set_features(meet, contacts).catch((e: unknown) => {
      setMeetEnabled(prevMeet)
      setContactsEnabled(prevContacts)
      toast.error("Couldn't update Google features", {
        description: e instanceof Error ? e.message : String(e),
      })
    })
  }

  return (
    <div className="flex flex-col gap-6 max-w-[460px]">
      <div className="flex flex-col gap-2">
        <label className="text-sm">Google features</label>
        <p className="text-xs text-muted-foreground">
          These features are powered by your connected Google account — signing in when you add the
          account is the only authorization needed.
        </p>
        {!connected && (
          <span className="text-xs text-muted-foreground">
            No Google account connected yet. Add one under Settings → Calendars to enable the
            features below.
          </span>
        )}
      </div>

      {connected && (
        <div className="flex flex-col gap-3">
          <FeatureToggle
            checked={meetEnabled}
            onChange={(v) => updateFeatures(v, contactsEnabled)}
            title="Google Meet links"
            description="Add a real Google Meet link to events created on a Google calendar."
          />
          <FeatureToggle
            checked={contactsEnabled}
            onChange={(v) => updateFeatures(meetEnabled, v)}
            title="Contact autocomplete"
            description="Suggest people from your Google contacts when adding guests. Accounts connected before v1.0.5 need to be removed and re-added once to grant contact access."
          />
        </div>
      )}
    </div>
  )
}

function FeatureToggle({
  checked,
  onChange,
  title,
  description,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  title: string
  description: string
}) {
  const id = useId()
  return (
    <div className="flex items-start gap-3">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(c) => onChange(c === true)}
        className="mt-0.5 cursor-pointer"
      />
      <div className="flex flex-col gap-0.5">
        <Label htmlFor={id} className="cursor-pointer text-sm">
          {title}
        </Label>
        <span className="text-xs text-muted-foreground">{description}</span>
      </div>
    </div>
  )
}
