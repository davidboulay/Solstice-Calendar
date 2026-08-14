//! Structural edits on an existing VCALENDAR document: the pieces recurring-
//! series editing needs on providers where *we* own the resource (iCloud CalDAV
//! and local calendars). All pure string/line manipulation over the unfolded
//! document, so every helper is unit-testable without a network.
//!
//! Scope semantics (mirroring what Google does server-side):
//! - "this event" → upsert an override VEVENT carrying RECURRENCE-ID
//! - "all events" → rebuild the master VEVENT, keep overrides
//! - "delete this event" → add an EXDATE to the master, drop any override
//! - "this and future" → truncate the master's RRULE with UNTIL and drop
//!   overrides at/after the split (the new series is a separate resource
//!   created by the caller)

use super::ical::unfold;
use crate::engine::write;
use crate::routes::types::CreateEventInput;

/// A VCALENDAR split into its non-VEVENT shell and its VEVENT blocks.
struct Doc {
    /// Lines before/around the VEVENTs (VCALENDAR envelope, VTIMEZONEs, …),
    /// with a marker index where VEVENTs are spliced back in.
    shell_head: Vec<String>,
    shell_tail: Vec<String>,
    events: Vec<Vec<String>>,
}

fn split_doc(ics: &str) -> Doc {
    let lines = unfold(ics);
    let mut head = Vec::new();
    let mut tail = Vec::new();
    let mut events: Vec<Vec<String>> = Vec::new();
    let mut cur: Option<Vec<String>> = None;
    let mut seen_event = false;
    // Track non-VEVENT component nesting (VTIMEZONE, and VALARM inside VEVENT).
    for line in lines {
        let upper = line.to_ascii_uppercase();
        if upper == "BEGIN:VEVENT" {
            cur = Some(vec![line]);
            seen_event = true;
            continue;
        }
        if let Some(block) = cur.as_mut() {
            let is_end = upper == "END:VEVENT";
            block.push(line);
            if is_end {
                events.push(cur.take().unwrap());
            }
            continue;
        }
        if seen_event {
            tail.push(line);
        } else {
            head.push(line);
        }
    }
    Doc {
        shell_head: head,
        shell_tail: tail,
        events,
    }
}

fn join_doc(doc: &Doc) -> String {
    let mut out: Vec<&str> = Vec::new();
    // END:VCALENDAR normally lives in the tail; if every line after the last
    // VEVENT was consumed (unusual), fall back to head-only.
    for l in &doc.shell_head {
        out.push(l);
    }
    for ev in &doc.events {
        for l in ev {
            out.push(l);
        }
    }
    for l in &doc.shell_tail {
        out.push(l);
    }
    let mut s = out.join("\r\n");
    s.push_str("\r\n");
    s
}

fn block_recurrence_id(block: &[String]) -> Option<String> {
    block.iter().find_map(|l| {
        let upper = l.to_ascii_uppercase();
        if upper.starts_with("RECURRENCE-ID") {
            l.split(':').nth(1).map(|v| v.trim().to_string())
        } else {
            None
        }
    })
}

fn is_master(block: &[String]) -> bool {
    block_recurrence_id(block).is_none()
}

