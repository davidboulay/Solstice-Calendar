//! Self-update by checking GitHub Releases for a newer `.deb` and installing it
//! via PolicyKit (`pkexec apt-get install`). Mirrors the Clippy updater — the
//! Tauri updater can't replace an apt-installed `.deb`, so we do it ourselves.
//!
//! Applying an update in-app only works on dpkg systems. Solstice also ships as
//! an Arch package (see `aur/PKGBUILD`) and an AppImage, where `apt-get` either
//! isn't installed or would fight the real package manager for ownership of
//! `/usr/bin/solstice`. So `check` still reports what the latest release is
//! everywhere, but only offers `deb_url` when this copy came from a `.deb`;
//! otherwise it fills in `install_hint` with the right way to update instead.

use serde::Serialize;

const REPO: &str = "davidboulay/Solstice-Calendar";
const CURRENT: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct UpdateInfo {
    /// The running version, e.g. "0.2.10".
    pub current: String,
    /// Latest release version (no leading 'v'); None if the check failed.
    pub latest: Option<String>,
    pub update_available: bool,
    /// Release page to open in a browser.
    pub url: String,
    /// Direct `.deb` download URL, if the latest release ships one.
    pub deb_url: Option<String>,
    /// Human-readable reason the check failed, if any.
    pub error: Option<String>,
    /// How to update by hand, when this install format can't be updated in-app.
    /// None exactly when `deb_url` is offered.
    pub install_hint: Option<String>,
}

fn releases_page() -> String {
    format!("https://github.com/{REPO}/releases/latest")
}

/// Lenient numeric version parse: "v0.2.10-rc" -> [0, 2, 10].
fn parse_version(v: &str) -> Vec<u32> {
    v.trim()
        .trim_start_matches(['v', 'V'])
        .split('.')
        .map(|part| {
            let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse().unwrap_or(0)
        })
        .collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    parse_version(latest) > parse_version(current)
}

/// How this copy of Solstice was installed. Decides whether the in-app
/// installer can be offered at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InstallKind {
    /// dpkg-managed — `pkexec apt-get install` works.
    Deb,
    /// pacman-managed (Arch, Omarchy) — the package manager owns the binary.
    Pacman,
    /// Self-contained AppImage — nothing to install over.
    AppImage,
    Unknown,
}

/// Detect the install format.
///
/// AppImage is tested first and wins: an AppImage carries its own runtime and
/// runs on any distro, so the host's package database says nothing about how
/// *this* binary got here. Pacman is tested before dpkg because a `.deb`
/// repacked into a pacman package (which is how Solstice is built for Arch)
/// leaves no dpkg trace, while an Arch box has no dpkg database at all.
pub fn detect_install_kind() -> InstallKind {
    if std::env::var_os("APPIMAGE").is_some() {
        return InstallKind::AppImage;
    }
    if std::path::Path::new("/var/lib/pacman/local").is_dir() {
        return InstallKind::Pacman;
    }
    if std::path::Path::new("/var/lib/dpkg/status").is_file() {
        return InstallKind::Deb;
    }
    InstallKind::Unknown
}

/// The manual-update instruction for formats we can't install over.
/// None for `.deb`, which the in-app installer handles.
fn install_hint(kind: InstallKind) -> Option<String> {
    match kind {
        InstallKind::Deb => None,
        InstallKind::Pacman => Some(
            "Solstice was installed with pacman. Update it through your package manager \
             (sudo pacman -Syu) rather than from here."
                .to_string(),
        ),
        InstallKind::AppImage => Some(
            "You're running the AppImage. Download the new one from the release page and \
             replace the file you launched."
                .to_string(),
        ),
        InstallKind::Unknown => Some(
            "Solstice can't install its own updates on this system. Download the new \
             release and install it the way you installed this one."
                .to_string(),
        ),
    }
}

fn err_result(error: impl Into<String>) -> UpdateInfo {
    UpdateInfo {
        current: CURRENT.to_string(),
        latest: None,
        update_available: false,
        url: releases_page(),
        deb_url: None,
        error: Some(error.into()),
        install_hint: None,
    }
}

