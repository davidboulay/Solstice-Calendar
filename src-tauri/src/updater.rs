//! Self-update by checking GitHub Releases for a newer version and installing
//! the release file through PolicyKit. Mirrors the Clippy updater — the Tauri
//! updater can't replace a package-managed binary, so we do it ourselves:
//!
//! - a `.deb` install gets the release `.deb`, through `pkexec apt-get install`;
//! - the release's Arch package (`solstice-calendar-bin`) gets the release
//!   `.pkg.tar.zst`, through `pkexec pacman -U`. Same package name, so pacman
//!   upgrades it in place.
//!
//! Everything else (an Arch package built from source, the AppImage, unknown
//! systems) can't be updated from here: `check` still reports the latest
//! release, but `install_url` stays None and `install_hint` says what to do.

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
    /// The release file this install can apply in-app: the `.deb` on dpkg
    /// systems, the `.pkg.tar.zst` for the release's Arch package. None when
    /// this install can't be updated from the app.
    pub install_url: Option<String>,
    /// Human-readable reason the check failed, if any.
    pub error: Option<String>,
    /// How to update by hand, when this install format can't be updated in-app.
    /// None exactly when `install_url` is offered.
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
    /// The release's Arch package, `solstice-calendar-bin` — `pkexec pacman -U`
    /// of the next release's package upgrades it in place.
    PacmanBin,
    /// Any other pacman install, e.g. `solstice-calendar` built from source:
    /// installing the `-bin` package over it would hit pacman's conflict
    /// prompt, so it updates the way it was installed.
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
        return match pacman_owner().as_deref() {
            Some(BIN_PKG) => InstallKind::PacmanBin,
            _ => InstallKind::Pacman,
        };
    }
    if std::path::Path::new("/var/lib/dpkg/status").is_file() {
        return InstallKind::Deb;
    }
    InstallKind::Unknown
}

/// The Arch package the release ships (see `aur/PKGBUILD-bin`).
const BIN_PKG: &str = "solstice-calendar-bin";

/// The running binary's path. After an upgrade replaced the file,
/// `/proc/self/exe` reads back with a literal " (deleted)" suffix; the new
/// binary lives at the same path, so strip it.
fn exe_path() -> Option<String> {
    let exe = std::env::current_exe().ok()?;
    let exe = exe.to_string_lossy();
    Some(exe.strip_suffix(" (deleted)").unwrap_or(&exe).to_string())
}

/// The pacman package that owns the running binary, if any (`pacman -Qqo`).
fn pacman_owner() -> Option<String> {
    let out = std::process::Command::new("pacman")
        .arg("-Qqo")
        .arg(exe_path()?)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!name.is_empty()).then_some(name)
}

/// The release file name this install applies, or None if it can't.
fn asset_name(kind: InstallKind, version: &str) -> Option<String> {
    match kind {
        InstallKind::Deb => Some(format!("Solstice_{version}_amd64.deb")),
        InstallKind::PacmanBin => Some(format!("{BIN_PKG}-{version}-1-x86_64.pkg.tar.zst")),
        _ => None,
    }
}

/// The file extension this install applies, or None if it can't.
fn asset_suffix(kind: InstallKind) -> Option<&'static str> {
    match kind {
        InstallKind::Deb => Some(".deb"),
        InstallKind::PacmanBin => Some(".pkg.tar.zst"),
        _ => None,
    }
}

