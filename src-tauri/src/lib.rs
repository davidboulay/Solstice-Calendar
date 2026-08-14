pub mod engine;
mod google_meet;
#[cfg(target_os = "linux")]
mod linux_reminders;
mod notifications;
mod oauth;
// Public because the engine's own public API speaks in these types —
// `Engine::update_event(UpdateEventInput)` isn't callable if the type can't be
// named. The examples that exercise the real write path need exactly that.
pub mod routes;
#[cfg(target_os = "linux")]
mod single_instance;

/// Label of the "meeting starting" overlay window. Must match
/// MEET_OVERLAY_LABEL in src/lib/meet-overlay.ts.
pub const MEET_OVERLAY_LABEL: &str = "meet-overlay";
mod tray;
mod updater;

use routes::config::{ConfigApi, ConfigApiImpl};
use routes::engine::{EngineApi, EngineApiImpl};
use routes::google::{GoogleApi, GoogleApiImpl};
use routes::platform::{PlatformApi, PlatformApiImpl, needs_native_decorations};
use tauri::{Emitter, Manager};
use taurpc::Router;

/// Frontend event fired when a reminder notification is clicked, carrying the
/// deep-link token "<startEpochMs>::<eventInstanceId>".
const OPEN_EVENT: &str = "open-event";

/// Frontend event fired from the tray "Settings" item; the main window opens
/// the Settings window in response (it owns the window-creation logic).
const OPEN_SETTINGS_EVENT: &str = "open-settings";

/// Parse `--open-event=<token>` from the process arguments, if present.
fn open_event_token() -> Option<String> {
    std::env::args()
        .find_map(|a| a.strip_prefix("--open-event=").map(str::to_string))
        .filter(|s| !s.is_empty())
}

const MIN_WINDOW_WIDTH: f64 = 300.0;
const MIN_WINDOW_HEIGHT: f64 = 600.0;

/// Creates the taurpc router. Exposed for type generation.
pub fn create_router() -> Router<tauri::Wry> {
    Router::new()
        .merge(PlatformApiImpl.into_handler())
        .merge(ConfigApiImpl.into_handler())
        .merge(GoogleApiImpl.into_handler())
        .merge(EngineApiImpl.into_handler())
}

fn spawn_reminder_loop_if_needed(app: &tauri::App) {
    #[cfg(target_os = "linux")]
    if !linux_reminders::should_run_in_process_reminders() {
        log::info!("solstice-notifierd is active — skipping in-process reminder loop");
        return;
    }

    tokio::spawn(notifications::run_reminder_loop(app.handle().clone()));
}

