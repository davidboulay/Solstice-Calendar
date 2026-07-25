use solstice_config::SolsticeConfig;
use tauri::{AppHandle, Runtime};
use tauri_plugin_autostart::ManagerExt;

use crate::routes::types::TimeFormat;
use crate::routes::TauResult;

#[taurpc::procedures(path = "config", export_to = "../src/rpc/bindings.ts")]
pub trait ConfigApi {
    // "light" | "dark" | "system" — the Solstice appearance.
    async fn get_appearance() -> TauResult<String>;
    async fn set_appearance(appearance: String) -> TauResult<()>;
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
}
