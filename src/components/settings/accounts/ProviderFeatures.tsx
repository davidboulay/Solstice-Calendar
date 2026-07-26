import { emit } from "@tauri-apps/api/event"
import { openUrl } from "@tauri-apps/plugin-opener"
import { useEffect, useId, useState } from "react"
import { toast } from "sonner"

import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import { rpc } from "@/rpc"
import { CALENDAR_DATA_CHANGED } from "@/rpc/events"

import { useSettings } from "@/contexts/SettingsContext"

const GOOGLE_SYNCSELECT_URL = "https://www.google.com/calendar/syncselect"

/**
 * The account's Options fold-out in Settings → Accounts: enable/disable its
 * calendars, the refresh cadence, and provider-specific feature toggles
 * (which ride the account's own OAuth consent — nothing separate to sign in
 * to).
 */
export function ProviderFeatures({
  provider,
  accountId,
  enabled,
  onEnabledChange,
}: {
  provider: string
  accountId: string
  enabled: boolean
  onEnabledChange: (enabled: boolean) => void
}) {
  return (
    <div className="flex flex-col gap-5">
      <AccountEnabled accountId={accountId} enabled={enabled} onChange={onEnabledChange} />
      {enabled && (
        <>
          {provider === "google" && <GoogleFeatures />}
          {provider === "outlook" && <OutlookFeatures />}
          <RefreshCadence />
        </>
      )}
    </div>
  )
}

/** The whole-account switch: off = keep credentials and data, but stop
 * syncing and hide the account's calendars everywhere until re-enabled.
 * (Individual calendars are shown/hidden from the sidebar as before.) */
function AccountEnabled({
  accountId,
  enabled,
  onChange,
}: {
  accountId: string
  enabled: boolean
  onChange: (enabled: boolean) => void
}) {
  const id = useId()
  const toggle = async (next: boolean) => {
    onChange(next)
    try {
      await rpc.engine.set_account_enabled(accountId, next)
      await emit(CALENDAR_DATA_CHANGED, null)
    } catch (e) {
      onChange(!next)
      toast.error("Couldn't update account", {
        description: e instanceof Error ? e.message : String(e),
      })
    }
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2.5">
        <Checkbox
          id={id}
          checked={enabled}
          onCheckedChange={(v) => void toggle(v === true)}
          className="cursor-pointer"
        />
        <Label htmlFor={id} className="cursor-pointer text-sm">
          Enable this account
        </Label>
      </div>
      <span className="pl-6 text-xs text-muted-foreground">
        When off, the account stops syncing and its calendars are hidden — nothing is signed out or
        deleted.
      </span>
    </div>
  )
}

/** Which providers have a feature fold-out. */
export function providerHasFeatures(provider: string | null): boolean {
  return provider === "google" || provider === "outlook" || provider === "icloud"
}

const CADENCE_OPTIONS = [1, 2, 5, 10, 15, 30, 60]

/** The polling cadence — one setting for all accounts, surfaced here where
 * account options live (and in Settings → General). */
function RefreshCadence() {
  const { syncIntervalMinutes, setSyncIntervalMinutes } = useSettings()
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm">Check for changes every</span>
      <Select
        value={String(syncIntervalMinutes)}
        onValueChange={(v) => void setSyncIntervalMinutes(Number(v))}
      >
        <SelectTrigger className="w-[200px]" ghost={false}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {CADENCE_OPTIONS.map((m) => (
            <SelectItem key={m} value={String(m)}>
              {m === 60 ? "1 hour" : `${m} ${m === 1 ? "minute" : "minutes"}`}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className="text-xs text-muted-foreground">
        Applies to all accounts. There's no server push; 1 minute is near-real-time — incremental
        checks are tiny. Your own edits sync immediately regardless.
      </span>
    </div>
  )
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
