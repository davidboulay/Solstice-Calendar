//! Platform-agnostic reminder loop shared by the solstice GUI (macOS/Windows) and
//! the `solstice-notifierd` daemon (Linux). The loop scans the **engine** SQLite
//! store for events with reminders, computes trigger times, dedupes per event,
//! and hands off notifications to a `Notifier` impl supplied by the host.

mod delivered_cache;
mod engine_source;

use std::path::{Path, PathBuf};
use std::time::Duration as StdDuration;

use chrono::{DateTime, Duration, Local, NaiveDate, TimeZone, Utc};
use solstice_config::SolsticeConfig;

use delivered_cache::{DeliveredCache, DeliveryKey};
use engine_source::EngineEvent;

/// Bounded so a long-stale machine doesn't fire dozens of reminders at once
/// for events the user has already moved past.
const CATCHUP_CAP_HOURS: i64 = 4;

/// Largest "before-start" reminder offset we honor (4 weeks, matching Google
/// Calendar's UI cap). Drives both how far ahead we scan and how reminders with
/// absurdly large offsets are filtered out.
const MAX_REMINDER_BEFORE_MINUTES: i64 = 28 * 24 * 60;

/// Largest "after-start" reminder offset we honor (24h).
const MAX_REMINDER_AFTER_MINUTES: i64 = 24 * 60;

/// Notification time format. Settings still live outside this crate during the
/// migration, so the daemon defaults to 24h; the exact clock format in a
/// notification body is cosmetic.
#[derive(Clone, Copy)]
enum TimeFormat {
    H12,
    H24,
}

/// Host-provided notification sink. Implementations should not block —
/// spawn off the tick thread if the underlying call is slow.
pub trait Notifier: Send + Sync + 'static {
    fn notify(&self, title: &str, body: &str, icon: Option<&Path>);

    /// Like [`notify`], but `open` carries a deep-link token the host can use to
    /// open the relevant event when the notification is clicked.
    fn notify_event(&self, title: &str, body: &str, icon: Option<&Path>, _open: Option<&str>) {
        self.notify(title, body, icon)
    }
}

/// A short, modern chime played alongside the desktop notification so a
/// reminder is noticed even when the screen isn't being watched.
#[cfg(target_os = "linux")]
static REMINDER_SOUND: &[u8] = include_bytes!("../assets/notify.wav");

/// Materialize the embedded chime into the cache dir once, returning its path.
#[cfg(target_os = "linux")]
fn reminder_sound_path() -> Option<PathBuf> {
    let dir = dirs::cache_dir()?.join("solstice");
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("notify.wav");
    if !path.exists() && std::fs::write(&path, REMINDER_SOUND).is_err() {
        return None;
    }
    Some(path)
}

/// Play the reminder chime via whichever audio player is present. Spawned on its
/// own thread; a missing player just means no sound (never blocks the tick).
#[cfg(target_os = "linux")]
fn play_reminder_sound() {
    let Some(path) = reminder_sound_path() else {
        return;
    };
    let file = path.to_string_lossy().into_owned();
    std::thread::spawn(move || {
        let players: &[(&str, &[&str])] = &[
            ("pw-play", &[]),
            ("paplay", &[]),
            ("canberra-gtk-play", &["-f"]),
            ("aplay", &["-q"]),
            ("ffplay", &["-nodisp", "-autoexit", "-loglevel", "quiet"]),
        ];
        for (bin, args) in players {
            let mut cmd = std::process::Command::new(bin);
            cmd.args(*args)
                .arg(&file)
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            if let Ok(mut child) = cmd.spawn() {
                let _ = child.wait();
                return;
            }
        }
        log::debug!("no audio player found to play reminder sound");
    });
}

/// Linux notify-send fallback. Used by both the daemon and (when the daemon
/// isn't active) the GUI.
#[cfg(target_os = "linux")]
pub struct NotifySendNotifier;

