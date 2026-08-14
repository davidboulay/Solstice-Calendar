//! Map an engine `EventRecord` to the exact `CalendarEvent` the taurpc layer
//! already serves, so the React UI needs zero changes at cutover.
//!
//! Both providers store a *normalized payload* (see `normalized_payload`): a
//! small JSON with stable keys (id, summary, attendees, …). This reads that
//! plus the record's times/status and produces the RPC type. Timed events are
//! emitted as `DatetimeUtc` — the UI converts to the viewer's local zone for
//! display, so no authored-zone fidelity is needed on the read path.

use chrono::{TimeZone, Utc};
use serde_json::{json, Value};

use super::model::{EventRecord, EventStatus};
use crate::routes::types::{
    CalendarEvent, EventAttendee, EventVisibility, ResponseStatus, RpcEventTime,
};

/// Normalize a provider response-status token ("needsAction", "NEEDS-ACTION",
/// "ACCEPTED", …) to our canonical kebab form.
pub fn norm_response(s: &str) -> &'static str {
    match s.to_ascii_lowercase().replace(['-', '_'], "").as_str() {
        "accepted" => "accepted",
        "declined" => "declined",
        "tentative" => "tentative",
        _ => "needs-action",
    }
}

/// Build the normalized payload both providers persist. `attendees`/`organizer`
/// are `{name, email, response_status}` objects (response already normalized).
#[allow(clippy::too_many_arguments)]
pub fn normalized_payload(
    id: &str,
    recurring_event_id: Option<&str>,
    summary: Option<&str>,
    description: Option<&str>,
    location: Option<&str>,
    all_day: bool,
    conference_url: Option<&str>,
    organizer: Option<Value>,
    attendees: Vec<Value>,
    reminders: &[i32],
) -> Value {
    json!({
        "id": id,
        "recurring_event_id": recurring_event_id,
        "summary": summary,
        "description": description,
        "location": location,
        "all_day": all_day,
        "conference_url": conference_url,
        "organizer": organizer,
        "attendees": attendees,
        // Minutes-before-start; the reminder loop turns these into triggers.
        "reminders": reminders,
    })
}

/// Payload token → visibility. Anything unrecognised means "as the calendar is
/// set", which is also what an absent value means.
/// RECURRENCE-IDs arrive in whatever form the provider writes: an RFC 3339
/// timestamp from Google, an iCalendar stamp from CalDAV. Only the first is
/// comparable to a millisecond start, and an unparseable one simply means we
/// can't tell — which reads as "not moved" rather than a guess.
fn parse_rfc3339_ms_opt(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|t| t.timestamp_millis())
}

fn visibility_from(s: &str) -> EventVisibility {
    match s {
        "public" => EventVisibility::Public,
        "private" => EventVisibility::Private,
        "confidential" => EventVisibility::Confidential,
        _ => EventVisibility::Default,
    }
}

pub fn to_rpc_event(rec: &EventRecord, calendar_slug: &str) -> CalendarEvent {
    let p = &rec.payload;
    let all_day = p.get("all_day").and_then(Value::as_bool).unwrap_or(false);

    CalendarEvent {
        id: p
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or(&rec.uid)
            .to_string(),
        recurring_event_id: str_opt(p, "recurring_event_id"),
        summary: p.get("summary").and_then(Value::as_str).unwrap_or("").to_string(),
        description: str_opt(p, "description"),
        location: str_opt(p, "location"),
        start: to_rpc_time(rec.start_ms, all_day),
        end: to_rpc_time(rec.end_ms.or(rec.start_ms), all_day),
        status: match rec.status {
            EventStatus::Confirmed => "confirmed",
            EventStatus::Tentative => "tentative",
            EventStatus::Cancelled => "cancelled",
        }
        .to_string(),
        // Recurrence rules aren't surfaced on the read path yet (occurrences are
        // already expanded into individual records); editing a series comes later.
        recurrence: None,
        master_recurrence: None,
        reminders: p
            .get("reminders")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(|v| v.as_i64().map(|n| n as i32)).collect())
            .unwrap_or_default(),
        organizer: p.get("organizer").and_then(attendee_from),
        attendees: p
            .get("attendees")
            .and_then(Value::as_array)
            .map(|arr| arr.iter().filter_map(attendee_from).collect())
            .unwrap_or_default(),
        conference_url: str_opt(p, "conference_url"),
        // Only Google states these. Everywhere else the organizer check alone
        // decides, so the defaults keep today's behaviour.
        guests_can_modify: p.get("guests_can_modify").and_then(Value::as_bool).unwrap_or(false),
        guests_can_invite_others: p
            .get("guests_can_invite_others")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        // RECURRENCE-ID is where the pattern said this occurrence starts; the
        // record's start is where it actually does. Different means somebody
        // moved this one instance.
        moved_occurrence: rec
            .recurrence_id
            .as_deref()
            .and_then(parse_rfc3339_ms_opt)
            .zip(rec.start_ms)
            .map(|(original, actual)| original != actual)
            .unwrap_or(false),
        // Busy unless the provider said otherwise: every one of them treats an
        // event with nothing stated as taking up your time.
        busy: p.get("busy").and_then(Value::as_bool).unwrap_or(true),
        visibility: p
            .get("visibility")
            .and_then(Value::as_str)
            .map(visibility_from)
            .unwrap_or_default(),
        calendar_slug: calendar_slug.to_string(),
        color: str_opt(p, "color"),
        updated: rec.updated_ms.map(ms_to_rfc3339),
    }
}

