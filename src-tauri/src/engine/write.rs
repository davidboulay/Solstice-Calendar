//! Build provider write requests from the UI's `CreateEventInput`: a Google
//! events.insert body, and an iCloud VEVENT. Pure and unit-tested; the HTTP
//! calls live in the provider clients.

use chrono::{Local, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use serde_json::{json, Value};

use crate::routes::types::{CreateEventInput, RpcEventTime};

/// A Google Calendar `events.insert` body.
pub fn google_event_body(input: &CreateEventInput) -> Value {
    let mut body = json!({
        "summary": input.summary,
        "start": google_time(&input.start),
        "end": google_time(&input.end),
    });
    if let Some(d) = &input.description {
        body["description"] = json!(d);
    }
    if let Some(l) = &input.location {
        body["location"] = json!(l);
    }
    if !input.attendees.is_empty() {
        body["attendees"] = json!(input
            .attendees
            .iter()
            .map(|a| json!({ "email": a.email, "displayName": a.name }))
            .collect::<Vec<_>>());
    }
    if let Some(rec) = &input.recurrence {
        // Google wants the RRULE (and any EXDATEs) as a `recurrence` array.
        let mut lines = vec![format!("RRULE:{}", rec.rrule)];
        for ex in &rec.exdates {
            if let Some(stamp) = google_exdate_stamp(ex) {
                lines.push(format!("EXDATE:{stamp}"));
            }
        }
        body["recurrence"] = json!(lines);
    }
    if let Some(url) = &input.conference_url {
        // Persist a bring-your-own link the way the caldir path does.
        body["extendedProperties"] = json!({ "private": { "conference": url } });
    }
    if !input.reminders.is_empty() {
        body["reminders"] = json!({
            "useDefault": false,
            "overrides": input
                .reminders
                .iter()
                .map(|m| json!({ "method": "popup", "minutes": m }))
                .collect::<Vec<_>>(),
        });
    }
    if input.create_google_meet {
        // Ask Google to mint a Meet link. insert_event sends
        // conferenceDataVersion=1 and map_event reads the resulting hangoutLink
        // back into conference_url. requestId only needs to be unique per call.
        body["conferenceData"] = json!({
            "createRequest": {
                "requestId": format!("{:016x}", rand::random::<u64>()),
                "conferenceSolutionKey": { "type": "hangoutsMeet" }
            }
        });
    }
    body
}

/// A single EXDATE value as a UTC iCal stamp (or a plain date for all-day).
fn google_exdate_stamp(t: &RpcEventTime) -> Option<String> {
    match t {
        RpcEventTime::Date { date } => Some(date.replace('-', "")),
        RpcEventTime::DatetimeUtc { instant } => utc_from_instant(instant),
        RpcEventTime::DatetimeZoned { wallclock, tzid } => {
            utc_from_zoned(wallclock, tzid).or_else(|| utc_from_floating(wallclock))
        }
        RpcEventTime::DatetimeFloating { wallclock } => utc_from_floating(wallclock),
    }
}

pub fn google_time(t: &RpcEventTime) -> Value {
    match t {
        RpcEventTime::Date { date } => json!({ "date": date }),
        // Always include a timeZone: a recurring event's start requires one even
        // when the dateTime is UTC (a one-off would accept "…Z" alone).
        RpcEventTime::DatetimeUtc { instant } => {
            json!({ "dateTime": instant, "timeZone": "UTC" })
        }
        RpcEventTime::DatetimeZoned { wallclock, tzid } => {
            json!({ "dateTime": wallclock, "timeZone": tzid })
        }
        RpcEventTime::DatetimeFloating { wallclock } => {
            // A floating wallclock is the viewer's local time (desktop app:
            // backend zone == viewer zone); resolve it to a UTC instant.
            match NaiveDateTime::parse_from_str(wallclock, "%Y-%m-%dT%H:%M:%S")
                .ok()
                .and_then(|n| Local.from_local_datetime(&n).single())
            {
                Some(dt) => json!({
                    "dateTime": dt.with_timezone(&Utc).to_rfc3339_opts(SecondsFormat::Secs, true),
                    "timeZone": "UTC",
                }),
                None => json!({ "dateTime": wallclock, "timeZone": "UTC" }),
            }
        }
    }
}

/// A full VCALENDAR/VEVENT for an iCloud PUT. `uid` becomes the resource name;
/// `dtstamp` is the current UTC stamp (YYYYMMDDTHHMMSSZ). Times are emitted in
/// UTC so no VTIMEZONE is required. `organizer` is the account's own address:
/// when the event has invitees we emit ORGANIZER + the organizer as an ACCEPTED
/// attendee, so iCloud treats it as an event you host — not a pending invite to
/// yourself.
pub fn build_ics(
    uid: &str,
    input: &CreateEventInput,
    dtstamp: &str,
    organizer: Option<&str>,
) -> String {
    let mut lines = vec![
        "BEGIN:VCALENDAR".to_string(),
        "VERSION:2.0".to_string(),
        "PRODID:-//Solstice//EN".to_string(),
    ];
    lines.extend(build_vevent_lines(uid, input, dtstamp, organizer, None));
    lines.push("END:VCALENDAR".to_string());
    lines.join("\r\n") + "\r\n"
}

/// The VEVENT block alone (BEGIN:VEVENT … END:VEVENT) so series edits can
/// splice a rebuilt master or an override (with `recurrence_id` set) into an
/// existing VCALENDAR document.
pub fn build_vevent_lines(
    uid: &str,
    input: &CreateEventInput,
    dtstamp: &str,
    organizer: Option<&str>,
    recurrence_id: Option<&str>,
) -> Vec<String> {
    let mut lines = vec![
        "BEGIN:VEVENT".to_string(),
        format!("UID:{uid}"),
        format!("DTSTAMP:{dtstamp}"),
        format!("SUMMARY:{}", ics_escape(&input.summary)),
        ics_time("DTSTART", &input.start),
        ics_time("DTEND", &input.end),
    ];
    if let Some(rid) = recurrence_id {
        lines.push(format!("RECURRENCE-ID:{rid}"));
    }
    if let Some(l) = &input.location {
        lines.push(format!("LOCATION:{}", ics_escape(l)));
    }
    if let Some(d) = &input.description {
        lines.push(format!("DESCRIPTION:{}", ics_escape(d)));
    }
    if let Some(rec) = &input.recurrence {
        lines.push(format!("RRULE:{}", rec.rrule));
        for ex in &rec.exdates {
            if let Some(line) = ics_exdate_line(ex) {
                lines.push(line);
            }
        }
    }
    // Only model organizer/attendees when there are actual guests — a plain
    // personal event needs neither.
    if !input.attendees.is_empty() {
        if let Some(org) = organizer {
            lines.push(format!("ORGANIZER:mailto:{org}"));
            lines.push(format!(
                "ATTENDEE;PARTSTAT=ACCEPTED;ROLE=CHAIR:mailto:{org}"
            ));
        }
        for a in &input.attendees {
            if organizer.map(|o| o.eq_ignore_ascii_case(&a.email)) == Some(true) {
                continue; // don't double-list the organizer
            }
            // Only emit CN when there's an actual name (an empty CN= is noise).
            let cn = a
                .name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| format!(";CN={}", ics_escape(s)))
                .unwrap_or_default();
            lines.push(format!(
                "ATTENDEE{cn};PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:{}",
                a.email
            ));
        }
    }
    // One DISPLAY VALARM per reminder. Positive minutes = before start
    // (TRIGGER:-PT..M); negative = after (TRIGGER:PT..M).
    for &m in &input.reminders {
        let trigger = if m >= 0 {
            format!("-PT{m}M")
        } else {
            format!("PT{}M", -m)
        };
        lines.push("BEGIN:VALARM".to_string());
        lines.push("ACTION:DISPLAY".to_string());
        lines.push("DESCRIPTION:Reminder".to_string());
        lines.push(format!("TRIGGER:{trigger}"));
        lines.push("END:VALARM".to_string());
    }
    lines.push("END:VEVENT".to_string());
    lines
}