/// Two RECURRENCE-ID/EXDATE stamps refer to the same instant if their digits
/// match (we always author UTC stamps; a provider round-trip may vary
/// formatting but not the digits for UTC forms).
fn same_stamp(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

/// "This event": replace (or add) the override VEVENT for `rid` with one built
/// from `input`. The master and other overrides are untouched.
pub fn upsert_override(
    ics: &str,
    uid: &str,
    rid: &str,
    input: &CreateEventInput,
    dtstamp: &str,
    organizer: Option<&str>,
) -> String {
    let mut doc = split_doc(ics);
    doc.events
        .retain(|b| block_recurrence_id(b).map(|r| !same_stamp(&r, rid)).unwrap_or(true));
    // An override carries no RRULE of its own.
    let mut single = input.clone();
    single.recurrence = None;
    doc.events
        .push(write::build_vevent_lines(uid, &single, dtstamp, organizer, Some(rid)));
    join_doc(&doc)
}

/// "All events": rebuild the master VEVENT from `input` (which carries the
/// series' RRULE + EXDATEs), keeping override VEVENTs in place.
pub fn rebuild_master(
    ics: &str,
    uid: &str,
    input: &CreateEventInput,
    dtstamp: &str,
    organizer: Option<&str>,
) -> String {
    let mut doc = split_doc(ics);
    doc.events.retain(|b| !is_master(b));
    doc.events
        .insert(0, write::build_vevent_lines(uid, input, dtstamp, organizer, None));
    join_doc(&doc)
}

/// "Delete this event": add an EXDATE for `rid` to the master and drop any
/// override VEVENT for that instance.
pub fn exdate_occurrence(ics: &str, rid: &str) -> String {
    let mut doc = split_doc(ics);
    doc.events
        .retain(|b| block_recurrence_id(b).map(|r| !same_stamp(&r, rid)).unwrap_or(true));
    for block in doc.events.iter_mut().filter(|b| is_master(b)) {
        // Insert right before END:VEVENT so we never land inside a VALARM.
        let insert_at = block
            .iter()
            .rposition(|l| l.eq_ignore_ascii_case("END:VEVENT"))
            .unwrap_or(block.len());
        block.insert(insert_at, format!("EXDATE:{rid}"));
    }
    join_doc(&doc)
}

/// "This and future": swap the master's RRULE for `new_rrule` (already
/// truncated with UNTIL by the caller) and drop overrides at/after
/// `split_stamp` (UTC iCal stamp) — the new going-forward series supersedes
/// them.
pub fn truncate_series(ics: &str, new_rrule: &str, split_stamp: &str) -> String {
    let mut doc = split_doc(ics);
    doc.events.retain(|b| match block_recurrence_id(b) {
        Some(rid) => stamp_digits(&rid) < stamp_digits(split_stamp),
        None => true,
    });
    for block in doc.events.iter_mut().filter(|b| is_master(b)) {
        for line in block.iter_mut() {
            if line.to_ascii_uppercase().starts_with("RRULE") {
                *line = format!("RRULE:{new_rrule}");
            }
        }
    }
    join_doc(&doc)
}

/// Comparable digit string of an iCal stamp ("20260608T090000Z" → numeric
/// ordering). Non-digits are stripped, so DATE and DATE-TIME forms still order
/// correctly against each other for the same instant granularity.
fn stamp_digits(s: &str) -> String {
    let mut d: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
    // Right-pad so "20260608" (DATE) compares against "20260608T090000".
    while d.len() < 14 {
        d.push('0');
    }
    d
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::caldav::ical::parse_vevents;
    use crate::routes::types::{RpcEventTime, RpcRecurrence};

    fn input(summary: &str, rrule: Option<&str>) -> CreateEventInput {
        CreateEventInput {
            calendar_slug: "local::x".into(),
            summary: summary.into(),
            description: None,
            location: None,
            start: RpcEventTime::DatetimeUtc { instant: "2026-06-01T09:00:00Z".into() },
            end: RpcEventTime::DatetimeUtc { instant: "2026-06-01T09:30:00Z".into() },
            recurrence: rrule.map(|r| RpcRecurrence { rrule: r.into(), exdates: vec![] }),
            reminders: vec![],
            attendees: vec![],
            conference_url: None,
            busy: true,
            visibility: crate::routes::types::EventVisibility::Default,
            create_google_meet: false,
            create_teams_meeting: false,
        }
    }

    fn series_ics() -> String {
        write::build_ics(
            "u1",
            &input("Standup", Some("FREQ=WEEKLY;BYDAY=MO")),
            "20260601T000000Z",
            None,
        )
    }

    #[test]
    fn override_is_added_then_replaced() {
        let ics = series_ics();
        let with_override = upsert_override(
            &ics,
            "u1",
            "20260608T090000Z",
            &input("Standup (moved)", None),
            "20260601T000000Z",
            None,
        );
        let evs = parse_vevents(&with_override);
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[1].recurrence_id.as_ref().unwrap().raw, "20260608T090000Z");
        assert_eq!(evs[1].summary.as_deref(), Some("Standup (moved)"));
        // Re-editing the same instance replaces, not duplicates.
        let again = upsert_override(
            &with_override,
            "u1",
            "20260608T090000Z",
            &input("Standup (again)", None),
            "20260601T000000Z",
            None,
        );
        let evs = parse_vevents(&again);
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[1].summary.as_deref(), Some("Standup (again)"));
    }

    #[test]
    fn rebuild_master_keeps_overrides() {
        let ics = series_ics();
        let with_override = upsert_override(
            &ics,
            "u1",
            "20260608T090000Z",
            &input("Moved", None),
            "20260601T000000Z",
            None,
        );
        let rebuilt = rebuild_master(
            &with_override,
            "u1",
            &input("Standup v2", Some("FREQ=WEEKLY;BYDAY=TU")),
            "20260602T000000Z",
            None,
        );
        let evs = parse_vevents(&rebuilt);
        assert_eq!(evs.len(), 2);
        let master = evs.iter().find(|e| e.recurrence_id.is_none()).unwrap();
        assert_eq!(master.summary.as_deref(), Some("Standup v2"));
        assert_eq!(master.rrule.as_deref(), Some("FREQ=WEEKLY;BYDAY=TU"));
        assert!(evs.iter().any(|e| e.recurrence_id.is_some()));
    }

    #[test]
    fn exdate_drops_override_and_excludes() {
        let ics = upsert_override(
            &series_ics(),
            "u1",
            "20260608T090000Z",
            &input("Moved", None),
            "20260601T000000Z",
            None,
        );
        let out = exdate_occurrence(&ics, "20260608T090000Z");
        let evs = parse_vevents(&out);
        assert_eq!(evs.len(), 1);
        assert!(evs[0].exdates.iter().any(|e| e == "20260608T090000Z"));
    }

    #[test]
    fn truncate_replaces_rrule_and_prunes_late_overrides() {
        let ics = upsert_override(
            &series_ics(),
            "u1",
            "20260622T090000Z",
            &input("Late override", None),
            "20260601T000000Z",
            None,
        );
        let out = truncate_series(&ics, "FREQ=WEEKLY;BYDAY=MO;UNTIL=20260614T235959Z", "20260615T090000Z");
        let evs = parse_vevents(&out);
        assert_eq!(evs.len(), 1, "{out}");
        assert!(evs[0].rrule.as_deref().unwrap().contains("UNTIL=20260614T235959Z"));
    }
}
