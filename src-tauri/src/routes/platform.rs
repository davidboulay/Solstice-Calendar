/// Returns true when the window should use OS-native decorations.
///
/// - macOS uses the overlay titlebar configured in `tauri.macos.conf.json`.
/// - Linux only decorates on known stacking WMs (GNOME, KDE, etc.); tiling
///   WMs like Hyprland/sway/i3 stay decoration-free as the app expects.
/// - Windows always decorates.
pub fn needs_native_decorations() -> bool {
    #[cfg(target_os = "windows")]
    return true;

    #[cfg(target_os = "macos")]
    return false;

    #[cfg(target_os = "linux")]
    {
        let Ok(desktop) = std::env::var("XDG_CURRENT_DESKTOP") else {
            return false;
        };
        const STACKING_WMS: &[&str] = &[
            "COSMIC",
            "GNOME",
            "KDE",
            "XFCE",
            "X-CINNAMON",
            "CINNAMON",
            "MATE",
            "LXQT",
            "LXDE",
            "PANTHEON",
            "BUDGIE",
            "UNITY",
            "DEEPIN",
        ];
        let desktop_upper = desktop.to_uppercase();
        return STACKING_WMS.iter().any(|wm| desktop_upper.contains(wm));
    }

    #[allow(unreachable_code)]
    false
}

use tauri::Manager;

#[taurpc::procedures(path = "platform", export_to = "../src/rpc/bindings.ts")]
pub trait PlatformApi {
    async fn needs_native_decorations() -> bool;
    async fn set_tray_pending(pending: bool);
    async fn check_for_update() -> crate::updater::UpdateInfo;
    async fn install_update(deb_url: String) -> Result<(), String>;
    // Relaunch the app (used after an update installs the new binary).
    async fn restart_app<R: tauri::Runtime>(app_handle: tauri::AppHandle<R>);
    // Close the "meeting starting" overlay, and raise it — both from the
    // backend, which owns window lifecycle.
    async fn close_meet_overlay<R: tauri::Runtime>(app_handle: tauri::AppHandle<R>);
    async fn focus_meet_overlay<R: tauri::Runtime>(app_handle: tauri::AppHandle<R>);
}

#[derive(Clone)]
pub struct PlatformApiImpl;

#[taurpc::resolvers]
impl PlatformApi for PlatformApiImpl {
    async fn needs_native_decorations(self) -> bool {
        needs_native_decorations()
    }
    async fn set_tray_pending(self, pending: bool) {
        crate::tray::set_pending(pending);
    }
    async fn check_for_update(self) -> crate::updater::UpdateInfo {
        crate::updater::check().await
    }
    async fn install_update(self, deb_url: String) -> Result<(), String> {
        crate::updater::download_and_install(deb_url).await
    }
    /// Destroy the overlay window, whatever state its webview is in.
    ///
    /// `destroy` rather than the webview's own `close()`: close only *requests*
    /// a close, and every exit the overlay had lived inside its own page — so a
    /// fullscreen, always-on-top, undecorated window with no titlebar could sit
    /// there unclosable. Owning this in the backend means the buttons work even
    /// if the page's own window handle doesn't.
    async fn close_meet_overlay<R: tauri::Runtime>(self, app_handle: tauri::AppHandle<R>) {
        if let Some(w) = app_handle.get_webview_window(crate::MEET_OVERLAY_LABEL) {
            if let Err(e) = w.destroy() {
                log::error!("meet overlay: destroy failed: {e}");
            }
        }
    }

    /// Put the overlay in front. Creating it with `focus: true` is a request the
    /// compositor may refuse (focus-stealing prevention), which is how it ended
    /// up loading behind other windows.
    async fn focus_meet_overlay<R: tauri::Runtime>(self, app_handle: tauri::AppHandle<R>) {
        let Some(w) = app_handle.get_webview_window(crate::MEET_OVERLAY_LABEL) else {
            return;
        };
        // Re-assert all three: always-on-top is what actually keeps it visible
        // when focus is denied.
        let _ = w.set_always_on_top(true);
        let _ = w.show();
        if let Err(e) = w.set_focus() {
            log::warn!("meet overlay: set_focus refused: {e}");
        }
    }

    async fn restart_app<R: tauri::Runtime>(self, app_handle: tauri::AppHandle<R>) {
        // Spawn the race-free relauncher (waits for our single-instance socket to
        // free), then exit. NOT app_handle.restart() — that races the guard and
        // the new process exits as a "duplicate", leaving nothing running.
        crate::updater::relaunch_for_update();
        app_handle.exit(0);
    }
}
