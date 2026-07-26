import { openUrl } from "@tauri-apps/plugin-opener"
import { useEffect, useId, useState } from "react"
import { toast } from "sonner"

import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"

import { rpc } from "@/rpc"

const GOOGLE_SYNCSELECT_URL = "https://www.google.com/calendar/syncselect"

/**
 * Provider-specific feature toggles, shown as a fold-out under the account's
 * row in Settings → Accounts. The features ride the account's own OAuth
 * consent — there is nothing separate to sign in to.
 */
export function ProviderFeatures({ provider }: { provider: string }) {
  if (provider === "google") return <GoogleFeatures />
  if (provider === "outlook") return <OutlookFeatures />
  return null
}

/** Which providers have a feature fold-out. */
export function providerHasFeatures(provider: string | null): boolean {
  return provider === "google" || provider === "outlook"
}

function GoogleFeatures() {
  const [meetEnabled, setMeetEnabled] = useState(true)
  const [contactsEnabled, setContactsEnabled] = useState(true)

  useEffect(() => {
    rpc.google
      .meet_status()
      .then((s) => {
        setMeetEnabled(s.meet_enabled)
        setContactsEnabled(s.contacts_enabled)
      })
      .catch(() => {})
  }, [])

  // Optimistically update, persist, revert on failure.
  const update = (meet: boolean, contacts: boolean) => {
    const prev = [meetEnabled, contactsEnabled] as const
    setMeetEnabled(meet)
    setContactsEnabled(contacts)
    rpc.google.set_features(meet, contacts).catch((e: unknown) => {
      setMeetEnabled(prev[0])
      setContactsEnabled(prev[1])
      toast.error("Couldn't update Google features", {
        description: e instanceof Error ? e.message : String(e),
      })
    })
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        Missing calendars? Google only syncs the calendars selected at{" "}
        <button
          type="button"
          className="underline underline-offset-2 hover:text-foreground cursor-pointer"
          onClick={() => void openUrl(GOOGLE_SYNCSELECT_URL)}
        >
          google.com/calendar/syncselect
        </button>
        .
      </p>
      <FeatureToggle
        checked={meetEnabled}
        onChange={(v) => update(v, contactsEnabled)}
        title="Google Meet links"
        description="Add a real Google Meet link to events created on a Google calendar."
      />
      <FeatureToggle
        checked={contactsEnabled}
        onChange={(v) => update(meetEnabled, v)}
        title="Contact autocomplete"
        description="Suggest people from your Google contacts when adding guests. Accounts connected before v1.0.5 need to be removed and re-added once to grant contact access."
      />
    </div>
  )
}

function OutlookFeatures() {
  const [teamsEnabled, setTeamsEnabled] = useState(true)
  const [contactsEnabled, setContactsEnabled] = useState(true)

  useEffect(() => {
    rpc.google
      .outlook_features()
      .then(([teams, contacts]) => {
        setTeamsEnabled(teams)
        setContactsEnabled(contacts)
      })
      .catch(() => {})
  }, [])

  const update = (teams: boolean, contacts: boolean) => {
    const prev = [teamsEnabled, contactsEnabled] as const
    setTeamsEnabled(teams)
    setContactsEnabled(contacts)
    rpc.google.set_outlook_features(teams, contacts).catch((e: unknown) => {
      setTeamsEnabled(prev[0])
      setContactsEnabled(prev[1])
      toast.error("Couldn't update Microsoft features", {
        description: e instanceof Error ? e.message : String(e),
      })
    })
  }

  return (
    <div className="flex flex-col gap-3">
      <FeatureToggle
        checked={teamsEnabled}
        onChange={(v) => update(v, contactsEnabled)}
        title="Microsoft Teams meetings"
        description="Add a Teams meeting link to events created on an Outlook calendar."
      />
      <FeatureToggle
        checked={contactsEnabled}
        onChange={(v) => update(teamsEnabled, v)}
        title="Contact autocomplete"
        description="Suggest people you know from Microsoft when adding guests."
      />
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