/// Check for the latest release and compare it to the running version.
/// Never errors — failures come back in `UpdateInfo.error`.
///
/// Primary path avoids `api.github.com` entirely (its unauthenticated limit is
/// only 60 requests/hour/IP, which is easy to exhaust): GitHub's *web* endpoint
/// `github.com/<repo>/releases/latest` 302-redirects to the tagged release, and
/// the `.deb` asset name is deterministic, so we can resolve everything from the
/// redirect target with no API call. The API is only used as a rare fallback.
pub async fn check() -> UpdateInfo {
    match latest_tag_via_web().await {
        Ok(tag) => build_info(&tag),
        // The web endpoint is essentially never rate-limited; if it fails
        // (offline, HTML changed), fall back to the API once.
        Err(_) => check_via_api().await,
    }
}

/// Resolve the latest release tag from the web redirect, no API call.
async fn latest_tag_via_web() -> Result<String, String> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("https://github.com/{REPO}/releases/latest");
    let resp = client
        .get(&url)
        .header("User-Agent", format!("Solstice/{CURRENT}"))
        .send()
        .await
        .map_err(|_| "No network connection".to_string())?;

    // With redirects disabled, a repo with releases returns 302 →
    // Location: https://github.com/<repo>/releases/tag/<tag>. No releases → 404.
    let location = resp
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| format!("no redirect (status {})", resp.status().as_u16()))?;

    let tag = location
        .rsplit('/')
        .find(|s| !s.is_empty())
        .unwrap_or("")
        .trim()
        .to_string();
    if tag.is_empty() {
        return Err("could not parse latest tag".to_string());
    }
    Ok(tag)
}

/// Build an `UpdateInfo` from a release tag, constructing the `.deb` URL from
/// our deterministic asset naming (`Solstice_<version>_amd64.deb`).
fn build_info(tag: &str) -> UpdateInfo {
    let latest = tag.trim_start_matches(['v', 'V']).to_string();
    let kind = detect_install_kind();
    // Only a dpkg install can be updated in place; elsewhere withholding the
    // URL is what hides the Install button in the UI.
    let deb_url = (kind == InstallKind::Deb).then(|| {
        format!("https://github.com/{REPO}/releases/download/{tag}/Solstice_{latest}_amd64.deb")
    });
    UpdateInfo {
        current: CURRENT.to_string(),
        update_available: is_newer(&latest, CURRENT),
        latest: Some(latest),
        url: format!("https://github.com/{REPO}/releases/tag/{tag}"),
        deb_url,
        error: None,
        install_hint: install_hint(kind),
    }
}

/// Fallback: query the GitHub API (rate-limited to 60/hr/IP unauthenticated).
async fn check_via_api() -> UpdateInfo {
    let api = format!("https://api.github.com/repos/{REPO}/releases/latest");
    let res = reqwest::Client::new()
        .get(&api)
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", format!("Solstice/{CURRENT}"))
        .send()
        .await;

    let resp = match res {
        Ok(r) => r,
        Err(_) => return err_result("No network connection"),
    };
    // Surface rate limiting with a clear, actionable message instead of a raw 403.
    if resp.status().as_u16() == 403
        && resp
            .headers()
            .get("x-ratelimit-remaining")
            .and_then(|v| v.to_str().ok())
            == Some("0")
    {
        return err_result("GitHub rate limit reached — try again later");
    }
    if !resp.status().is_success() {
        return err_result(format!("GitHub returned {}", resp.status().as_u16()));
    }
    let json: serde_json::Value = match resp.json().await {
        Ok(j) => j,
        Err(_) => return err_result("Unexpected response"),
    };

    let tag = json
        .get("tag_name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if tag.is_empty() {
        return err_result("No releases found");
    }
    let latest = tag.trim_start_matches(['v', 'V']).to_string();
    let url = json
        .get("html_url")
        .and_then(|v| v.as_str())
        .map(String::from)
        .unwrap_or_else(releases_page);
    let kind = detect_install_kind();
    let deb_url = json
        .get("assets")
        .and_then(|a| a.as_array())
        .and_then(|assets| {
            assets.iter().find_map(|a| {
                let name = a.get("name").and_then(|n| n.as_str())?;
                if name.ends_with(".deb") {
                    a.get("browser_download_url")
                        .and_then(|u| u.as_str())
                        .map(String::from)
                } else {
                    None
                }
            })
        });

    UpdateInfo {
        current: CURRENT.to_string(),
        update_available: is_newer(&latest, CURRENT),
        latest: Some(latest),
        url,
        deb_url: deb_url.filter(|_| kind == InstallKind::Deb),
        error: None,
        install_hint: install_hint(kind),
    }
}

