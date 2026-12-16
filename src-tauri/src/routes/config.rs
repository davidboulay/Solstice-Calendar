use solstice_config::SolsticeConfig;
use tauri::{AppHandle, Runtime};
use tauri_plugin_autostart::ManagerExt;

use crate::routes::types::{TimeFormat, TrayIconStyle};
use crate::routes::TauResult;

#[taurpc::procedures(path = "config", export_to = "../src/rpc/bindings.ts")]
pub trait ConfigApi {
    // "light" | "dark" | "system" — the Solstice appearance.
    async fn get_appearance() -> TauResult<String>;
    async fn set_appearance(appearance: String) -> TauResult<()>;
    // "solstice" | "slate" | "pine" — the color palette.
    async fn get_palette() -> TauResult<String>;
    async fn set_palette(palette: String) -> TauResult<()>;
    // Custom accent color, "#rrggbb"; None follows the palette.
    async fn get_accent() -> TauResult<Option<String>>;
    async fn set_accent(accent: Option<String>) -> TauResult<()>;
    async fn get_tray_style() -> TauResult<TrayIconStyle>;
    async fn set_tray_style(style: TrayIconStyle) -> TauResult<()>;
    // PNG data URL of a tray style with today's date.
    async fn tray_preview(style: TrayIconStyle, dark_panel: bool) -> TauResult<String>;
    async fn get_time_format() -> TauResult<TimeFormat>;
    async fn set_time_format(format: TimeFormat) -> TauResult<()>;
    async fn get_default_reminders() -> TauResult<Vec<i32>>;
    async fn set_default_reminders(minutes: Vec<i32>) -> TauResult<()>;
    async fn get_default_calendar() -> TauResult<Option<String>>;
    async fn set_default_calendar(calendar_slug: Option<String>) -> TauResult<()>;
    async fn get_notifications_enabled() -> TauResult<bool>;
    async fn set_notifications_enabled(enabled: bool) -> TauResult<()>;
    async fn get_auto_sync_enabled() -> TauResult<bool>;
    async fn set_auto_sync_enabled(enabled: bool) -> TauResult<()>;
    async fn get_start_at_login<R: Runtime>(app_handle: AppHandle<R>) -> TauResult<bool>;
    async fn set_start_at_login<R: Runtime>(
        app_handle: AppHandle<R>,
        enabled: bool,
    ) -> TauResult<()>;
    async fn get_start_minimized() -> TauResult<bool>;
    async fn set_start_minimized(enabled: bool) -> TauResult<()>;
    // The anonymous daily usage report: whether it is on.
    async fn get_usage_stats() -> TauResult<bool>;
    async fn set_usage_stats(enabled: bool) -> TauResult<()>;
    // False when this build has no analytics property or the environment
    // opts out (DO_NOT_TRACK): the switch then shows as off and locked.
    async fn usage_stats_available() -> TauResult<bool>;
    // The exact JSON the next report would send.
    async fn usage_stats_preview() -> TauResult<String>;
}

#[derive(Clone)]
pub struct ConfigApiImpl;

#[taurpc::resolvers]
impl ConfigApi for ConfigApiImpl {
    async fn get_appearance(self) -> TauResult<String> {
        Ok(SolsticeConfig::load().appearance)
    }

    async fn set_appearance(self, appearance: String) -> TauResult<()> {
        if !matches!(appearance.as_str(), "light" | "dark" | "system") {
            return Err(format!("invalid appearance: {appearance}"));
        }
        let mut config = SolsticeConfig::load();
        config.appearance = appearance;
        config.save()
    }

    async fn get_palette(self) -> TauResult<String> {
        Ok(SolsticeConfig::load().palette)
    }

    async fn get_accent(self) -> TauResult<Option<String>> {
        Ok(SolsticeConfig::load().accent)
    }