fn to_rpc_time(ms: Option<i64>, all_day: bool) -> RpcEventTime {
    let dt = Utc
        .timestamp_millis_opt(ms.unwrap_or(0))
        .single()
        .unwrap_or_else(|| Utc.timestamp_millis_opt(0).unwrap());
    if all_day {
        RpcEventTime::Date {
            date: dt.format("%Y-%m-%d").to_string(),
        }
    } else {
        RpcEventTime::DatetimeUtc {
            instant: dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        }
    }
}

fn ms_to_rfc3339(ms: i64) -> String {
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        .unwrap_or_default()
}

fn str_opt(p: &Value, key: &str) -> Option<String> {
    p.get(key).and_then(Value::as_str).map(str::to_string)
}

fn attendee_from(v: &Value) -> Option<EventAttendee> {
    let email = v.get("email").and_then(Value::as_str)?.to_string();
    Some(EventAttendee {
        name: v
            .get("name")
            .or_else(|| v.get("displayName"))
            .and_then(Value::as_str)
            .map(str::to_string),
        email,
        response_status: v
            .get("response_status")
            .or_else(|| v.get("responseStatus"))
            .and_then(Value::as_str)
            .map(|s| parse_response(norm_response(s))),
    })
}

fn parse_response(s: &str) -> ResponseStatus {
    match s {
        "accepted" => ResponseStatus::Accepted,
        "declined" => ResponseStatus::Declined,
        "tentative" => ResponseStatus::Tentative,
        _ => ResponseStatus::NeedsAction,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::CalendarId;

    fn rec(all_day: bool, start_ms: i64) -> EventRecord {
        EventRecord {
            calendar_id: CalendarId("google:me::primary".into()),
            uid: "u1".into(),
            recurrence_id: None,
            etag: None,
            updated_ms: Some(0),
            start_ms: Some(start_ms),
            end_ms: Some(start_ms + 3_600_000),
            status: EventStatus::Confirmed,
            payload: normalized_payload(
                "evt-id",
                None,
                Some("Lunch"),
                None,
                Some("Central"),
                all_day,
                None,
                None,
                vec![json!({ "email": "a@x.com", "name": "A", "response_status": "needsAction" })],
                &[],
            ),
        }
    }

    #[test]
    fn maps_timed_event_to_utc() {
        let ms = Utc.with_ymd_and_hms(2026, 6, 10, 9, 0, 0).unwrap().timestamp_millis();
        let ev = to_rpc_event(&rec(false, ms), "primary");
        assert_eq!(ev.id, "evt-id");
        assert_eq!(ev.summary, "Lunch");
        assert_eq!(ev.location.as_deref(), Some("Central"));
        assert_eq!(ev.calendar_slug, "primary");
        assert_eq!(ev.attendees.len(), 1);
        assert_eq!(ev.attendees[0].email, "a@x.com");
        assert!(matches!(ev.attendees[0].response_status, Some(ResponseStatus::NeedsAction)));
        match ev.start {
            RpcEventTime::DatetimeUtc { instant } => assert_eq!(instant, "2026-06-10T09:00:00Z"),
            other => panic!("expected DatetimeUtc, got {other:?}"),
        }
    }

    #[test]
    fn maps_all_day_to_date() {
        let ms = Utc.with_ymd_and_hms(2026, 7, 14, 0, 0, 0).unwrap().timestamp_millis();
        let ev = to_rpc_event(&rec(true, ms), "primary");
        match ev.start {
            RpcEventTime::Date { date } => assert_eq!(date, "2026-07-14"),
            other => panic!("expected Date, got {other:?}"),
        }
    }

    #[test]
    fn response_normalization() {
        assert_eq!(norm_response("needsAction"), "needs-action");
        assert_eq!(norm_response("NEEDS-ACTION"), "needs-action");
        assert_eq!(norm_response("ACCEPTED"), "accepted");
        assert_eq!(norm_response("weird"), "needs-action");
    }
}