#[tokio::main]
pub async fn run() {
    // The native titlebar (drawn by the WM/compositor) follows the OS GTK theme
    // so the window chrome matches the user's system light/dark setting, like a
    // native COSMIC app. (We intentionally do NOT force GTK_THEME here.)

    // WebKitGTK's DMABUF renderer renders blurry/low-res content on a number of
    // Linux GPU/driver setups; disabling it makes the webview render crisply at
    // native resolution. Must be set before WebKitGTK initializes.
    #[cfg(target_os = "linux")]
    unsafe {
        if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
        // tao's custom Wayland CSD blocks mouse events on the titlebar
        // buttons (clicks need several tries — tauri-apps/tao#1218, fixed in
        // unreleased tao 0.36). Until that ships in a Tauri release, run GTK
        // through XWayland, where the buttons work. Scoped to desktops where
        // we show native decorations, and gated on a Wayland session with an
        // X server available. Deliberately overrides GDK_BACKEND even when
        // set: sessions (COSMIC exports "wayland,x11" globally) predefine it,
        // so it can't be read as a user choice — the app-specific
        // SOLSTICE_GDK_BACKEND is the explicit override instead.
        // TODO: remove once the workspace resolves tao >= 0.36. The
        // `xwayland_workaround` test at the bottom of this file fails the day
        // that happens, so this can't quietly outlive its reason.
        if let Ok(forced) = std::env::var("SOLSTICE_GDK_BACKEND") {
            std::env::set_var("GDK_BACKEND", forced);
        } else if needs_native_decorations()
            && std::env::var_os("WAYLAND_DISPLAY").is_some()
            && std::env::var_os("DISPLAY").is_some()
        {
            std::env::set_var("GDK_BACKEND", "x11");
        }
    }

    // Single-instance: on Linux we use a Unix socket because
    // `tauri-plugin-single-instance` panics under our runtime config (zbus
    // pulls in the tokio feature transitively from xdg-portal). On
    // macOS/Windows the plugin's native impl is fine.
    // If launched to open a specific event (from a notification click), forward
    // it to the running instance; otherwise just "focus".
    #[cfg(target_os = "linux")]
    let pending_open = open_event_token();
    #[cfg(target_os = "linux")]
    let mut instance_guard = {
        let message = match &pending_open {
            Some(token) => format!("open\t{token}"),
            None => "focus".to_string(),
        };
        match single_instance::try_acquire_or_signal(&message) {
            Some(g) => g,
            None => return, // existing instance was signaled; we exit.
        }
    };

    let router = create_router();

    let builder = tauri::Builder::default();

    #[cfg(not(target_os = "linux"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));

    builder
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(if cfg!(debug_assertions) {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                .clear_targets()
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::Stderr,
                ))
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::LogDir { file_name: None },
                ))
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(5))
                .max_file_size(1_000_000)
                .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal)
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            // Login launches pass --minimized; whether we actually start hidden
            // is gated by the `start_minimized` setting (see setup below).
            Some(vec!["--minimized"]),
        ))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            // Enable systemd notifications:
            #[cfg(target_os = "linux")]
            {
                linux_reminders::enable_notifierd_if_needed();
                let focus_handle = app.handle().clone();
                let open_handle = app.handle().clone();
                let focus_window = move |h: &tauri::AppHandle| {
                    if let Some(window) = h.get_webview_window("main") {
                        let _ = window.unminimize();
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                };
                let focus_window2 = focus_window;
                single_instance::spawn_listener(
                    &mut instance_guard,
                    move || focus_window(&focus_handle),
                    move |token| {
                        focus_window2(&open_handle);
                        let _ = open_handle.emit(OPEN_EVENT, token);
                    },
                );

                // Cold start via a notification click: emit once the frontend is up.
                if let Some(token) = pending_open.clone() {
                    let h = app.handle().clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(1200));
                        let _ = h.emit(OPEN_EVENT, token);
                    });
                }
            }

            spawn_reminder_loop_if_needed(app);

            // System-tray icon showing today's date + a pending-notification dot.
            {
                use chrono::Datelike;
                use tauri::menu::{Menu, MenuItem};

                let show_main = |app: &tauri::AppHandle| {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.unminimize();
                        let _ = w.show();
                        let _ = w.set_focus();
                    }
                };

                // AppIndicator (Linux) only shows an icon that has a menu, so we
                // always attach one (Open / Quit).
                let open_item = MenuItem::with_id(app, "tray_open", "Open Solstice", true, None::<&str>)?;
                let settings_item =
                    MenuItem::with_id(app, "tray_settings", "Settings", true, None::<&str>)?;
                let quit_item = MenuItem::with_id(app, "tray_quit", "Quit", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&open_item, &settings_item, &quit_item])?;

                let initial = tray::render_day_icon(chrono::Local::now().day(), false, true);
                match tauri::tray::TrayIconBuilder::with_id(tray::TRAY_ID)
                    .icon(initial)
                    .icon_as_template(false)
                    .tooltip("Solstice")
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(move |app, event| match event.id().as_ref() {
                        "tray_open" => show_main(app),
                        "tray_settings" => {
                            // Surface the window, then ask the (now-visible) main
                            // window to open the Settings window.
                            show_main(app);
                            let _ = app.emit(OPEN_SETTINGS_EVENT, ());
                        }
                        "tray_quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let tauri::tray::TrayIconEvent::Click {
                            button: tauri::tray::MouseButton::Left,
                            button_state: tauri::tray::MouseButtonState::Up,
                            ..
                        } = event
                            && let Some(w) = tray.app_handle().get_webview_window("main")
                        {
                            let _ = w.unminimize();
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    })
                    .build(app)
                {
                    Ok(_) => log::info!("Tray icon created"),
                    Err(e) => log::error!("Failed to create tray icon: {e}"),
                }
                tray::init(app.handle());
                // Keep the day number current (also rolls over at midnight).
                let h = app.handle().clone();
                tokio::spawn(async move {
                    let _ = h; // handle kept alive via tray::APP
                    loop {
                        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                        tray::refresh();
                    }
                });
            }

            // Start hidden to the tray only when launched at login (--minimized)
            // and the user left "Start minimized" on. Other launches show the
            // window. The window is created hidden (visible:false) to avoid a
            // flash before we decide.
            let minimized_start = std::env::args().any(|a| a == "--minimized")
                && solstice_config::SolsticeConfig::load().start_minimized;

            if let Some(window) = app.get_webview_window("main") {
                // The window is created decorated (tauri.conf.json) so stacking
                // WMs get GTK's well-tested "decorated from birth" path — adding
                // the header bar after realization left its buttons with flaky
                // hit regions on GTK/Wayland. Tiling WMs strip it here instead.
                if needs_native_decorations() {
                    // Let the titlebar/chrome follow the OS light/dark setting.
                    let _ = window.set_theme(None);
                } else {
                    let _ = window.set_decorations(false);
                }
                let _ = window.set_min_size(Some(tauri::LogicalSize::new(
                    MIN_WINDOW_WIDTH,
                    MIN_WINDOW_HEIGHT,
                )));
                if !minimized_start {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // Closing the main window hides it instead of quitting, so the
                // app keeps running in the background: the tray icon stays and
                // reminder notifications keep firing. Use the tray's "Quit"
                // item to exit fully. (Other windows, e.g. Settings, close
                // normally.)
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(router.into_handler())
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows,
                ..
            } = _event
            {
                if !has_visible_windows {
                    if let Some(window) = _app_handle.get_webview_window("main") {
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
            }
        });
}