/// Relaunch the app after an update installed a new binary.
///
/// We deliberately do **not** use `AppHandle::restart()`: it spawns the new
/// process while this one is still exiting and still holds the single-instance
/// abstract socket (see `single_instance.rs`). The new process then sees the
/// name in use, sends a `focus` signal, and exits — leaving nothing running,
/// which is exactly the "had to relaunch manually" symptom.
///
/// Instead we spawn a detached helper that sleeps ~1s — long enough for THIS
/// process to exit and the kernel to release the abstract name — then `exec`s
/// the new binary, which now binds the socket cleanly. The caller exits right
/// after. The helper runs in its own process group so the parent's exit can't
/// take it down.
pub fn relaunch_for_update() {
    let Ok(exe) = std::env::current_exe() else {
        log::warn!("update: current_exe() failed; cannot relaunch");
        return;
    };
    // apt replaced the binary file, so /proc/self/exe (what current_exe reads)
    // now points at the old, unlinked inode and the path comes back with a
    // literal " (deleted)" suffix. Exec'ing that fails. Strip it — the new
    // binary lives at the same path (e.g. /usr/bin/solstice).
    let exe_str = exe.to_string_lossy();
    let exe_path = exe_str.strip_suffix(" (deleted)").unwrap_or(&exe_str).to_string();
    let mut cmd = std::process::Command::new("sh");
    // `$0` carries the exe path as a positional arg, so paths with spaces or
    // shell metacharacters pass through verbatim (no string interpolation).
    cmd.arg("-c").arg("sleep 1; exec \"$0\"").arg(&exe_path);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    match cmd.spawn() {
        Ok(_) => log::info!("update: relaunch helper spawned for {exe_path}"),
        Err(e) => log::warn!("update: could not spawn relaunch helper: {e}"),
    }
}

/// Download the release `.deb` and install it with apt via PolicyKit. `pkexec`
/// shows the system password dialog. Returns Ok once apt exits 0.
pub async fn download_and_install(deb_url: String) -> Result<(), String> {
    // The UI hides the Install button off dpkg, but the procedure is reachable
    // from RPC — refuse rather than run apt-get where pacman owns the binary.
    let kind = detect_install_kind();
    if kind != InstallKind::Deb {
        return Err(install_hint(kind)
            .unwrap_or_else(|| "This install can't be updated in-app".to_string()));
    }

    let bytes = reqwest::Client::new()
        .get(&deb_url)
        .header("User-Agent", format!("Solstice/{CURRENT}"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;

    let path = std::env::temp_dir().join("solstice-update.deb");
    std::fs::write(&path, &bytes).map_err(|e| format!("Could not save update: {e}"))?;
    log::info!("update: downloaded {} bytes to {}", bytes.len(), path.display());

    let output = tokio::process::Command::new("pkexec")
        .arg("apt-get")
        .arg("install")
        .arg("-y")
        .arg("--allow-downgrades")
        .arg(&path)
        .output()
        .await
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "pkexec (PolicyKit) is not available".to_string()
            } else {
                e.to_string()
            }
        })?;

    let _ = std::fs::remove_file(&path);

    if output.status.success() {
        log::info!("update: installed successfully");
        return Ok(());
    }
    // 126/127: PolicyKit auth dismissed/cancelled.
    if matches!(output.status.code(), Some(126) | Some(127)) {
        return Err("Authentication cancelled".to_string());
    }
    let detail = String::from_utf8_lossy(&output.stderr);
    let detail = detail.trim();
    Err(detail
        .lines()
        .last()
        .map(str::to_string)
        .unwrap_or_else(|| format!("apt-get exited with {:?}", output.status.code())))
}