#[cfg(target_os = "linux")]
impl NotifySendNotifier {
    /// `open`: when set, register a default click action and, on click, launch
    /// the app with `--open-event=<token>` so it jumps to the event.
    fn run(title: &str, body: &str, icon: Option<String>, open: Option<String>) {
        play_reminder_sound();
        let title = title.to_string();
        let body = body.to_string();
        std::thread::spawn(move || {
            let mut cmd = std::process::Command::new("notify-send");
            cmd.arg("--app-name=Solstice");
            cmd.arg("--expire-time=0");
            if let Some(icon) = &icon {
                cmd.arg(format!("--icon={icon}"));
            }
            if open.is_some() {
                cmd.arg("--wait").arg("--action=default=Open");
            }
            cmd.arg(&title).arg(&body);

            match open {
                Some(token) => match cmd.output() {
                    Ok(out) => {
                        if String::from_utf8_lossy(&out.stdout).trim() == "default" {
                            let bin =
                                std::env::var("SOLSTICE_BIN").unwrap_or_else(|_| "solstice".into());
                            if let Err(e) = std::process::Command::new(bin)
                                .arg(format!("--open-event={token}"))
                                .spawn()
                            {
                                log::warn!("failed to launch app on notification click: {e}");
                            }
                        }
                    }
                    Err(e) => log::warn!("notify-send err: {e}"),
                },
                None => match cmd.status() {
                    Ok(s) if !s.success() => log::warn!("notify-send {s}"),
                    Err(e) => log::warn!("notify-send err: {e}"),
                    _ => {}
                },
            }
        });
    }
}

#[cfg(target_os = "linux")]
impl Notifier for NotifySendNotifier {
    fn notify(&self, title: &str, body: &str, icon: Option<&Path>) {
        Self::run(title, body, icon.map(|p| p.to_string_lossy().into_owned()), None)
    }

    fn notify_event(&self, title: &str, body: &str, icon: Option<&Path>, open: Option<&str>) {
        Self::run(
            title,
            body,
            icon.map(|p| p.to_string_lossy().into_owned()),
            open.map(str::to_string),
        )
    }
}

/// Runs the reminder check loop aligned to minute boundaries. Fires once
/// immediately on entry so a freshly-launched host fires catch-up reminders
/// right away instead of waiting up to ~60s.
pub async fn run_reminder_loop<N: Notifier>(notifier: N, icon: Option<PathBuf>) {
    if let Err(e) = check_and_notify(&notifier, icon.as_deref()) {
        log::error!("Reminder check error: {e}");
    }

    loop {
        let now = Utc::now();
        let secs_remaining = 60 - now.timestamp() % 60;
        tokio::time::sleep(StdDuration::from_secs(secs_remaining as u64)).await;

        if let Err(e) = check_and_notify(&notifier, icon.as_deref()) {
            log::error!("Reminder check error: {e}");
        }
    }
}

/// Scan the engine store for reminders due in the catch-up window and fire
/// notifications for any not yet delivered. Window is `(now - CATCHUP_CAP_HOURS,
/// now]`; the per-reminder [`DeliveredCache`] prevents re-firing.
pub fn check_and_notify(
    notifier: &dyn Notifier,
    icon: Option<&Path>,
) -> Result<(), Box<dyn std::error::Error>> {
    let now = Utc::now();
    let config = SolsticeConfig::load();
    let notifications_enabled = config.notifications_enabled;
    let time_format = match config.time_format.as_str() {
        "12h" => TimeFormat::H12,
        _ => TimeFormat::H24,
    };

    let cache_path = delivered_cache_path();
    let mut cache = cache_path
        .as_deref()
        .map(DeliveredCache::load)
        .unwrap_or_default();

    let cutoff = now - Duration::hours(CATCHUP_CAP_HOURS);
    cache.evict_older_than(cutoff);

    // Widen the start-time scan by the supported before/after offsets so every
    // trigger that could land in (cutoff, now] is covered.
    let range_start = cutoff - Duration::minutes(MAX_REMINDER_AFTER_MINUTES);
    let range_end = now + Duration::minutes(MAX_REMINDER_BEFORE_MINUTES);

    let events = engine_source::events_in_range(
        range_start.timestamp_millis(),
        range_end.timestamp_millis(),
    )
    .unwrap_or_else(|e| {
        log::warn!("engine events_in_range err: {e}");
        Vec::new()
    });
    log::debug!("tick now={now} cutoff={cutoff} events={}", events.len());

    let fired = process_reminders(
        now,
        cutoff,
        &events,
        &mut cache,
        notifier,
        notifications_enabled,
        icon,
        time_format,
    );

    log::debug!("fired={fired}");
    if let Some(path) = cache_path {
        cache.save(&path);
    }
    Ok(())
}

