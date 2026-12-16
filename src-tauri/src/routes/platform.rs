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
    async fn install_update(install_url: String) -> Result<(), String>;
    // A desktop notification that a new version is out, for when the window
    // is hidden in the tray and the in-app notice would go unseen.
    async fn notify_update<R: tauri::Runtime>(app_handle: tauri::AppHandle<R>, version: String);
    // Relaunch the app (used after an update installs the new binary).
    async fn restart_app<R: tauri::Runtime>(app_handle: tauri::AppHandle<R>);
    // Close the "meeting starting" overlay, and raise it — both from the
    // backend, which owns window lifecycle.
    async fn close_meet_overlay<R: tauri::Runtime>(app_handle: tauri::AppHandle<R>, reason: String);
    async fn focus_meet_overlay<R: tauri::Runtime>(app_handle: tauri::AppHandle<R>);
    // Backstop close, armed by whoever opened the overlay. Lives here rather
    // than in a JS timer so it survives the opener's window reloading.
    async fn arm_meet_overlay_watchdog<R: tauri::Runtime>(
        app_handle: tauri::AppHandle<R>,
        seconds: u32,
    );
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
    async fn install_update(self, install_url: String) -> Result<(), String> {
        crate::updater::download_and_install(install_url).await
    }
    async fn notify_update<R: tauri::Runtime>(
        self,
        app_handle: tauri::AppHandle<R>,
        version: String,
    ) {
        use tauri_plugin_notification::NotificationExt;
        let shown = app_handle
            .notification()
            .builder()
            .title(format!("Solstice {version} is available"))
            .body("Open Solstice to install it.")
            .show();
        if let Err(e) = shown {
            log::warn!("update notification: {e}");
        }
    }
    /// Destroy the overlay window, whatever state its webview is in.
    ///
    /// `destroy` rather than the webview's own `close()`: close only *requests*
    /// a close, and every exit the overlay had lived inside its own page — so a
    /// fullscreen, always-on-top, undecorated window with no titlebar could sit
    /// there unclosable. Owning this in the backend means the buttons work even
    /// if the page's own window handle doesn't.
    async fn close_meet_overlay<R: tauri::Runtime>(
        self,
        app_handle: tauri::AppHandle<R>,
        reason: String,
    ) {
        // The reason travels with the call rather than being logged in the page:
        // this is the channel that provably reaches the log file.
        close_meet_overlay_now(&app_handle, &reason);
    }

    /// Put the overlay in front. Creating it with `focus: true` is a request the
    /// compositor may refuse (focus-stealing prevention), which is how it ended
    /// up loading behind other windows.
    async fn focus_meet_overlay<R: tauri::Runtime>(self, app_handle: tauri::AppHandle<R>) {
        let Some(w) = app_handle.get_webview_window(crate::MEET_OVERLAY_LABEL) else {
            log::warn!("meet overlay: asked to raise a window that isn't there");
            return;
        };
        log::info!("meet overlay: raising");
        // Re-assert all three: always-on-top is what actually keeps it visible
        // when focus is denied.
        let _ = w.set_always_on_top(true);
        let _ = w.show();
        if let Err(e) = w.set_focus() {
            log::warn!("meet overlay: set_focus refused: {e}");
        }
    }

    async fn arm_meet_overlay_watchdog<R: tauri::Runtime>(
        self,
        app_handle: tauri::AppHandle<R>,
        seconds: u32,
    ) {
        log::info!("meet overlay: watchdog armed for {seconds}s");
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(seconds as u64)).await;
            close_meet_overlay_now(&app_handle, "watchdog");
        });
    }

    async fn restart_app<R: tauri::Runtime>(self, app_handle: tauri::AppHandle<R>) {
        // Spawn the race-free relauncher (waits for our single-instance socket to
        // free), then exit. NOT app_handle.restart() — that races the guard and
        // the new process exits as a "duplicate", leaving nothing running.
        crate::updater::relaunch_for_update();
        app_handle.exit(0);
    }
}

/// Get the overlay off the screen, and say in the log what happened at each step.
///
/// Written this way because a report of a close button that did nothing left no
/// trace whatsoever: the old command logged only a failing `destroy`, so "the
/// window was already gone", "the command never arrived" and "`destroy` returned
/// Ok and the window stayed" were indistinguishable after the fact.
///
/// `destroy` rather than `close`: close merely *requests* a close, which the
/// page can refuse. And returning Ok only means the request reached the event
/// loop — so a second later we check whether the window actually went, and if it
/// didn't, stop it covering the screen by whatever means is left.
fn close_meet_overlay_now<R: tauri::Runtime>(app_handle: &tauri::AppHandle<R>, reason: &str) {
    let Some(w) = app_handle.get_webview_window(crate::MEET_OVERLAY_LABEL) else {
        log::info!("meet overlay: close ({reason}) — already gone");
        return;
    };
    log::info!("meet overlay: close ({reason})");

    if let Err(e) = w.destroy() {
        log::error!("meet overlay: destroy failed: {e}");
        stand_down(&w);
        return;
    }

    let app_handle = app_handle.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        if let Some(w) = app_handle.get_webview_window(crate::MEET_OVERLAY_LABEL) {
            log::error!("meet overlay: still on screen a second after destroy — standing it down");
            stand_down(&w);
        } else {
            log::info!("meet overlay: closed");
        }
    });
}

/// Last resort for a window that won't be destroyed: hide it, and failing that
/// at least stop it being fullscreen and above everything, so the user can get
/// past it and close it with the compositor.
fn stand_down<R: tauri::Runtime>(w: &tauri::WebviewWindow<R>) {
    if let Err(e) = w.hide() {
        log::error!("meet overlay: hide failed too: {e}");
    }
    let _ = w.set_always_on_top(false);
    let _ = w.set_fullscreen(false);
}