    async fn set_accent(self, accent: Option<String>) -> TauResult<()> {
        if let Some(a) = &accent {
            let hex = a.strip_prefix('#').unwrap_or("");
            if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err(format!("invalid accent color: {a}"));
            }
        }
        let mut config = SolsticeConfig::load();
        config.accent = accent.map(|a| a.to_lowercase());
        config.save()
    }

    async fn set_palette(self, palette: String) -> TauResult<()> {
        if !matches!(palette.as_str(), "solstice" | "slate" | "pine") {
            return Err(format!("invalid palette: {palette}"));
        }
        let mut config = SolsticeConfig::load();
        config.palette = palette;
        config.save()
    }

    async fn get_tray_style(self) -> TauResult<TrayIconStyle> {
        Ok(match SolsticeConfig::load().tray_style.as_str() {
            "calendar" => TrayIconStyle::Calendar,
            "logo" => TrayIconStyle::Logo,
            "mono" => TrayIconStyle::Mono,
            _ => TrayIconStyle::Date,
        })
    }

    async fn set_tray_style(self, style: TrayIconStyle) -> TauResult<()> {
        let mut config = SolsticeConfig::load();
        config.tray_style = style.as_str().to_string();
        config.save()?;
        crate::tray::refresh();
        Ok(())
    }

    async fn tray_preview(self, style: TrayIconStyle, dark_panel: bool) -> TauResult<String> {
        Ok(crate::tray::preview_data_url(
            crate::tray::TrayStyle::parse(style.as_str()),
            false,
            dark_panel,
        ))
    }

    async fn get_time_format(self) -> TauResult<TimeFormat> {
        Ok(match SolsticeConfig::load().time_format.as_str() {
            "12h" => TimeFormat::H12,
            _ => TimeFormat::H24,
        })
    }

    async fn set_time_format(self, format: TimeFormat) -> TauResult<()> {
        let mut config = SolsticeConfig::load();
        config.time_format = match format {
            TimeFormat::H12 => "12h",
            TimeFormat::H24 => "24h",
        }
        .to_string();
        config.save()
    }

    async fn get_default_reminders(self) -> TauResult<Vec<i32>> {
        Ok(SolsticeConfig::load().default_reminders)
    }

    async fn set_default_reminders(self, minutes: Vec<i32>) -> TauResult<()> {
        let mut config = SolsticeConfig::load();
        config.default_reminders = minutes;
        config.save()
    }

    async fn get_default_calendar(self) -> TauResult<Option<String>> {
        Ok(SolsticeConfig::load().default_calendar_slug)
    }

    async fn set_default_calendar(self, calendar_slug: Option<String>) -> TauResult<()> {
        let mut config = SolsticeConfig::load();
        config.default_calendar_slug = calendar_slug.filter(|s| !s.trim().is_empty());
        config.save()
    }

    async fn get_notifications_enabled(self) -> TauResult<bool> {
        Ok(SolsticeConfig::load().notifications_enabled)
    }

    async fn set_notifications_enabled(self, enabled: bool) -> TauResult<()> {
        let mut config = SolsticeConfig::load();
        config.notifications_enabled = enabled;
        config.save()
    }

    async fn get_auto_sync_enabled(self) -> TauResult<bool> {
        Ok(SolsticeConfig::load().auto_sync_enabled)
    }

    async fn set_auto_sync_enabled(self, enabled: bool) -> TauResult<()> {
        let mut config = SolsticeConfig::load();
        config.auto_sync_enabled = enabled;
        config.save()
    }

    // Start-at-login is backed by the OS autostart entry itself (on Linux, an
    // XDG `~/.config/autostart/*.desktop` file), so its presence is the source
    // of truth — no separate value is stored in the TOML config.
    async fn get_start_at_login<R: Runtime>(self, app_handle: AppHandle<R>) -> TauResult<bool> {
        app_handle
            .autolaunch()
            .is_enabled()
            .map_err(|e| e.to_string())
    }

    async fn set_start_at_login<R: Runtime>(
        self,
        app_handle: AppHandle<R>,
        enabled: bool,
    ) -> TauResult<()> {
        let manager = app_handle.autolaunch();
        if enabled {
            manager.enable().map_err(|e| e.to_string())
        } else {
            manager.disable().map_err(|e| e.to_string())
        }
    }

    async fn get_start_minimized(self) -> TauResult<bool> {
        Ok(SolsticeConfig::load().start_minimized)
    }

    async fn set_start_minimized(self, enabled: bool) -> TauResult<()> {
        let mut config = SolsticeConfig::load();
        config.start_minimized = enabled;
        config.save()
    }

    async fn get_usage_stats(self) -> TauResult<bool> {
        Ok(SolsticeConfig::load().usage_stats)
    }

    async fn set_usage_stats(self, enabled: bool) -> TauResult<()> {
        crate::telemetry::set_enabled(enabled)
    }

    async fn usage_stats_available(self) -> TauResult<bool> {
        Ok(crate::telemetry::configured() && !crate::telemetry::env_opt_out())
    }

    async fn usage_stats_preview(self) -> TauResult<String> {
        Ok(crate::telemetry::preview())
    }
}
