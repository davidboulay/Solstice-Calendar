import { getCurrentWindow } from "@tauri-apps/api/window"
import { openUrl } from "@tauri-apps/plugin-opener"
import { useEffect, useRef } from "react"
import { toast } from "sonner"

import { rpc } from "@/rpc"

import { useSettings } from "@/contexts/SettingsContext"

import { checkForUpdate, installUpdate, restartApp } from "@/lib/updates"

/** How often a running app looks for a new release. Solstice usually lives
 * in the tray for days, so a launch-only check left people a version behind. */
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000

// Checks for a newer release on launch and every 6 hours (when auto-update is
// on) and surfaces it as a toast with a one-click Install, once per version.
// When the window is hidden in the tray, a desktop notification says so too.
// Renders nothing. Settings → About offers the same controls plus a manual check.
export function UpdateNotifier() {
  const { autoUpdate, settingsLoaded } = useSettings()
  // Versions already announced in this session: the toast stays until
  // dismissed, so a later check mustn't stack a second one.
  const announced = useRef(new Set<string>())

  useEffect(() => {
    if (!settingsLoaded || !autoUpdate) return
    const check = async () => {
      try {
        const info = await checkForUpdate()
        if (!info.hasUpdate || announced.current.has(info.latestVersion)) return
        announced.current.add(info.latestVersion)
        toast(`Solstice ${info.latestVersion} is available`, {
          // installHint is set only when we can't install it ourselves (a
          // source-built Arch package, the AppImage) — surface it so "View"
          // isn't a dead end.
          description: info.installHint
            ? `You have ${info.currentVersion}. ${info.installHint}`
            : `You have ${info.currentVersion}.`,
          duration: Infinity,
          action: info.installUrl
            ? {
                label: "Install",
                onClick: () => void runInstall(info.installUrl!, info.latestVersion),
              }
            : { label: "View", onClick: () => void openUrl(info.releaseUrl) },
        })
        // Hidden in the tray, the toast would wait unseen: say it on the
        // desktop too, once per version across restarts.
        const visible = await getCurrentWindow().isVisible()
        if (!visible && localStorage.getItem(NOTIFIED_KEY) !== info.latestVersion) {
          localStorage.setItem(NOTIFIED_KEY, info.latestVersion)
          await rpc.platform.notify_update(info.latestVersion)
        }
      } catch {
        // Network/API hiccup — stay quiet; the next check or the About page
        // surfaces it.
      }
    }
    void check()
    const id = setInterval(() => void check(), CHECK_EVERY_MS)
    return () => clearInterval(id)
  }, [autoUpdate, settingsLoaded])

  return null
}

const NOTIFIED_KEY = "updateNotifiedVersion"

async function runInstall(installUrl: string, version: string) {
  const id = toast.loading(`Downloading and installing ${version}…`)
  try {
    await installUpdate(installUrl)
    toast.success("Update installed — restarting…", { id, duration: 3000 })
    setTimeout(() => void restartApp(), 1500)
  } catch (e) {
    toast.error("Update failed", {
      id,
      description: e instanceof Error ? e.message : String(e),
    })
  }
}
