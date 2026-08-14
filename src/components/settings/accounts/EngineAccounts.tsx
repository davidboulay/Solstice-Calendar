import { emit } from "@tauri-apps/api/event"
import { useEffect, useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"

import { rpc } from "@/rpc"
import type { EngineAccount } from "@/rpc/bindings"
import { CALENDAR_DATA_CHANGED } from "@/rpc/events"

import { useCalendars } from "@/contexts/CalendarStateContext"

import { getProviderDisplayName, getProviderIcon } from "@/lib/providers"
import { cn } from "@/lib/utils"

import { ChevronDownIcon } from "@/icons/chevron-down"
import { MoreHorizIcon } from "@/icons/more-horiz"
import { PlusIcon } from "@/icons/plus"

import { AddAccountModal } from "./AddAccountModal"
import { ProviderFeatures, providerHasFeatures } from "./ProviderFeatures"

/**
 * Account management: list, rename, and remove connected accounts; add new
 * ones via the shared add-account flow. Account names are stored on the
 * account itself and are what the left panel's calendar groups show.
 */
export function EngineAccounts() {
  const { reloadCalendars, setAccountName } = useCalendars()
  const [accounts, setAccounts] = useState<EngineAccount[]>([])
  const [showAdd, setShowAdd] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<EngineAccount | null>(null)
  const [removing, setRemoving] = useState(false)
  const [renameTarget, setRenameTarget] = useState<EngineAccount | null>(null)
  const [renameValue, setRenameValue] = useState("")
  // Account id whose provider-feature fold-out is open (one at a time).
  const [expandedId, setExpandedId] = useState<string | null>(null)
  // Account id currently waiting on a sign-in window.
  const [reconnectingId, setReconnectingId] = useState<string | null>(null)

  const refresh = async () => {
    try {
      const all = await rpc.engine.list_accounts()
      // Providers first, then the synthetic local account. It's listed so its
      // sidebar group can be renamed here like any other; its calendars are
      // created/deleted in the Calendars tab, so it has no Remove.
      setAccounts([
        ...all.filter((a) => a.provider !== "local"),
        ...all.filter((a) => a.provider === "local"),
      ])
    } catch {
      /* engine store may be empty */
    }
  }
  useEffect(() => {
    void refresh()
  }, [])

  const confirmRemove = async () => {
    if (!removeTarget) return
    setRemoving(true)
    try {
      await rpc.engine.remove_account(removeTarget.id)
      await refresh()
      await reloadCalendars()
      // Settings is its own window — tell the main window to drop the
      // removed account's calendars and events right now, not on next sync.
      await emit(CALENDAR_DATA_CHANGED, null)
      setRemoveTarget(null)
    } catch (e) {
      toast.error("Couldn't remove account", {
        description: e instanceof Error ? e.message : String(e),
      })
    } finally {
      setRemoving(false)
    }
  }

  const saveRename = async (account: EngineAccount, name: string) => {
    await setAccountName(account.id, name)
    await refresh()
    setRenameTarget(null)
  }

  /**
   * Sign in again as an account already connected.
   *
   * A token only ever carries the permissions it was granted, so when the app
   * starts asking for something new the account needs one fresh consent —
   * without losing its calendars, its custom name or its synced events, which
   * removing and re-adding would all throw away.
   */
  const reconnect = async (account: EngineAccount) => {
    setReconnectingId(account.id)
    try {
      await rpc.engine.reconnect_account(account.id)
      await refresh()
      await reloadCalendars()
      toast.success(`${account.email || account.display_name} reconnected`)
    } catch (err) {
      // Includes the case worth naming: signing in as somebody else. The
      // backend refuses that outright rather than adding a second account.
      const message = err instanceof Error ? err.message : String(err)
      toast.error("Couldn't reconnect", { description: message })
    } finally {
      setReconnectingId(null)
    }
  }

  return (
    <div className="flex flex-col gap-5 w-full max-w-[520px]">
      {accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">No accounts connected yet.</p>
      ) : (
        <div className="flex flex-col gap-1">
          {accounts.map((a) => {
            const isLocal = a.provider === "local"
            const Icon = getProviderIcon(a.provider)
            const hasCustomName = a.display_name !== a.email && a.display_name.trim() !== ""
            const hasFeatures = providerHasFeatures(a.provider)
            const expanded = expandedId === a.id
            return (
              <div key={a.id} className="rounded-md border border-divider text-sm">
                <div className="flex items-center gap-3 px-3 py-2">
                  {Icon && <Icon className="size-5 shrink-0" />}
                  <div className="min-w-0 grow">
                    <div className="truncate">
                      {a.display_name || a.email || (isLocal ? "On this device" : "")}
                    </div>
                    <div className="text-xs text-muted-foreground truncate">
                      {isLocal
                        ? "Local calendars — manage them in the Calendars tab"
                        : getProviderDisplayName(a.provider)}
                      {!isLocal && hasCustomName ? ` · ${a.email}` : ""}
                      {!a.enabled && " · disabled"}
                    </div>
                  </div>
                  {/* Options stays on the row: it discloses the panel below
                      rather than doing something, and buried in a menu nobody
                      would find the provider settings. */}
                  {hasFeatures && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="gap-1 shrink-0"
                      onClick={() => setExpandedId(expanded ? null : a.id)}
                    >
                      Options
                      <ChevronDownIcon
                        className={cn("size-3.5 transition-transform", expanded && "rotate-180")}
                      />
                    </Button>
                  )}
                  {/* The actions themselves fold into one menu — the same one
                      the Calendars page uses. Spelled out on the row, they left
                      an account called "LO…" with its address cut to "Go…". */}
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 shrink-0"
                        aria-label={`Actions for ${a.display_name || a.email}`}
                      >
                        <MoreHorizIcon className="size-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onSelect={(e) => {
                          e.preventDefault()
                          setRenameTarget(a)
                          setRenameValue(hasCustomName ? a.display_name : "")
                        }}
                      >
                        Rename
                      </DropdownMenuItem>
                      {/* OAuth providers only: an iCloud app password carries no
                          permissions to re-grant, and local calendars have no
                          sign-in at all. */}
                      {(a.provider === "google" || a.provider === "outlook") && (
                        <DropdownMenuItem
                          disabled={reconnectingId === a.id}
                          // Lets the menu close, unlike the two items that open a
                          // dialog: this one sends you to the browser, and a menu
                          // still hanging over the window when you come back is
                          // just litter. Reopen it and the item says it's waiting.
                          onSelect={() => void reconnect(a)}
                        >
                          {reconnectingId === a.id ? "Waiting for sign-in…" : "Reconnect"}
                        </DropdownMenuItem>
                      )}
                      {!isLocal && (
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={(e) => {
                            e.preventDefault()
                            setRemoveTarget(a)
                          }}
                        >
                          Remove
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
                {expanded && hasFeatures && (
                  <div className="border-t border-divider px-3 py-3 pl-11">
                    <ProviderFeatures
                      provider={a.provider}
                      accountId={a.id}
                      enabled={a.enabled}
                      onEnabledChange={(enabled) =>
                        setAccounts((prev) =>
                          prev.map((acc) => (acc.id === a.id ? { ...acc, enabled } : acc)),
                        )
                      }
                    />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      <Button className="self-start gap-2" onClick={() => setShowAdd(true)}>
        <PlusIcon className="size-4" />
        Connect new account
      </Button>

      {showAdd && (
        <AddAccountModal
          showLocalOnlyOption
          onClose={() => {
            setShowAdd(false)
            void refresh()
          }}
        />
      )}

      <Dialog open={removeTarget != null} onOpenChange={(o) => !o && setRemoveTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove account?</DialogTitle>
            <DialogDescription>
              This removes {removeTarget?.display_name || removeTarget?.email}'s calendars from the
              app and signs the account out. Your events stay on the server; you can reconnect
              anytime.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex gap-2">
            <Button variant="secondary" onClick={() => setRemoveTarget(null)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={removing} onClick={() => void confirmRemove()}>
              {removing ? "Removing…" : "Remove"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={renameTarget != null} onOpenChange={(o) => !o && setRenameTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename account</DialogTitle>
            <DialogDescription>
              The name shown for this account's calendars in the left panel. It doesn't change
              anything on the server.
            </DialogDescription>
          </DialogHeader>
          <Input
            ghost={false}
            autoFocus
            value={renameValue}
            placeholder={renameTarget?.email ?? ""}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && renameTarget) void saveRename(renameTarget, renameValue)
            }}
          />
          <DialogFooter className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                if (renameTarget) void saveRename(renameTarget, "") // reset to the address
              }}
            >
              Reset to default
            </Button>
            <Button
              onClick={() => {
                if (renameTarget) void saveRename(renameTarget, renameValue)
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
