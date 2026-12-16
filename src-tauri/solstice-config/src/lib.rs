//! App-specific user preferences at ~/.config/solstice/config.toml.
//!
//! Lives in its own workspace crate so both the Tauri app and the standalone
//! notifier daemon (via `reminder-core`) can read/write the same file without
//! dragging Tauri/taurpc into a long-lived systemd service.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// Solstice Day: the app opens bright until the user picks Night or System.
fn default_appearance() -> String {
    "light".to_string()
}

/// The warm Solstice palette; "slate" and "pine" are the alternatives.
fn default_palette() -> String {
    "solstice".to_string()
}

/// The tray icon: today's date on an accent tile.
fn default_tray_style() -> String {
    "date".to_string()
}

fn default_time_format() -> String {
    "24h".to_string()
}

fn default_notifications_enabled() -> bool {
    true
}

fn default_reminders_default() -> Vec<i32> {
    vec![10]
}

fn default_auto_sync_enabled() -> bool {
    true
}

fn default_true() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone)]
pub struct SolsticeConfig {
    /// "light" | "dark" | "system" — which Solstice appearance the UI uses.
    /// "system" follows the OS dark-mode setting live.
    #[serde(default = "default_appearance")]
    pub appearance: String,
    /// "solstice" | "slate" | "pine" — the color palette, in both Day and Night.
    #[serde(default = "default_palette")]
    pub palette: String,
    /// "date" | "calendar" | "logo" | "mono" — the system-tray icon style.
    #[serde(default = "default_tray_style")]
    pub tray_style: String,
    /// "24h" | "12h" — how times render throughout the app and notifications.
    #[serde(default = "default_time_format")]
    pub time_format: String,
    /// Minutes-before-start applied to newly created events when the user
    /// hasn't picked reminders explicitly. Ships as "10 minutes before";
    /// deleting it in Settings persists an explicit empty list.
    #[serde(default = "default_reminders_default")]
    pub default_reminders: Vec<i32>,
    /// Calendar slug newly created events default to.
    #[serde(default)]
    pub default_calendar_slug: Option<String>,
    #[serde(default = "default_notifications_enabled")]
    pub notifications_enabled: bool,
    #[serde(default = "default_auto_sync_enabled")]
    pub auto_sync_enabled: bool,
    /// When started at login (launched with `--minimized`), start hidden to the
    /// tray instead of opening the window. Only affects autostart launches.
    #[serde(default = "default_true")]
    pub start_minimized: bool,
    /// Refresh token for the app-level Google connection (Meet links + contact
    /// autocomplete). Engine accounts hold their own tokens; this one remains as
    /// a fallback for contacts when no engine Google account exists.
    #[serde(default)]
    pub google_meet_refresh_token: Option<String>,
    /// Per-feature toggles for Google integrations (both on by default).
    #[serde(default = "default_true")]
    pub google_meet_enabled: bool,
    #[serde(default = "default_true")]
    pub google_contacts_enabled: bool,
    /// Per-feature toggles for Microsoft (Outlook) integrations.
    #[serde(default = "default_true")]
    pub outlook_teams_enabled: bool,
    #[serde(default = "default_true")]
    pub outlook_contacts_enabled: bool,
    /// Custom accent color (`#rrggbb`) replacing the palette's own; None keeps
    /// the palette's.
    #[serde(default)]
    pub accent: Option<String>,
    /// Send the anonymous daily usage report (see src-tauri/src/telemetry.rs).
    #[serde(default = "default_true")]
    pub usage_stats: bool,
}

impl Default for SolsticeConfig {
    fn default() -> Self {
        Self {
            appearance: default_appearance(),
            palette: default_palette(),
            tray_style: default_tray_style(),
            time_format: default_time_format(),
            default_reminders: default_reminders_default(),
            default_calendar_slug: None,
            notifications_enabled: default_notifications_enabled(),
            auto_sync_enabled: default_auto_sync_enabled(),
            start_minimized: true,
            google_meet_refresh_token: None,
            google_meet_enabled: true,
            google_contacts_enabled: true,
            outlook_teams_enabled: true,
            outlook_contacts_enabled: true,
            accent: None,
            usage_stats: true,
        }
    }
}

impl SolsticeConfig {
    pub fn config_path() -> Result<PathBuf, String> {
        let dir = dirs::config_dir()
            .ok_or_else(|| "Could not resolve user config directory".to_string())?
            .join("solstice");
        Ok(dir.join("config.toml"))
    }

    pub fn exists() -> bool {
        Self::config_path().map(|p| p.exists()).unwrap_or(false)
    }

    /// Pre-rename location (~/.config/rencal/config.toml), read as a fallback
    /// until the first save lands on the new path.
    fn legacy_config_path() -> Option<PathBuf> {
        Some(dirs::config_dir()?.join("rencal").join("config.toml"))
    }

    /// Infallible by design: missing or malformed file falls back to defaults
    /// so callers don't need an error path on every read. Unknown keys from
    /// older versions (theme, use_engine, …) are ignored.
    pub fn load() -> Self {
        let Ok(path) = Self::config_path() else {
            return Self::default();
        };
        let contents = std::fs::read_to_string(&path)
            .ok()
            .or_else(|| std::fs::read_to_string(Self::legacy_config_path()?).ok());
        let Some(contents) = contents else {
            return Self::default();
        };
        toml::from_str(&contents).unwrap_or_default()
    }

    pub fn save(&self) -> Result<(), String> {
        let path = Self::config_path()?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Could not create config directory: {e}"))?;
        }
        let contents =
            toml::to_string_pretty(self).map_err(|e| format!("Could not serialize config: {e}"))?;
        std::fs::write(&path, contents).map_err(|e| format!("Could not write config file: {e}"))
    }
}
