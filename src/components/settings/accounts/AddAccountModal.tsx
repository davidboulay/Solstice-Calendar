import { emit } from "@tauri-apps/api/event"
import { openUrl } from "@tauri-apps/plugin-opener"
import { useEffect, useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"

import { rpc } from "@/rpc"
import { CALENDAR_DATA_CHANGED } from "@/rpc/events"

import { useCalendars } from "@/contexts/CalendarStateContext"

import { getProviderDisplayName, getProviderIcon } from "@/lib/providers"
import { cn } from "@/lib/utils"

import { CalendarIcon } from "@/icons/calendar"
import { ChevronLeftIcon } from "@/icons/chevron-left"

type Step = "pick" | "google" | "outlook" | "icloud" | "local"

/**
 * The add-account flow: pick a provider, name the account, connect. Naming is
 * part of setup — the name is what the left panel shows for the account's
 * calendar group (defaults to the account's address when left blank).
 */
export function AddAccountModal({
  onClose,
  showLocalOnlyOption = false,
}: {
  onClose: () => void
  showLocalOnlyOption?: boolean
}) {
  const { reloadCalendars } = useCalendars()
  const [step, setStep] = useState<Step>("pick")
  // Microsoft sign-in needs an app registration ID compiled into the build;
  // without one the option shows as "Coming soon". Assume none until asked.
  const [outlookAvailable, setOutlookAvailable] = useState(false)
  useEffect(() => {
    void rpc.engine
      .outlook_available()
      .then(setOutlookAvailable)
      .catch(() => setOutlookAvailable(false))
  }, [])
  const [busy, setBusy] = useState(false)

  // Shared "name this account" field, reused per provider form.
  const [name, setName] = useState("")
  const [appleId, setAppleId] = useState("")
  const [appPassword, setAppPassword] = useState("")
  const [localColor, setLocalColor] = useState("#4c8055")

  const finish = async (message: string) => {
    await reloadCalendars()
    // Settings is its own window — the main window reloads its calendar
    // list (and views) off this event.
    await emit(CALENDAR_DATA_CHANGED, null)
    toast.success(message)
    onClose()
  }

  const connectGoogle = async () => {
    setBusy(true)
    try {
      await rpc.engine.connect_google(name.trim() || null)
      await finish("Google account connected")
    } catch (e) {
      toast.error("Couldn't connect Google", { description: String(e) })
    } finally {
      setBusy(false)
    }
  }

  const connectOutlook = async () => {
    setBusy(true)
    try {
      await rpc.engine.connect_outlook(name.trim() || null)
      await finish("Microsoft account connected")
    } catch (e) {
      toast.error("Couldn't connect Microsoft", { description: String(e) })
    } finally {
      setBusy(false)
    }
  }

  const connectICloud = async () => {
    setBusy(true)
    try {
      await rpc.engine.connect_icloud(appleId, appPassword, name.trim() || null)
      await finish("iCloud account connected")
    } catch (e) {
      toast.error("Couldn't connect iCloud", { description: String(e) })
    } finally {
      setBusy(false)
    }
  }

  const createLocal = async () => {
    setBusy(true)
    try {
      await rpc.engine.create_local_calendar(name, localColor)
      await finish("Local calendar created")
    } catch (e) {
      toast.error("Couldn't create calendar", { description: String(e) })
    } finally {
      setBusy(false)
    }
  }

  const pick = (next: Step) => {
    setName("")
    setStep(next)
  }

  const GoogleIcon = getProviderIcon("google")
  const MicrosoftIcon = getProviderIcon("outlook")
  const AppleIcon = getProviderIcon("icloud")

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        {step === "pick" && (
          <>
            <DialogHeader>
              <DialogTitle>Add calendar</DialogTitle>
              <DialogDescription>
                Connect an account, or create a calendar that lives only on this device.
              </DialogDescription>
            </DialogHeader>
            {/* min-w-0: DialogContent is a grid; without it this item's
                min-width is the widest row's text and it overflows the card. */}
            <div className="flex min-w-0 flex-col gap-2">
              <ProviderRow
                icon={<GoogleIcon className="size-5" />}
                label="Google"
                description="Sign in with your browser"
                onClick={() => pick("google")}
              />
              <ProviderRow
                icon={<MicrosoftIcon className="size-5" />}
                label="Microsoft Outlook"
                description={
                  outlookAvailable
                    ? "Microsoft 365 or Outlook.com — sign in with your browser"
                    : "Microsoft 365 and Outlook.com"
                }
                onClick={() => pick("outlook")}
                comingSoon={!outlookAvailable}
              />
              <ProviderRow
                icon={<AppleIcon className="size-5" />}
                label="iCloud"
                description="Apple Account + app-specific password"
                onClick={() => pick("icloud")}
              />
              {showLocalOnlyOption && (
                <ProviderRow
                  icon={<CalendarIcon className="size-5" />}
                  label="Local calendar"
                  description="On this device only — no account"
                  onClick={() => pick("local")}
                />
              )}
            </div>
          </>
        )}

        {step === "google" && (
          <>
            <StepHeader
              title={`Connect ${getProviderDisplayName("google")}`}
              icon={GoogleIcon && <GoogleIcon className="size-5" />}
              onBack={() => setStep("pick")}
            />
            <DialogDescription>
              A browser window opens for sign-in. The name below is how this account appears in the
              sidebar.
            </DialogDescription>
            <Input
              ghost={false}
              autoFocus
              placeholder="Account name (e.g. Work) — optional"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button disabled={busy} onClick={() => void connectGoogle()}>
              {busy ? "Waiting for browser…" : "Connect Google"}
            </Button>
          </>
        )}

        {step === "outlook" && (
          <>
            <StepHeader
              title={`Connect ${getProviderDisplayName("outlook")}`}
              icon={MicrosoftIcon && <MicrosoftIcon className="size-5" />}
              onBack={() => setStep("pick")}
            />
            <DialogDescription>
              A browser window opens for Microsoft sign-in (works for Microsoft 365 and personal
              Outlook.com accounts). The name below is how this account appears in the sidebar.
            </DialogDescription>
            <Input
              ghost={false}
              autoFocus
              placeholder="Account name (e.g. Work) — optional"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button disabled={busy} onClick={() => void connectOutlook()}>
              {busy ? "Waiting for browser…" : "Connect Microsoft"}
            </Button>
          </>
        )}

        {step === "icloud" && (
          <>
            <StepHeader
              title={`Connect ${getProviderDisplayName("icloud")}`}
              icon={AppleIcon && <AppleIcon className="size-5" />}
              onBack={() => setStep("pick")}
            />
            <DialogDescription>
              iCloud needs an app-specific password, not your Apple Account password. Two-factor
              authentication must be on.
            </DialogDescription>
            <ol className="flex flex-col gap-1.5 rounded-md border border-divider bg-secondary/40 px-4 py-3 text-sm">
              {ICLOUD_STEPS.map((text, i) => (
                <li key={text} className="flex gap-2.5">
                  <span className="w-3 shrink-0 text-right tabular-nums text-muted-foreground">
                    {i + 1}
                  </span>
                  <span>{text}</span>
                </li>
              ))}
            </ol>
            <div className="flex items-center gap-3">
              <Button variant="secondary" onClick={() => void openUrl(APPLE_ACCOUNT_URL)}>
                Open Apple Account
              </Button>
              <button
                type="button"
                className="text-sm text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                onClick={() => void openUrl(APPLE_HELP_URL)}
              >
                Apple&rsquo;s help
              </button>
            </div>
            <Input
              ghost={false}
              autoFocus
              placeholder="Account name (e.g. Personal) — optional"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Input
              ghost={false}
              placeholder="Apple Account email"
              value={appleId}
              onChange={(e) => setAppleId(e.target.value)}
            />
            <Input
              ghost={false}
              placeholder="App-specific password"
              type="password"
              value={appPassword}
              onChange={(e) => setAppPassword(e.target.value)}
            />
            <Button
              disabled={busy || !appleId.trim() || !appPassword.trim()}
              onClick={() => void connectICloud()}
            >
              {busy ? "Connecting…" : "Connect iCloud"}
            </Button>
          </>
        )}

        {step === "local" && (
          <>
            <StepHeader
              title="New local calendar"
              icon={<CalendarIcon className="size-5" />}
              onBack={() => setStep("pick")}
            />
            <DialogDescription>
              Lives only on this device — nothing syncs anywhere.
            </DialogDescription>
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="Calendar color"
                value={localColor}
                onChange={(e) => setLocalColor(e.target.value)}
                className="size-8 shrink-0 cursor-pointer rounded border border-divider bg-transparent p-0.5"
              />
              <Input
                ghost={false}
                autoFocus
                placeholder="Calendar name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && name.trim()) void createLocal()
                }}
              />
            </div>
            <Button disabled={busy || !name.trim()} onClick={() => void createLocal()}>
              {busy ? "Creating…" : "Create calendar"}
            </Button>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Where an Apple Account makes app-specific passwords, and Apple's guide to it. */
const APPLE_ACCOUNT_URL = "https://account.apple.com/account/manage"
const APPLE_HELP_URL = "https://support.apple.com/102654"

const ICLOUD_STEPS = [
  "Click Open Apple Account and sign in.",
  "In Sign-In and Security, choose App-Specific Passwords.",
  "Create a password named “Solstice”, then copy it.",
  "Paste it below with your Apple Account email.",
]

function StepHeader({
  title,
  icon,
  onBack,
}: {
  title: string
  /** The provider's logo, as on the row picked to get here. */
  icon?: React.ReactNode
  onBack: () => void
}) {
  return (
    <DialogHeader>
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="icon" className="size-7 -ml-1.5" onClick={onBack}>
          <ChevronLeftIcon className="size-4" />
        </Button>
        {icon && <span className="flex shrink-0 pr-1.5">{icon}</span>}
        <DialogTitle>{title}</DialogTitle>
      </div>
    </DialogHeader>
  )
}

function ProviderRow({
  icon,
  label,
  description,
  onClick,
  comingSoon = false,
}: {
  icon: React.ReactNode
  label: string
  description: string
  onClick?: () => void
  /** Shown but not offered yet: greyed out, with a "Coming soon" badge. */
  comingSoon?: boolean
}) {
  return (
    <button
      type="button"
      onClick={comingSoon ? undefined : onClick}
      disabled={comingSoon}
      className={cn(
        "flex w-full min-w-0 items-center gap-3 rounded-md border border-divider px-3 py-2.5 text-left",
        comingSoon ? "cursor-default opacity-60" : "hover:bg-hover cursor-pointer",
      )}
    >
      <div className="size-9 rounded-lg bg-secondary flex items-center justify-center shrink-0">
        {icon}
      </div>
      <div className="flex flex-col min-w-0">
        <span className="text-sm font-medium">{label}</span>
        <span className="text-xs text-muted-foreground truncate">{description}</span>
      </div>
      {comingSoon && (
        <span className="ml-auto shrink-0 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground shadow-button-border">
          Coming soon
        </span>
      )}
    </button>
  )
}