/// Pure decision logic — no I/O, no `Utc::now()`. Walks `events`, picks the
/// latest trigger in `(cutoff, now]` per event, fires it through `notifier` if
/// not already in `cache`, and records the fire in `cache`.
#[allow(clippy::too_many_arguments)]
fn process_reminders(
    now: DateTime<Utc>,
    cutoff: DateTime<Utc>,
    events: &[EngineEvent],
    cache: &mut DeliveredCache,
    notifier: &dyn Notifier,
    notifications_enabled: bool,
    icon: Option<&Path>,
    time_format: TimeFormat,
) -> usize {
    let mut fired = 0;

    for event in events {
        if event.declined {
            continue;
        }
        let triggers = event.reminders.iter().filter_map(|&minutes| {
            if !is_supported_offset(minutes) {
                return None;
            }
            Some((minutes, trigger_time(event.start_ms, minutes)))
        });

        let Some((minutes, trigger)) = select_best_trigger(triggers, cutoff, now) else {
            continue;
        };

        let key = DeliveryKey {
            event_id: event.key.clone(),
            trigger,
        };
        if !cache.insert(key) {
            continue; // already delivered
        }

        if !notifications_enabled {
            log::debug!(
                "notifications disabled — recorded \"{}\" {minutes}min trigger without firing",
                event.summary
            );
            continue;
        }

        log::info!("FIRE \"{}\" {minutes}min before (trigger={trigger})", event.summary);
        let body = format_body(event, time_format, Local::now());
        // Deep-link token: event start (epoch ms) + the event key.
        let open = format!("{}::{}", event.start_ms, event.key);
        notifier.notify_event(&event.summary, &body, icon, Some(&open));
        fired += 1;
    }

    fired
}

/// Pick the latest reminder trigger in `(window_start, now]` for one event.
/// Exclusive on the left, inclusive on the right; collapses stacked reminders to
/// the most recent so the user sees one notification per event.
fn select_best_trigger(
    triggers: impl IntoIterator<Item = (i32, DateTime<Utc>)>,
    window_start: DateTime<Utc>,
    now: DateTime<Utc>,
) -> Option<(i32, DateTime<Utc>)> {
    triggers
        .into_iter()
        .filter(|(_, t)| *t > window_start && *t <= now)
        .max_by_key(|(_, t)| *t)
}

fn trigger_time(start_ms: i64, minutes_before: i32) -> DateTime<Utc> {
    let start = Utc.timestamp_millis_opt(start_ms).single().unwrap_or_else(|| Utc.timestamp_millis_opt(0).unwrap());
    start - Duration::minutes(minutes_before as i64)
}

fn delivered_cache_path() -> Option<PathBuf> {
    let cache = dirs::cache_dir()?;
    let dir = cache.join("solstice");
    // Rename migration from the pre-1.0 cache dir, so already-delivered
    // reminders aren't re-fired after the app rename.
    let old = cache.join("rencal");
    if old.exists() && !dir.exists() {
        let _ = std::fs::rename(&old, &dir);
    }
    Some(dir.join("delivered-reminders.json"))
}

/// Whether a reminder's `minutes` offset (positive = before start, negative =
/// after start) is within the range the loop scans for.
fn is_supported_offset(minutes: i32) -> bool {
    let m = minutes as i64;
    (-MAX_REMINDER_AFTER_MINUTES..=MAX_REMINDER_BEFORE_MINUTES).contains(&m)
}