/// One EXDATE property for an excluded occurrence, in the same UTC/DATE forms
/// `ics_time` uses for DTSTART.
fn ics_exdate_line(t: &RpcEventTime) -> Option<String> {
    match t {
        RpcEventTime::Date { date } => Some(format!("EXDATE;VALUE=DATE:{}", date.replace('-', ""))),
        RpcEventTime::DatetimeUtc { instant } => {
            utc_from_instant(instant).map(|s| format!("EXDATE:{s}"))
        }
        RpcEventTime::DatetimeZoned { wallclock, tzid } => utc_from_zoned(wallclock, tzid)
            .or_else(|| utc_from_floating(wallclock))
            .map(|s| format!("EXDATE:{s}")),
        RpcEventTime::DatetimeFloating { wallclock } => {
            utc_from_floating(wallclock).map(|s| format!("EXDATE:{s}"))
        }
    }
}

fn ics_time(prop: &str, t: &RpcEventTime) -> String {
    match t {
        RpcEventTime::Date { date } => format!("{prop};VALUE=DATE:{}", date.replace('-', "")),
        RpcEventTime::DatetimeUtc { instant } => {
            format!("{prop}:{}", utc_from_instant(instant).unwrap_or_default())
        }
        RpcEventTime::DatetimeZoned { wallclock, tzid } => format!(
            "{prop}:{}",
            utc_from_zoned(wallclock, tzid)
                .or_else(|| utc_from_floating(wallclock))
                .unwrap_or_default()
        ),
        RpcEventTime::DatetimeFloating { wallclock } => {
            format!("{prop}:{}", utc_from_floating(wallclock).unwrap_or_default())
        }
    }
}