/// The manual-update instruction for formats we can't install over.
/// None for `.deb`, which the in-app installer handles.
fn install_hint(kind: InstallKind) -> Option<String> {
    match kind {
        InstallKind::Deb | InstallKind::PacmanBin => None,
        InstallKind::Pacman => Some(
            "This copy of Solstice was built from source with makepkg. Pull the new \
             version and build it again (just package-arch), or switch to the release's \
             Arch package, which updates from here."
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
        install_url: None,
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
    let client = crate::http::builder()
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

/// Build an `UpdateInfo` from a release tag, constructing the file URL from our
/// deterministic asset naming (`Solstice_<version>_amd64.deb`,
/// `solstice-calendar-bin-<version>-1-x86_64.pkg.tar.zst`).
fn build_info(tag: &str) -> UpdateInfo {
    let latest = tag.trim_start_matches(['v', 'V']).to_string();
    let kind = detect_install_kind();
    // Withholding the URL is what hides the Install button in the UI.
    let install_url = asset_name(kind, &latest)
        .map(|name| format!("https://github.com/{REPO}/releases/download/{tag}/{name}"));
    UpdateInfo {
        current: CURRENT.to_string(),
        update_available: is_newer(&latest, CURRENT),
        latest: Some(latest),
        url: format!("https://github.com/{REPO}/releases/tag/{tag}"),
        install_url,
        error: None,
        install_hint: install_hint(kind),
    }
}

/// Fallback: query the GitHub API (rate-limited to 60/hr/IP unauthenticated).
async fn check_via_api() -> UpdateInfo {
    let api = format!("https://api.github.com/repos/{REPO}/releases/latest");
    let res = crate::http::client()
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
    let install_url = asset_suffix(kind).and_then(|suffix| {
        json.get("assets")
            .and_then(|a| a.as_array())
            .and_then(|assets| {
                assets.iter().find_map(|a| {
                    let name = a.get("name").and_then(|n| n.as_str())?;
                    if name.ends_with(suffix) {
                        a.get("browser_download_url")
                            .and_then(|u| u.as_str())
                            .map(String::from)
                    } else {
                        None
                    }
                })
            })
    });

    UpdateInfo {
        current: CURRENT.to_string(),
        update_available: is_newer(&latest, CURRENT),
        latest: Some(latest),
        url,
        install_url,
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
    // The package manager replaced the binary file, so /proc/self/exe now
    // points at the old, unlinked inode; exe_path() strips the " (deleted)"
    // suffix, since exec'ing that path fails.
    let Some(exe_path) = exe_path() else {
        log::warn!("update: current_exe() failed; cannot relaunch");
        return;
    };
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

/// Accept only an https asset of our own GitHub release with the given suffix
/// (`https://github.com/<REPO>/releases/download/<tag>/<name><suffix>`). The URL
/// arrives over RPC, so it is never trusted to point anywhere else before it
/// is handed to `apt-get` or `pacman` as root.
fn validate_asset_url(raw: &str, suffix: &str) -> Result<url::Url, String> {
    let bad = || "Refusing update: unexpected download URL".to_string();
    let url = url::Url::parse(raw).map_err(|_| bad())?;
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(bad());
    }
    let segments: Vec<&str> = url.path_segments().map(|s| s.collect()).unwrap_or_default();
    let (owner, repo) = REPO.split_once('/').ok_or_else(bad)?;
    match segments.as_slice() {
        [o, r, "releases", "download", tag, name]
            if o.eq_ignore_ascii_case(owner)
                && r.eq_ignore_ascii_case(repo)
                && !tag.is_empty()
                && *tag != ".."
                && name.ends_with(suffix)
                && name.len() > suffix.len() =>
        {
            Ok(url)
        }
        _ => Err(bad()),
    }
}

/// Create a uniquely named, owner-only directory under the temp dir.
fn create_private_dir() -> std::io::Result<std::path::PathBuf> {
    let base = std::env::temp_dir();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut last_err = None;
    for attempt in 0..16u32 {
        let dir = base.join(format!(
            "solstice-update-{}-{nanos:x}-{attempt}",
            std::process::id()
        ));
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        // `create` (not `create_all`) fails if the path exists, so a
        // pre-planted directory or symlink is never reused.
        match builder.create(&dir) {
            Ok(()) => return Ok(dir),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => last_err = Some(e),
            Err(e) => return Err(e),
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::Error::other("no unique temp dir")))
}

fn write_new_file(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    f.write_all(bytes)?;
    f.sync_all()
}

/// Download the release file and install it through PolicyKit: `apt-get
/// install` for a `.deb`, `pacman -U` for the Arch package. `pkexec` shows the
/// system password dialog. Returns Ok once the package manager exits 0.
pub async fn download_and_install(install_url: String) -> Result<(), String> {
    // The UI hides the Install button where we can't install, but the procedure
    // is reachable from RPC — refuse rather than guess.
    let kind = detect_install_kind();
    let Some(suffix) = asset_suffix(kind) else {
        return Err(install_hint(kind)
            .unwrap_or_else(|| "This install can't be updated in-app".to_string()));
    };

    let install_url = validate_asset_url(&install_url, suffix)?;
    let bytes = crate::http::download_client()
        .map_err(|e| e.to_string())?
        .get(install_url.as_str())
        .header("User-Agent", format!("Solstice/{CURRENT}"))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;

    // A fresh private directory (0700, created exclusively) rather than a
    // predictable /tmp path another local user could pre-create or swap
    // between the download and the package manager reading it as root.
    let dir = create_private_dir().map_err(|e| format!("Could not save update: {e}"))?;
    let path = dir.join(format!("solstice-update{suffix}"));
    if let Err(e) = write_new_file(&path, &bytes) {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(format!("Could not save update: {e}"));
    }
    log::info!("update: downloaded {} bytes to {}", bytes.len(), path.display());

    let (tool, args): (&str, &[&str]) = match kind {
        InstallKind::Deb => ("apt-get", &["install", "-y", "--allow-downgrades"]),
        _ => ("pacman", &["-U", "--noconfirm"]),
    };
    let output = tokio::process::Command::new("pkexec")
        .arg(tool)
        .args(args)
        .arg(&path)
        .output()
        .await;
    let _ = std::fs::remove_dir_all(&dir);
    let output = output.map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "pkexec (PolicyKit) is not available".to_string()
        } else {
            e.to_string()
        }
    })?;

    if output.status.success() {
        log::info!("update: installed successfully with {tool}");
        restart_notifierd();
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
        .unwrap_or_else(|| format!("{tool} exited with {:?}", output.status.code())))
}

/// The reminder service keeps running the old binary after an upgrade until
/// something restarts it. `try-restart` only touches it when it's running, so
/// a user who turned it off keeps it off.
fn restart_notifierd() {
    match std::process::Command::new("systemctl")
        .args(["--user", "try-restart", "solstice-notifierd.service"])
        .status()
    {
        Ok(s) if s.success() => log::info!("update: restarted solstice-notifierd"),
        Ok(s) => log::warn!("update: solstice-notifierd restart exited with {s}"),
        Err(e) => log::warn!("update: could not restart solstice-notifierd: {e}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asset_url_accepts_our_release_assets() {
        let ok = format!("https://github.com/{REPO}/releases/download/v1.5.2/Solstice_1.5.2_amd64.deb");
        assert!(validate_asset_url(&ok, ".deb").is_ok());
        let pkg = format!(
            "https://github.com/{REPO}/releases/download/v1.7.5/{}",
            asset_name(InstallKind::PacmanBin, "1.7.5").unwrap()
        );
        assert!(validate_asset_url(&pkg, ".pkg.tar.zst").is_ok());
        // The API may return the repo in another case.
        let lower = format!(
            "https://github.com/{}/releases/download/v1.5.2/Solstice_1.5.2_amd64.deb",
            REPO.to_ascii_lowercase()
        );
        assert!(validate_asset_url(&lower, ".deb").is_ok());
    }

    #[test]
    fn asset_url_rejects_everything_else() {
        for bad in [
            format!("http://github.com/{REPO}/releases/download/v1/Solstice.deb"),
            format!("https://evil.example/{REPO}/releases/download/v1/Solstice.deb"),
            format!("https://github.com.evil.example/{REPO}/releases/download/v1/Solstice.deb"),
            format!("https://user@github.com/{REPO}/releases/download/v1/Solstice.deb"),
            "https://github.com/someone/else/releases/download/v1/Solstice.deb".to_string(),
            format!("https://github.com/{REPO}/releases/download/v1/Solstice.sh"),
            format!("https://github.com/{REPO}/releases/download/v1/x/Solstice.deb"),
            format!("https://github.com/{REPO}/releases/download/v1/Solstice.deb?x=1"),
            "file:///tmp/Solstice.deb".to_string(),
            "not a url".to_string(),
        ] {
            assert!(validate_asset_url(&bad, ".deb").is_err(), "accepted {bad}");
        }
        // The suffix is the install kind's: a .deb URL is no Arch package.
        let deb = format!("https://github.com/{REPO}/releases/download/v1/Solstice_1_amd64.deb");
        assert!(validate_asset_url(&deb, ".pkg.tar.zst").is_err());
    }

    #[test]
    fn asset_names_match_the_release_files() {
        assert_eq!(asset_name(InstallKind::Deb, "1.7.4").unwrap(), "Solstice_1.7.4_amd64.deb");
        assert_eq!(
            asset_name(InstallKind::PacmanBin, "1.7.4").unwrap(),
            "solstice-calendar-bin-1.7.4-1-x86_64.pkg.tar.zst"
        );
        assert!(asset_name(InstallKind::Pacman, "1.7.4").is_none());
        assert!(asset_name(InstallKind::AppImage, "1.7.4").is_none());
    }

    #[test]
    fn private_dir_is_owner_only() {
        let dir = create_private_dir().unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&dir).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o700);
        }
        let file = dir.join("x.deb");
        write_new_file(&file, b"abc").unwrap();
        // Never overwrites an existing file.
        assert!(write_new_file(&file, b"def").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
