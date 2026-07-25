//! Recurrence expansion for CalDAV events.
//!
//! Google expands recurrences server-side (`singleEvents=true`); iCloud does
//! not — it returns a recurring VEVENT with an `RRULE`. To populate the same
//! date-windowed store the UI reads from, we expand masters into per-occurrence
//! `EventRecord`s here, using the `rrule` crate. Occurrences are computed in UTC
//! from the master's start; `EXDATE`s are honored. Overriding VEVENTs
//! (`RECURRENCE-ID`) are reconciled on top by the sync layer, not here.

use chrono::{DateTime, TimeZone, Utc};

use super::ical::VEvent;
use crate::engine::model::{CalendarId, EventRecord};

/// Cap on generated occurrences per master, so a runaway/unbounded RRULE can't
/// balloon the store. Well above any realistic count in a ±1y window.
const MAX_OCCURRENCES: u16 = 2000;

/// Expand a recurring master into occurrence records overlapping [from_ms,
/// to_ms). Returns an empty vec if the event has no RRULE or can't be parsed
/// (the caller then stores the single event as-is).
pub fn expand(ev: &VEvent, cal: &CalendarId, from_ms: i64, to_ms: i64) -> Vec<EventRecord> {
    let (Some(rrule), Some(start)) = (ev.rrule.as_deref(), ev.start.as_ref()) else {
        return Vec::new();
    };
    let base = match super::ical::to_record(ev, cal) {
        Some(r) => r,
        None => return Vec::new(),
    };
    let duration_ms = ev
        .end
        .as_ref()
        .map(|e| (e.ms - start.ms).max(0))
        .unwrap_or(0);

    let Some(set) = build_ruleset(start.ms, rrule, &ev.exdates) else {
        return Vec::new();
    };
    let from = Utc.timestamp_millis_opt(from_ms).single();
    let to = Utc.timestamp_millis_opt(to_ms).single();
    let (Some(from), Some(to)) = (from, to) else {
        return Vec::new();
    };

    let result = set
        .after(from.with_timezone(&rrule::Tz::UTC))
        .before(to.with_timezone(&rrule::Tz::UTC))
        .all(MAX_OCCURRENCES);

    result
        .dates
        .into_iter()
        .map(|dt| {
            let s = dt.timestamp_millis();
            let raw = utc_ical_stamp(dt.with_timezone(&Utc));
            // Every occurrence the UI sees must be individually addressable:
            // composite "<uid>#<rid>" id + the series uid as recurring_event_id
            // (mirrors Google's per-instance event ids).
            let mut payload = base.payload.clone();
            payload["id"] = serde_json::json!(format!("{}#{raw}", base.uid));
            payload["recurring_event_id"] = serde_json::json!(base.uid);
            EventRecord {
                recurrence_id: Some(raw),
                start_ms: Some(s),
                end_ms: Some(s + duration_ms),
                payload,
                ..base.clone()
            }
        })
        .collect()
}

/// Build an `RRuleSet` from a UTC start plus the RRULE/EXDATE strings, by
/// assembling the RFC 5545 text the crate parses.
fn build_ruleset(start_ms: i64, rrule: &str, exdates: &[String]) -> Option<rrule::RRuleSet> {
    let start = Utc.timestamp_millis_opt(start_ms).single()?;
    let dtstart = format!("DTSTART:{}", utc_ical_stamp(start));
    let mut text = format!("{dtstart}\nRRULE:{rrule}");
    if !exdates.is_empty() {
        // Normalize each EXDATE to a UTC stamp the crate accepts.
        let joined = exdates
            .iter()
            .filter_map(|e| normalize_exdate(e))
            .collect::<Vec<_>>()
            .join(",");
        if !joined.is_empty() {
            text.push_str(&format!("\nEXDATE:{joined}"));
        }
    }
    text.parse().ok()
}

fn utc_ical_stamp(dt: DateTime<Utc>) -> String {
    dt.format("%Y%m%dT%H%M%SZ").to_string()
}

/// Coerce an EXDATE value (which may be a DATE, a floating time, or already a
/// UTC stamp) into a UTC stamp; drop ones we can't parse.
fn normalize_exdate(raw: &str) -> Option<String> {
    let raw = raw.trim();
    if raw.ends_with('Z') {
        return Some(raw.to_string());
    }
    if raw.len() == 8 {
        let d = chrono::NaiveDate::parse_from_str(raw, "%Y%m%d").ok()?;
        return Some(format!("{}T000000Z", d.format("%Y%m%d")));
    }
    let naive = chrono::NaiveDateTime::parse_from_str(raw, "%Y%m%dT%H%M%S").ok()?;
    Some(utc_ical_stamp(Utc.from_utc_datetime(&naive)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::caldav::ical::parse_vevents;

    fn cal() -> CalendarId {
        CalendarId("icloud:me::home".into())
    }

    #[test]
    fn expands_weekly_within_window() {
        // Mondays 09:00Z from 2026-06-01, one instance excluded via EXDATE.
        let ics = "BEGIN:VEVENT\nUID:s\nSUMMARY:Standup\nDTSTART:20260601T090000Z\nDTEND:20260601T093000Z\nRRULE:FREQ=WEEKLY;BYDAY=MO\nEXDATE:20260615T090000Z\nEND:VEVENT\n";
        let ev = &parse_vevents(ics)[0];
        let from = Utc.with_ymd_and_hms(2026, 6, 1, 0, 0, 0).unwrap().timestamp_millis();
        let to = Utc.with_ymd_and_hms(2026, 6, 30, 0, 0, 0).unwrap().timestamp_millis();
        let occ = expand(ev, &cal(), from, to);
        // Mondays in June 2026: 1, 8, 15, 22, 29 → minus the excluded 15 → 4.
        assert_eq!(occ.len(), 4);
        // Each carries its own recurrence id and a 30-min duration.
        assert!(occ.iter().all(|o| o.recurrence_id.is_some()));
        let first = &occ[0];
        assert_eq!(first.end_ms.unwrap() - first.start_ms.unwrap(), 30 * 60 * 1000);
        assert!(!occ.iter().any(|o| o.recurrence_id.as_deref() == Some("20260615T090000Z")));
    }

    #[test]
    fn non_recurring_returns_empty() {
        let ics = "BEGIN:VEVENT\nUID:one\nDTSTART:20260610T090000Z\nEND:VEVENT\n";
        let ev = &parse_vevents(ics)[0];
        assert!(expand(ev, &cal(), 0, i64::MAX / 2).is_empty());
    }
}