/// Build the notification body: the event's absolute start time (local zone)
/// plus its location when present.
fn format_body(event: &EngineEvent, time_format: TimeFormat, now: DateTime<Local>) -> String {
    let time_str = format_event_time(event, time_format, now);
    match &event.location {
        Some(loc) if !loc.is_empty() => format!("{time_str}\n{loc}"),
        _ => time_str,
    }
}

fn format_event_time(event: &EngineEvent, time_format: TimeFormat, now: DateTime<Local>) -> String {
    let today = now.date_naive();
    let local = Utc
        .timestamp_millis_opt(event.start_ms)
        .single()
        .unwrap_or_else(|| Utc.timestamp_millis_opt(0).unwrap())
        .with_timezone(&Local);

    if event.all_day {
        return format_relative_date(local.date_naive(), today);
    }

    let time_part = match time_format {
        TimeFormat::H24 => local.format("%H:%M").to_string(),
        TimeFormat::H12 => local.format("%-I:%M %p").to_string(),
    };

    let event_day = local.date_naive();
    if event_day == today {
        time_part
    } else if Some(event_day) == today.succ_opt() {
        format!("Tomorrow at {time_part}")
    } else if Some(event_day) == today.pred_opt() {
        format!("Yesterday at {time_part}")
    } else {
        format!("{} at {time_part}", local.format("%a, %b %-d"))
    }
}

