//! Anonymous usage stats, sent to Google Analytics 4 (Measurement Protocol).
//!
//! Same approach as Clippy's `telemetry.py`. On by default; Settings → About →
//! Privacy has the switch (`usage_stats` in config.toml), and
//! `SOLSTICE_NO_TELEMETRY=1` or `DO_NOT_TRACK=1` in the environment turns it
//! off without touching the config.
//!
//! What is sent, at most once a day (Settings shows the exact payload):
//!
//! * a random install id, made here and used for nothing else;
//! * app version, Linux distribution, desktop and how Solstice was installed;
//! * the appearance, palette and time format, and which integrations are on
//!   (Meet, Teams, contacts, reminders, auto-sync);
//! * how many accounts of each kind and how many calendars there are;
//! * how many times the app was started and an event created since the last
//!   report.
//!
//! Never sent: events, calendar or account names, email addresses, contacts,
//! locations, or anything typed into the app.
//!
//! The GA4 property is set by `MEASUREMENT_ID` and `API_SECRET` (overridable
//! at build time with `SOLSTICE_GA_MEASUREMENT_ID` / `SOLSTICE_GA_API_SECRET`).
//! While either is empty, nothing is collected or sent.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use solstice_config::SolsticeConfig;

use crate::engine::model::Provider;

/// GA4 property "Solstice Calendar", web stream "Solstice app".
const MEASUREMENT_ID: &str = match option_env!("SOLSTICE_GA_MEASUREMENT_ID") {
    Some(v) => v,
    None => "G-SR7ECVQB99",
};
/// Measurement Protocol API secret of that stream. Empty = disabled.
const API_SECRET: &str = match option_env!("SOLSTICE_GA_API_SECRET") {
    Some(v) => v,
    None => "WFHFft99SICUCGk5sdk7tg",
};

const ENDPOINT: &str = "https://www.google-analytics.com/mp/collect";
const INTERVAL_SECS: u64 = 24 * 3600;
/// First check this long after launch, so a report never competes with the
/// startup sync; then hourly, sending only when a day has passed.
const FIRST_CHECK: Duration = Duration::from_secs(90);
const CHECK_EVERY: Duration = Duration::from_secs(3600);

/// The counters kept between reports.
#[derive(Clone, Copy)]
pub enum Counter {
    AppLaunches,
    EventsCreated,
}

/// Report bookkeeping, kept apart from config.toml: `<data>/Solstice/usage.json`.
#[derive(Serialize, Deserialize, Default, Clone)]
struct UsageState {
    #[serde(default)]
    install_id: String,
    #[serde(default)]
    last_report: u64,
    #[serde(default)]
    last_reported_version: String,
    #[serde(default)]
    app_launches: u32,
    #[serde(default)]
    events_created: u32,
}

static LOCK: Mutex<()> = Mutex::new(());

fn state_path() -> Option<PathBuf> {
    Some(dirs::data_dir()?.join("Solstice").join("usage.json"))
}

