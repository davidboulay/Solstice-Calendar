import { useEffect, useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

import { rpc } from "@/rpc"
import type { EngineAccount } from "@/rpc/bindings"

import { useCalendars } from "@/contexts/CalendarStateContext"

import { getProviderDisplayName, getProviderIcon } from "@/lib/providers"

/**
 * Account management for the native engine (the default source). Connect Google
 * (browser consent) or iCloud (Apple ID + app-specific password), and list /
 * remove connected accounts.
 */
export function EngineAccounts() {
  const { reloadCalendars } = useCalendars()
  const [accounts, setAccounts] = useState<EngineAccount[]>([])
  const [appleId, setAppleId] = useState("")
  const [appPassword, setAppPassword] = useState("")
  const [busy, setBusy] = useState(false)

  const refresh = async () => {
    try {
      setAccounts(await rpc.engine.list_accounts())
    } catch {
      /* engine store may be empty */
    }
  }
  useEffect(() => {
    void refresh()
  }, [])

  const connectGoogle = async () => {
    setBusy(true)
    try {
      await rpc.engine.connect_google()
      await refresh()
      await reloadCalendars()
      toast.success("Google account connected")
    } catch (e) {
      toast.error("Couldn't connect Google", { description: String(e) })
    } finally {
      setBusy(false)
    }
  }

  const connectICloud = async () => {
    setBusy(true)
    try {
      await rpc.engine.connect_icloud(appleId, appPassword)
      setAppleId("")
      setAppPassword("")
      await refresh()
      await reloadCalendars()
      toast.success("iCloud account connected")
    } catch (e) {
      toast.error("Couldn't connect iCloud", { description: String(e) })
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    await rpc.engine.remove_account(id)
    await refresh()
    await reloadCalendars()
  }

  return (
    <div className="flex flex-col gap-5 w-[460px]">
      <div>
        <h2 className="text-sm font-medium">Connected accounts</h2>
        <p className="text-xs text-muted-foreground mt-0.5">
          Google and iCloud, synced by the native engine.
        </p>
      </div>

      {accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">No accounts connected yet.</p>
      ) : (
        <div className="flex flex-col gap-1">
          {accounts.map((a) => {
            const Icon = getProviderIcon(a.provider)
            return (
              <div
                key={a.id}
                className="flex items-center gap-3 rounded-md border border-divider px-3 py-2 text-sm"
              >
                {Icon && <Icon className="size-5 shrink-0" />}
                <div className="min-w-0 grow">
                  <div className="truncate">{a.email}</div>
                  <div className="text-xs text-muted-foreground">
                    {getProviderDisplayName(a.provider)}
                  </div>
                </div>
                <Button variant="ghost" size="sm" onClick={() => void remove(a.id)}>
                  Remove
                </Button>
              </div>
            )
          })}
        </div>
      )}

      <div className="flex flex-col gap-3 border-t border-divider pt-5">
        <div className="text-sm font-medium">Add an account</div>
        <Button variant="secondary" disabled={busy} onClick={() => void connectGoogle()}>
          Connect Google
        </Button>

        <div className="flex flex-col gap-2 rounded-md border border-divider p-3">
          <div className="text-sm font-medium">Connect iCloud</div>
          <p className="text-xs text-muted-foreground">
            Use an app-specific password from appleid.apple.com (Sign-In &amp; Security). Your Apple
            ID login can differ from your iCloud email — the engine detects the right one.
          </p>
          <Input
            placeholder="Apple ID email"
            value={appleId}
            ghost={false}
            onChange={(e) => setAppleId(e.target.value)}
          />
          <Input
            placeholder="app-specific password"
            type="password"
            value={appPassword}
            ghost={false}
            onChange={(e) => setAppPassword(e.target.value)}
          />
          <Button
            variant="secondary"
            disabled={busy || !appleId || !appPassword}
            onClick={() => void connectICloud()}
          >
            Connect iCloud
          </Button>
        </div>
      </div>
    </div>
  )
}