fn format_relative_date(date: NaiveDate, today: NaiveDate) -> String {
    if date == today {
        "Today".to_string()
    } else if Some(date) == today.succ_opt() {
        "Tomorrow".to_string()
    } else if Some(date) == today.pred_opt() {
        "Yesterday".to_string()
    } else {
        date.format("%a, %b %-d").to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn t(year: i32, month: u32, day: u32, hour: u32, min: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(year, month, day, hour, min, 0).unwrap()
    }

    // ---- select_best_trigger ---------------------------------------------

    #[test]
    fn select_returns_none_when_empty() {
        let now = t(2026, 4, 29, 12, 0);
        let triggers: Vec<(i32, DateTime<Utc>)> = vec![];
        assert_eq!(select_best_trigger(triggers, now - Duration::hours(1), now), None);
    }

    #[test]
    fn select_window_start_is_exclusive() {
        let now = t(2026, 4, 29, 12, 0);
        let ws = now - Duration::minutes(60);
        assert_eq!(select_best_trigger(vec![(60, ws)], ws, now), None);
    }

    #[test]
    fn select_now_is_inclusive() {
        let now = t(2026, 4, 29, 12, 0);
        let ws = now - Duration::minutes(60);
        assert_eq!(select_best_trigger(vec![(0, now)], ws, now), Some((0, now)));
    }

    #[test]
    fn select_collapses_stacked_reminders_to_latest() {
        let now = t(2026, 4, 29, 12, 0);
        let ws = now - Duration::hours(2);
        let triggers = vec![(60, now - Duration::hours(1)), (30, now - Duration::minutes(30))];
        assert_eq!(select_best_trigger(triggers, ws, now), Some((30, now - Duration::minutes(30))));
    }

    // ---- is_supported_offset ---------------------------------------------

    #[test]
    fn supported_offset_range() {
        assert!(is_supported_offset(0));
        assert!(is_supported_offset(60));
        assert!(is_supported_offset(MAX_REMINDER_BEFORE_MINUTES as i32));
        assert!(is_supported_offset(-480)); // Google's 8h-after default
        assert!(!is_supported_offset(60 * 24 * 60)); // 60 days before
        assert!(!is_supported_offset(-48 * 60)); // 48h after
    }

    // ---- process_reminders -----------------------------------------------

    use std::sync::Mutex;

    #[derive(Default)]
    struct TestNotifier {
        calls: Mutex<Vec<(String, String)>>,
    }
    impl TestNotifier {
        fn count(&self) -> usize {
            self.calls.lock().unwrap().len()
        }
    }
    impl Notifier for TestNotifier {
        fn notify(&self, title: &str, body: &str, _icon: Option<&Path>) {
            self.calls.lock().unwrap().push((title.to_string(), body.to_string()));
        }
    }

    fn event(key: &str, start: DateTime<Utc>, reminder_minutes: i32) -> EngineEvent {
        EngineEvent {
            key: key.to_string(),
            summary: format!("Test {key}"),
            location: None,
            start_ms: start.timestamp_millis(),
            all_day: false,
            reminders: vec![reminder_minutes],
            declined: false,
            conference_url: None,
        }
    }

    fn run(
        now: DateTime<Utc>,
        events: &[EngineEvent],
        cache: &mut DeliveredCache,
        notifier: &TestNotifier,
        enabled: bool,
    ) -> usize {
        let cutoff = now - Duration::hours(CATCHUP_CAP_HOURS);
        process_reminders(now, cutoff, events, cache, notifier, enabled, None, TimeFormat::H24)
    }

    #[test]
    fn newly_synced_event_with_passed_trigger_still_fires() {
        let mut cache = DeliveredCache::new();
        let notifier = TestNotifier::default();
        run(t(2026, 4, 29, 12, 0), &[], &mut cache, &notifier, true);
        assert_eq!(notifier.count(), 0);
        let ev = event("evt-sync", t(2026, 4, 29, 12, 30), 60);
        run(t(2026, 4, 29, 12, 1), &[ev], &mut cache, &notifier, true);
        assert_eq!(notifier.count(), 1);
    }

    #[test]
    fn repeat_tick_does_not_refire() {
        let ev = event("evt-1", t(2026, 4, 29, 12, 30), 60);
        let mut cache = DeliveredCache::new();
        let notifier = TestNotifier::default();
        run(t(2026, 4, 29, 12, 1), std::slice::from_ref(&ev), &mut cache, &notifier, true);
        run(t(2026, 4, 29, 12, 2), &[ev], &mut cache, &notifier, true);
        assert_eq!(notifier.count(), 1);
    }

    #[test]
    fn moved_event_fires_again_at_new_time() {
        let mut cache = DeliveredCache::new();
        let notifier = TestNotifier::default();
        run(t(2026, 4, 29, 11, 31), &[event("evt-1", t(2026, 4, 29, 12, 30), 60)], &mut cache, &notifier, true);
        assert_eq!(notifier.count(), 1);
        run(t(2026, 4, 29, 12, 31), &[event("evt-1", t(2026, 4, 29, 13, 30), 60)], &mut cache, &notifier, true);
        assert_eq!(notifier.count(), 2);
    }

    #[test]
    fn disabled_notifications_records_without_firing() {
        let ev = event("evt-1", t(2026, 4, 29, 12, 30), 60);
        let mut cache = DeliveredCache::new();
        let notifier = TestNotifier::default();
        let fired = run(t(2026, 4, 29, 12, 1), std::slice::from_ref(&ev), &mut cache, &notifier, false);
        assert_eq!(fired, 0);
        run(t(2026, 4, 29, 12, 2), &[ev], &mut cache, &notifier, true);
        assert_eq!(notifier.count(), 0);
    }

    #[test]
    fn declined_event_is_skipped() {
        let mut ev = event("evt-1", t(2026, 4, 29, 12, 30), 60);
        ev.declined = true;
        let mut cache = DeliveredCache::new();
        let notifier = TestNotifier::default();
        let fired = run(t(2026, 4, 29, 12, 1), &[ev], &mut cache, &notifier, true);
        assert_eq!(fired, 0);
    }

    #[test]
    fn ignores_events_with_only_future_triggers() {
        let ev = event("evt-future", t(2026, 4, 29, 14, 0), 60); // trigger 13:00
        let mut cache = DeliveredCache::new();
        let notifier = TestNotifier::default();
        let fired = run(t(2026, 4, 29, 12, 0), &[ev], &mut cache, &notifier, true);
        assert_eq!(fired, 0);
    }
}