fn utc_from_instant(instant: &str) -> Option<String> {
    chrono::DateTime::parse_from_rfc3339(instant)
        .ok()
        .map(|dt| dt.with_timezone(&Utc).format("%Y%m%dT%H%M%SZ").to_string())
}

fn utc_from_zoned(wallclock: &str, tzid: &str) -> Option<String> {
    let naive = NaiveDateTime::parse_from_str(wallclock, "%Y-%m-%dT%H:%M:%S").ok()?;
    let tz: chrono_tz::Tz = tzid.parse().ok()?;
    let dt = tz.from_local_datetime(&naive).single()?;
    Some(dt.with_timezone(&Utc).format("%Y%m%dT%H%M%SZ").to_string())
}

fn utc_from_floating(wallclock: &str) -> Option<String> {
    let naive = NaiveDateTime::parse_from_str(wallclock, "%Y-%m-%dT%H:%M:%S").ok()?;
    Some(Utc.from_utc_datetime(&naive).format("%Y%m%dT%H%M%SZ").to_string())
}

fn ics_escape(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace(';', "\\;")
        .replace(',', "\\,")
        .replace('\n', "\\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::types::EventAttendee;

    fn input() -> CreateEventInput {
        CreateEventInput {
            calendar_slug: "google:me::primary".into(),
            summary: "Sync, w/ team".into(),
            description: None,
            location: Some("HQ".into()),
            start: RpcEventTime::DatetimeZoned {
                wallclock: "2026-06-10T09:00:00".into(),
                tzid: "Asia/Hong_Kong".into(),
            },
            end: RpcEventTime::DatetimeZoned {
                wallclock: "2026-06-10T10:00:00".into(),
                tzid: "Asia/Hong_Kong".into(),
            },
            recurrence: None,
            reminders: vec![],
            attendees: vec![EventAttendee {
                name: Some("Sonal".into()),
                email: "sonal@example.com".into(),
                response_status: None,
            }],
            conference_url: None,
            create_google_meet: false,
            create_teams_meeting: false,
        }
    }

    #[test]
    fn google_body_has_times_and_attendees() {
        let b = google_event_body(&input());
        assert_eq!(b["summary"], "Sync, w/ team");
        assert_eq!(b["start"]["dateTime"], "2026-06-10T09:00:00");
        assert_eq!(b["start"]["timeZone"], "Asia/Hong_Kong");
        assert_eq!(b["attendees"][0]["email"], "sonal@example.com");
        assert_eq!(b["location"], "HQ");
    }

    #[test]
    fn ics_converts_zone_to_utc_and_escapes() {
        let ics = build_ics("uid-1", &input(), "20260601T000000Z", Some("me@lojel.com"));
        assert!(ics.contains("UID:uid-1"));
        // 09:00 HKT -> 01:00 UTC
        assert!(ics.contains("DTSTART:20260610T010000Z"), "{ics}");
        assert!(ics.contains("DTEND:20260610T020000Z"));
        assert!(ics.contains("SUMMARY:Sync\\, w/ team"));
        assert!(ics.contains("ATTENDEE;CN=Sonal;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:sonal@example.com"));
    }

    #[test]
    fn all_day_uses_date_value() {
        let mut i = input();
        i.start = RpcEventTime::Date { date: "2026-07-14".into() };
        i.end = RpcEventTime::Date { date: "2026-07-15".into() };
        let ics = build_ics("d", &i, "20260601T000000Z", None);
        assert!(ics.contains("DTSTART;VALUE=DATE:20260714"));
        let b = google_event_body(&i);
        assert_eq!(b["start"]["date"], "2026-07-14");
    }
}
