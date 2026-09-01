// Update checking is delegated to the backend (src-tauri/src/updater.rs): it
// resolves the latest GitHub release via the web redirect (no API rate limit)
// and knows the canonical repo. On a .deb install the backend can also apply
// the update via PolicyKit (`pkexec apt-get install`). On the Arch package or
// the AppImage it can't, and says so: `debUrl` comes back null and
// `installHint` carries the manual route. Callers must treat a null `debUrl`
// as "detect only" and show `installHint` instead of an Install button.
import { rpc } from "@/rpc"

export type UpdateInfo = {
  /** Current running app version (from Tauri / package.json). */
  currentVersion: string
  /** Latest version published on GitHub, e.g. "0.2.0". */
  latestVersion: string
  /** True when latestVersion is strictly newer than currentVersion. */
  hasUpdate: boolean
  /** Direct download URL for the .deb asset, when this install can use it. */
  debUrl: string | null
  /** How to update by hand, when we can't do it in-app. Null iff debUrl is set. */
  installHint: string | null
  /** Human-facing release page, used as a fallback / "view release" link. */
  releaseUrl: string
}

// Ask the backend for the latest release and compare it to the running
// version. Throws on network / lookup failure so callers can surface an
// error state.
export async function checkForUpdate(): Promise<UpdateInfo> {
  const info = await rpc.platform.check_for_update()
  if (info.error) throw new Error(info.error)
  return {
    currentVersion: info.current,
    latestVersion: info.latest ?? info.current,
    hasUpdate: info.update_available,
    debUrl: info.deb_url,
    installHint: info.install_hint,
    releaseUrl: info.url,
  }
}

/** Download the release .deb and install it via PolicyKit (a password dialog
 * appears). Resolves once installed; rejects with a human-readable message. */
export async function installUpdate(debUrl: string): Promise<void> {
  await rpc.platform.install_update(debUrl)
}

/** Relaunch the app into the freshly-installed version. Does not resolve (the
 * process re-execs). */
export async function restartApp(): Promise<void> {
  await rpc.platform.restart_app()
}