fn load_state() -> UsageState {
    state_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_state(state: &UsageState) {
    let Some(path) = state_path() else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tmp = path.with_extension("json.tmp");
    if let Ok(s) = serde_json::to_string(state)
        && std::fs::write(&tmp, s).is_ok()
    {
        let _ = std::fs::rename(&tmp, &path);
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

// ---- on / off ---------------------------------------------------------------

/// True when the environment says not to collect anything.
pub fn env_opt_out() -> bool {
    ["SOLSTICE_NO_TELEMETRY", "DO_NOT_TRACK"].iter().any(|var| {
        std::env::var(var)
            .map(|v| matches!(v.trim().to_lowercase().as_str(), "1" | "true" | "yes"))
            .unwrap_or(false)
    })
}

/// This build has a GA4 property to report to.
pub fn configured() -> bool {
    !MEASUREMENT_ID.is_empty() && !API_SECRET.is_empty()
}

/// Debug builds never report: a dev session isn't a user.
fn enabled() -> bool {
    !cfg!(debug_assertions) && configured() && !env_opt_out() && SolsticeConfig::load().usage_stats
}

/// The Settings switch. Turning it off forgets the install id and the pending
/// counters, so turning it back on later starts as a new, unlinked install.
pub fn set_enabled(on: bool) -> Result<(), String> {
    let mut config = SolsticeConfig::load();
    config.usage_stats = on;
    config.save()?;
    if !on {
        let _guard = LOCK.lock();
        if let Some(path) = state_path() {
            let _ = std::fs::remove_file(path);
        }
    }
    Ok(())
}

// ---- counters ---------------------------------------------------------------

/// Add one to a counter. Cheap, never fails, a no-op when stats are off.
pub fn count(counter: Counter) {
    if !enabled() {
        return;
    }
    let Ok(_guard) = LOCK.lock() else { return };
    let mut state = load_state();
    match counter {
        Counter::AppLaunches => state.app_launches = state.app_launches.saturating_add(1),
        Counter::EventsCreated => state.events_created = state.events_created.saturating_add(1),
    }
    save_state(&state);
}

// ---- the report -------------------------------------------------------------

fn os_version() -> String {
    let Ok(text) = std::fs::read_to_string("/etc/os-release") else {
        return "linux".into();
    };
    let field = |key: &str| {
        text.lines()
            .find_map(|l| l.strip_prefix(&format!("{key}=")))
            .map(|v| v.trim_matches('"').to_string())
            .unwrap_or_default()
    };
    let id = field("ID");
    let version = field("VERSION_ID");
    let out = format!("{} {}", if id.is_empty() { "linux" } else { &id }, version);
    out.trim().chars().take(36).collect()
}

/// The desktop's name, from a fixed list so nothing unexpected is sent.
fn desktop() -> &'static str {
    let raw = std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .to_lowercase();
    const KNOWN: [&str; 10] = [
        "cosmic", "gnome", "kde", "hyprland", "xfce", "cinnamon", "mate", "sway", "niri", "budgie",
    ];
    KNOWN
        .iter()
        .find(|d| raw.split(':').any(|part| part.contains(*d)))
        .copied()
        .unwrap_or(if raw.is_empty() { "unknown" } else { "other" })
}

fn install_kind() -> &'static str {
    use crate::updater::InstallKind;
    match crate::updater::detect_install_kind() {
        InstallKind::Deb => "deb",
        InstallKind::PacmanBin => "arch-bin",
        InstallKind::Pacman => "arch-source",
        InstallKind::AppImage => "appimage",
        InstallKind::Unknown => "unknown",
    }
}

/// Account and calendar counts from the engine store; zeros if it isn't open.
fn library_counts() -> Value {
    let (mut google, mut outlook, mut icloud, mut local, mut calendars) = (0, 0, 0, 0, 0);
    if let Ok(eng) = crate::engine::engine() {
        if let Ok(accounts) = eng.store().accounts() {
            for a in accounts {
                match a.provider {
                    Provider::Google => google += 1,
                    Provider::Outlook => outlook += 1,
                    Provider::ICloud => icloud += 1,
                    Provider::Local => local += 1,
                }
            }
        }
        calendars = eng.store().calendars().map(|c| c.len()).unwrap_or(0);
    }
    json!({
        "accounts_google": google,
        "accounts_microsoft": outlook,
        "accounts_icloud": icloud,
        "accounts_local": local,
        "calendars": calendars,
    })
}

/// The exact request body a report sends.
fn build_payload(event: &str, state: &UsageState, install_id: &str) -> Value {
    let config = SolsticeConfig::load();
    let flag = |on: bool| if on { 1 } else { 0 };
    let user_properties = json!({
        "app_version": { "value": env!("CARGO_PKG_VERSION") },
        "platform": { "value": "linux" },
        "os_version": { "value": os_version() },
        "desktop": { "value": desktop() },
        "install_source": { "value": install_kind() },
        "appearance": { "value": config.appearance },
        "palette": { "value": config.palette },
        "time_format": { "value": config.time_format },
    });
    let mut params = json!({
        // GA4 counts a user as active only with engagement time and a session.
        "engagement_time_msec": 1,
        "session_id": now_secs().to_string(),
        "meet_enabled": flag(config.google_meet_enabled),
        "teams_enabled": flag(config.outlook_teams_enabled),
        "contacts_enabled": flag(config.google_contacts_enabled || config.outlook_contacts_enabled),
        "reminders_enabled": flag(config.notifications_enabled),
        "auto_sync": flag(config.auto_sync_enabled),
        "app_launches": state.app_launches,
        "events_created": state.events_created,
    });
    if let (Some(p), Value::Object(counts)) = (params.as_object_mut(), library_counts()) {
        p.extend(counts);
    }
    json!({
        "client_id": install_id,
        "user_properties": user_properties,
        "events": [{ "name": event, "params": params }],
    })
}

/// What the next report would send, for Settings → About. Creates nothing.
pub fn preview() -> String {
    let state = load_state();
    let id = if state.install_id.is_empty() {
        "(made on the first report)".to_string()
    } else {
        state.install_id.clone()
    };
    serde_json::to_string_pretty(&build_payload("solstice_active", &state, &id)).unwrap_or_default()
}

fn new_install_id() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Send the daily report if stats are on and one is due. The first report of
/// an install is `solstice_install`, the first after a version change
/// `solstice_update`, the rest `solstice_active`. The time is only recorded
/// after a successful send, so a failure retries on the next check; counters
/// are reduced by what was sent, so a count made meanwhile is kept.
async fn maybe_report() {
    if !enabled() {
        return;
    }
    let (payload, sent) = {
        let Ok(_guard) = LOCK.lock() else { return };
        let mut state = load_state();
        if now_secs().saturating_sub(state.last_report) < INTERVAL_SECS {
            return;
        }
        let version = env!("CARGO_PKG_VERSION");
        let event = if state.install_id.is_empty() {
            state.install_id = new_install_id();
            save_state(&state);
            "solstice_install"
        } else if !state.last_reported_version.is_empty() && state.last_reported_version != version
        {
            "solstice_update"
        } else {
            "solstice_active"
        };
        let id = state.install_id.clone();
        (build_payload(event, &state, &id), state)
    };

    let url = format!("{ENDPOINT}?measurement_id={MEASUREMENT_ID}&api_secret={API_SECRET}");
    let ok = crate::http::client()
        .post(url)
        .json(&payload)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false);
    if !ok {
        log::debug!("usage stats: report not sent, will retry");
        return;
    }

    let Ok(_guard) = LOCK.lock() else { return };
    let mut state = load_state();
    state.app_launches = state.app_launches.saturating_sub(sent.app_launches);
    state.events_created = state.events_created.saturating_sub(sent.events_created);
    state.last_report = now_secs();
    state.last_reported_version = env!("CARGO_PKG_VERSION").to_string();
    save_state(&state);
    log::info!("usage stats: daily report sent");
}

/// Count this launch and check hourly whether a report is due.
pub fn start() {
    count(Counter::AppLaunches);
    tauri::async_runtime::spawn(async {
        tokio::time::sleep(FIRST_CHECK).await;
        loop {
            maybe_report().await;
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payload_has_no_identity_fields() {
        let state = UsageState {
            app_launches: 3,
            events_created: 2,
            ..Default::default()
        };
        let body = build_payload("solstice_active", &state, "abc");
        let text = body.to_string();
        assert_eq!(body["client_id"], "abc");
        assert_eq!(body["events"][0]["params"]["events_created"], 2);
        assert!(!text.contains('@'), "no email address may be sent: {text}");
    }

    #[test]
    fn install_id_is_random_hex() {
        let a = new_install_id();
        assert_eq!(a.len(), 32);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, new_install_id());
    }
}