/// Expiry date for the `GDK_BACKEND=x11` workaround in [`run`].
///
/// The workaround hides the very signal that would tell us it's obsolete:
/// forcing GTK through XWayland means the Wayland CSD path is never exercised,
/// so the day tao's fix (tauri-apps/tao#1218) lands, nothing about running the
/// app looks any different. Left to normal use, the block would outlive its
/// reason indefinitely. This test is the tripwire instead — it reads the
/// lockfile and fails as soon as a `cargo update` pulls the fix in.
#[cfg(test)]
mod xwayland_workaround {
    /// First tao release carrying the Wayland CSD fix.
    const FIX: (u32, u32, u32) = (0, 36, 0);

    fn parse_version(raw: &str) -> Option<(u32, u32, u32)> {
        let mut parts = raw.split('.');
        let mut next = || parts.next()?.parse().ok();
        Some((next()?, next()?, next()?))
    }

    /// Newest `tao` in a Cargo.lock. tao can appear more than once when
    /// something in the tree holds an older major, and only the newest tells
    /// us whether the fix is reachable.
    fn newest_tao(lock: &str) -> Option<(u32, u32, u32)> {
        let mut newest = None;
        let mut lines = lock.lines();
        while let Some(line) = lines.next() {
            if line.trim() != "[[package]]" {
                continue;
            }
            let (mut name, mut version) = (None, None);
            for entry in lines.by_ref() {
                let entry = entry.trim();
                if entry.is_empty() {
                    break;
                }
                if let Some(v) = entry.strip_prefix("name = ") {
                    name = Some(v.trim_matches('"').to_owned());
                } else if let Some(v) = entry.strip_prefix("version = ") {
                    version = parse_version(v.trim_matches('"'));
                }
            }
            if name.as_deref() == Some("tao") {
                newest = newest.max(version);
            }
        }
        newest
    }

    /// Guards the parser itself. Without this the tripwire could silently stop
    /// recognising tao — reading as "not fixed yet" forever, which is the one
    /// failure mode a reminder like this must not have.
    #[test]
    fn parser_reads_the_newest_tao() {
        let lock = r#"
[[package]]
name = "tao"
version = "0.35.3"
source = "registry+https://github.com/rust-lang/crates.io-index"

[[package]]
name = "tauri-runtime-wry"
version = "2.11.4"

[[package]]
name = "tao"
version = "0.34.8"
"#;
        assert_eq!(newest_tao(lock), Some((0, 35, 3)));
        assert_eq!(newest_tao("[[package]]\nname = \"wry\"\nversion = \"0.55.0\""), None);
    }

    /// Fails once the lockfile carries tao >= 0.36 — at which point the
    /// workaround is dead weight and should come out.
    #[test]
    fn workaround_is_still_needed() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.lock");
        let lock = std::fs::read_to_string(path).expect("read Cargo.lock");
        // Absence is a failure, not a pass: if tao leaves the tree entirely the
        // workaround is also pointless, and that deserves a look either way.
        let tao = newest_tao(&lock).expect("no tao in Cargo.lock — has the runtime changed?");

        let (major, minor, patch) = tao;
        assert!(
            tao < FIX,
            "Cargo.lock now resolves tao {major}.{minor}.{patch}, which carries the Wayland \
             CSD fix (tauri-apps/tao#1218). The XWayland workaround in `run` is no longer \
             needed:\n\n  \
             1. Delete the `GDK_BACKEND=x11` block in src-tauri/src/lib.rs.\n  \
             2. Verify min/max/close respond to single clicks on COSMIC (Wayland) — this \
             regressed twice before, so check it by hand.\n  \
             3. Delete this test module.\n"
        );
    }
}
