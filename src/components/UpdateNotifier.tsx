import { openUrl } from "@tauri-apps/plugin-opener"
import { useEffect, useRef } from "react"
import { toast } from "sonner"

import { useSettings } from "@/contexts/SettingsContext"

import { checkForUpdate, installUpdate, restartApp } from "@/lib/updates"

// Checks for a newer release on launch (when auto-update is on) and surfaces it
// as a toast with a one-click Install. Renders nothing. The Settings → About
// page offers the same controls plus a manual check.
export function UpdateNotifier() {
  const { autoUpdate, settingsLoaded } = useSettings()
  const checked = useRef(false)

  useEffect(() => {
    if (!settingsLoaded || !autoUpdate || checked.current) return
    checked.current = true

    void (async () => {
      try {
        const info = await checkForUpdate()
        if (!info.hasUpdate) return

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
      } catch {
        // Network/API hiccup — stay quiet; the About page surfaces errors.
      }
    })()
  }, [autoUpdate, settingsLoaded])

  return null
}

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
