//! Gives development builds the Solstice window icon on Wayland.
//!
//! A Wayland compositor doesn't take a window icon from the app: it looks up
//! the desktop entry for the window's app id (`solstice`, the binary name) and
//! uses that entry's `Icon`. KWin and GNOME Shell both match on the entry's
//! `StartupWMClass` when no `solstice.desktop` exists, so the installed
//! `Solstice.desktop` (deb and Arch packages, `StartupWMClass=solstice`) covers
//! release builds. A debug build runs from the source tree with no entry
//! installed, and KDE then shows its generic Wayland "W" instead.
//!
//! In debug builds only, this writes a hidden (`NoDisplay`) entry to the user's
//! applications folder that points at the repo's icon. It adds no launcher, and
//! the entry is rewritten only when its content changes. KDE finds entries by
//! `StartupWMClass` through its service cache, so a new entry also triggers a
//! cache rebuild (where `kbuildsycoca6` exists) before the window appears.

use std::path::PathBuf;

const ENTRY_FILE: &str = "solstice-dev.desktop";

pub fn ensure() {
    if let Err(e) = write_entry() {
        log::debug!("dev desktop entry not written: {e}");
    }
}

fn write_entry() -> std::io::Result<()> {
    let Some(data_dir) = dirs::data_dir() else {
        return Ok(());
    };
    let icon = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("icons/128x128@2x.png");
    let exe = std::env::current_exe()?;
    let content = format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name=Solstice (development build)\n\
         Exec={}\n\
         Icon={}\n\
         StartupWMClass=solstice\n\
         NoDisplay=true\n",
        exe.display(),
        icon.display(),
    );
    let dir = data_dir.join("applications");
    let path = dir.join(ENTRY_FILE);
    if std::fs::read_to_string(&path).is_ok_and(|existing| existing == content) {
        return Ok(());
    }
    std::fs::create_dir_all(&dir)?;
    std::fs::write(&path, content)?;
    // Blocking on purpose: it takes well under a second, and the window must
    // not map before the cache knows the entry. Missing tool: not KDE, fine.
    let _ = std::process::Command::new("kbuildsycoca6")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
    Ok(())
}
