// Update checking is delegated to the backend (src-tauri/src/updater.rs): it
// resolves the latest GitHub release via the web redirect (no API rate limit)
// and knows the canonical repo. On a .deb install, and on the release's Arch
// package, the backend can also apply the update via PolicyKit (`pkexec
// apt-get install` / `pkexec pacman -U`). Elsewhere (an Arch package built from
// source, the AppImage) it can't, and says so: `installUrl` comes back null and
// `installHint` carries the manual route. Callers must treat a null
// `installUrl` as "detect only" and show `installHint` instead of an Install
// button.
import { rpc } from "@/rpc"

export type UpdateInfo = {
  /** Current running app version (from Tauri / package.json). */
  currentVersion: string
  /** Latest version published on GitHub, e.g. "0.2.0". */
  latestVersion: string
  /** True when latestVersion is strictly newer than currentVersion. */
  hasUpdate: boolean
  /** The release file this install can apply in-app (.deb or Arch package). */
  installUrl: string | null
  /** How to update by hand, when we can't do it in-app. Null iff installUrl is set. */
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
    installUrl: info.install_url,
    installHint: info.install_hint,
    releaseUrl: info.url,
  }
}

/** Download the release file and install it via PolicyKit (a password dialog
 * appears). Resolves once installed; rejects with a human-readable message. */
export async function installUpdate(installUrl: string): Promise<void> {
  await rpc.platform.install_update(installUrl)
}

/** Relaunch the app into the freshly-installed version. Does not resolve (the
 * process re-execs). */
export async function restartApp(): Promise<void> {
  await rpc.platform.restart_app()
}
