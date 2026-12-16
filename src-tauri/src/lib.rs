#[cfg(all(target_os = "linux", debug_assertions))]
mod dev_desktop_entry;
pub mod engine;
mod google_meet;
pub mod http;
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
mod telemetry;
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
        // SOLSTICE_GDK_BACKEND overrides the GTK backend for this app only.
        // Sessions predefine GDK_BACKEND (COSMIC exports "wayland,x11"), so it
        // can't be read as a user choice. Until 1.5.2 the app forced XWayland
        // to dodge tao's Wayland CSD click bug (tauri-apps/tao#1218); tao 0.36
        // fixed it, so native Wayland is the default again. If the titlebar
        // buttons need several clicks on some desktop, run with
        // SOLSTICE_GDK_BACKEND=x11.
        if let Ok(forced) = std::env::var("SOLSTICE_GDK_BACKEND") {
            std::env::set_var("GDK_BACKEND", forced);
        }
    }

    // On Wayland the window's app id is GLib's program name, and desktops look
    // the icon up by matching it to a desktop entry's file name, case and all.
    // The packages install Solstice.desktop (tauri-bundler names it after
    // productName), while the program name defaults to the binary's,
    // "solstice": no match, so KDE drew its generic Wayland icon. Name the
    // program after the entry, before GTK starts. Wayland only: on X11 the
    // program name is also WM_CLASS's instance name, which the entry's
    // StartupWMClass=solstice already matches.
    #[cfg(target_os = "linux")]
    {
        let backend = std::env::var("GDK_BACKEND").unwrap_or_default();
        let on_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some()
            && (backend.is_empty() || backend.starts_with("wayland"));
        if on_wayland {
            glib::set_prgname(Some("Solstice"));
        }
    }

    // Debug builds have no installed desktop entry, so Wayland desktops would
    // show a generic icon for the window. See dev_desktop_entry.
    #[cfg(all(target_os = "linux", debug_assertions))]
    dev_desktop_entry::ensure();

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
            telemetry::start();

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

                let config = solstice_config::SolsticeConfig::load();
                let initial = tray::render(
                    tray::TrayStyle::parse(&config.tray_style),
                    chrono::Local::now().day(),
                    false,
                    true,
                );
                match tauri::tray::TrayIconBuilder::with_id(tray::TRAY_ID)
                    .icon(initial)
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
