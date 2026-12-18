//! Build provider write requests from the UI's `CreateEventInput`: a Google
//! events.insert body, and an iCloud VEVENT. Pure and unit-tested; the HTTP
//! calls live in the provider clients.

use chrono::{Local, NaiveDateTime, SecondsFormat, TimeZone, Utc};
use serde_json::{json, Value};

use crate::routes::types::{CreateEventInput, EventVisibility, RpcEventTime};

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
        // Persist a bring-your-own link in a private extended property; the
        // Google mapper reads it back as the event's conference URL.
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
    // Both of these are enumerated fields with a "same as the default" value, so
    // they're always stated: that makes an insert and a patch identical here, and
    // a patch has to say "opaque"/"default" outright to undo a previous choice.
    body["transparency"] = json!(if input.busy { "opaque" } else { "transparent" });
    body["visibility"] = json!(google_visibility(input.visibility));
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

fn google_visibility(v: EventVisibility) -> &'static str {
    match v {
        EventVisibility::Default => "default",
        EventVisibility::Public => "public",
        EventVisibility::Private => "private",
        EventVisibility::Confidential => "confidential",
    }
}

/// Removals a patch must state outright, because `events.patch` reads an
/// omitted field as "leave it alone" and an absent value as no instruction.
#[derive(Default, Clone, Copy)]
pub struct PatchClears {
    /// Turn a repeating series back into a single event.
    pub recurrence: bool,
    /// Drop a pasted conference link.
    pub conference: bool,
}

/// A Google `events.patch` body.
///
/// `events.patch` is a *partial* update: a field the body omits is left
/// untouched on the server. `google_event_body` omits everything that's empty
/// (correct for `insert`), so on an update that means removals silently never
/// happen — clearing the guest list, the conference link, the description or
/// the location would leave the old value on Google. This body therefore sends
/// those fields explicitly, using the empty/null value that *clears* them.
///
/// `recurrence` stays omitted-when-absent on purpose: this same body edits a
/// single occurrence of a series, and a stray `null` there would silently
/// flatten the whole series. Removing the repeat is therefore an explicit
/// request — `clear_recurrence` — not an absence.
pub fn google_patch_body(input: &CreateEventInput, clears: PatchClears) -> Value {
    let mut body = google_event_body(input);

    // null (not []) is what turns a master back into a single event.
    if clears.recurrence {
        body["recurrence"] = Value::Null;
    }

    // Text fields: an empty string clears them. (Not JSON null — Google
    // answers a null string field with a bare 400 "Required".)
    if input.description.as_deref().unwrap_or("").is_empty() {
        body["description"] = json!("");
    }
    if input.location.as_deref().unwrap_or("").is_empty() {
        body["location"] = json!("");
    }
    // An empty array removes every guest (an omitted key would keep them).
    if input.attendees.is_empty() {
        body["attendees"] = json!([]);
    }
    // No reminders means "no reminders", not "keep whatever was there".
    if input.reminders.is_empty() {
        body["reminders"] = json!({ "useDefault": false, "overrides": [] });
    }
    // Dropping the conference: null clears the Meet conference (needs
    // conferenceDataVersion=1, which patch_event sends).
    if input.conference_url.is_none() && !input.create_google_meet {
        body["conferenceData"] = Value::Null;
        // The pasted-link property has to be cleared too, now that map_event
        // reads it back — leaving it would resurrect a removed link on the next
        // sync. "" rather than a null: values in that map must be strings, and a
        // null there is a bare 400 "Required".
        //
        // Only on an actual removal, though. Most events never had a link, and
        // patching this map on all of them risks other apps' private properties
        // — Google doesn't say whether the map merges or replaces.
        if clears.conference {
            body["extendedProperties"] = json!({ "private": { "conference": "" } });
        } else {
            body.as_object_mut().map(|o| o.remove("extendedProperties"));
        }
    }
    body
}

fn ics_class(v: EventVisibility) -> Option<&'static str> {
    match v {
        EventVisibility::Default => None,
        EventVisibility::Public => Some("PUBLIC"),
        EventVisibility::Private => Some("PRIVATE"),
        EventVisibility::Confidential => Some("CONFIDENTIAL"),
    }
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
    if let Some(url) = input.conference_url.as_deref().map(str::trim).filter(|u| !u.is_empty()) {
        // On a CalDAV calendar a link you supply is the only conferencing there
        // is — nothing to mint — and it used to be dropped on the floor here.
        //
        // CONFERENCE (RFC 7986) is the property meant for exactly this, and is
        // what a modern client turns into a Join button. URL is the older,
        // more widely rendered fallback; emitting both costs one line.
        //
        // No ics_escape: these are URI values, not TEXT, so RFC 5545's
        // backslash escaping does not apply — escaping a query string's commas
        // would corrupt the link.
        lines.push(format!("CONFERENCE;VALUE=URI;FEATURE=VIDEO:{url}"));
        lines.push(format!("URL:{url}"));
    }
    // TRANSP is always written: its absence means OPAQUE, so "free" has to be
    // stated, and a re-PUT that dropped the line would silently turn a free
    // event busy again.
    lines.push(format!("TRANSP:{}", if input.busy { "OPAQUE" } else { "TRANSPARENT" }));
    // CLASS only when the user chose one. There's no iCalendar value meaning
    // "as the calendar is set", and writing CLASS:PUBLIC for that would be
    // claiming a choice nobody made.
    if let Some(class) = ics_class(input.visibility) {
        lines.push(format!("CLASS:{class}"));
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
    use crate::routes::types::{EventAttendee, RpcRecurrence};

    /// events.patch leaves omitted fields untouched, so a patch body must send
    /// explicit empties for anything the user cleared — otherwise removals
    /// (guests, conference link, description) silently don't reach Google.
    #[test]
    fn patch_body_clears_removed_fields() {
        let mut i = input();
        i.attendees.clear();
        i.description = None;
        i.location = None;
        i.reminders.clear();
        i.conference_url = None;
        i.create_google_meet = false;

        let insert = google_event_body(&i);
        let patch = google_patch_body(&i, PatchClears::default());

        // insert omits them (nothing to clear on a brand-new event)…
        assert!(insert.get("attendees").is_none());
        assert!(insert.get("conferenceData").is_none());
        // …while patch states them explicitly.
        assert_eq!(patch["attendees"], serde_json::json!([]));
        assert_eq!(patch["description"], "");
        assert_eq!(patch["location"], "");
        assert!(patch["conferenceData"].is_null());
        // This event never had a pasted link, so its private properties are
        // left alone — see PatchClears::conference.
        assert!(patch.get("extendedProperties").is_none());
        assert_eq!(patch["reminders"]["overrides"], serde_json::json!([]));
        // Title/time still ride along.
        assert_eq!(patch["summary"], "Sync, w/ team");
        assert!(patch.get("start").is_some());
    }

    /// Keeping a conference must NOT null it, and a Meet request must survive.
    #[test]
    fn patch_body_keeps_existing_conference() {
        let mut i = input();
        i.conference_url = Some("https://meet.google.com/abc-defg-hij".into());
        let patch = google_patch_body(&i, PatchClears::default());
        assert!(patch.get("conferenceData").is_none_or(|v| !v.is_null()));
        assert_eq!(
            patch["extendedProperties"]["private"]["conference"],
            "https://meet.google.com/abc-defg-hij"
        );

        let mut i2 = input();
        i2.conference_url = None;
        i2.create_google_meet = true;
        let patch2 = google_patch_body(&i2, PatchClears::default());
        assert!(patch2["conferenceData"]["createRequest"].is_object());
    }

    /// A CalDAV calendar has nothing to mint, so a link the user supplies is the
    /// whole mechanism — and it used to be dropped from the VEVENT entirely.
    #[test]
    fn ics_carries_the_conference_link() {
        let mut i = input();
        i.conference_url = Some("https://us06web.zoom.us/j/1?pwd=a,b".into());
        let ics = build_ics("uid-1", &i, "20260610T090000Z", None);
        assert!(ics.contains("CONFERENCE;VALUE=URI;FEATURE=VIDEO:https://us06web.zoom.us/j/1?pwd=a,b"));
        assert!(ics.contains("URL:https://us06web.zoom.us/j/1?pwd=a,b"));
        // A URI value is not TEXT: escaping the comma would corrupt the link.
        assert!(!ics.contains("pwd=a\\,b"));

        let mut none = input();
        none.conference_url = None;
        let bare = build_ics("uid-2", &none, "20260610T090000Z", None);
        assert!(!bare.contains("CONFERENCE"));
        assert!(!bare.contains("\r\nURL:"));
    }

    /// Removing a pasted link must clear the property the mapper now reads,
    /// or the next sync brings the removed link back.
    #[test]
    fn patch_body_clears_a_removed_pasted_link() {
        let mut i = input();
        i.conference_url = None;
        i.create_google_meet = false;
        // Nothing is written without the explicit clear…
        let untouched = google_patch_body(&i, PatchClears::default());
        assert!(untouched.get("extendedProperties").is_none());
        // …and with it, "" not null: values in that map must be strings.
        let patch = google_patch_body(&i, PatchClears { conference: true, ..Default::default() });
        assert!(patch["conferenceData"].is_null());
        assert_eq!(patch["extendedProperties"]["private"]["conference"], "");
    }

    /// A recurring series must never be flattened by a stray null: editing one
    /// occurrence sends `recurrence: None` and must leave the series alone.
    #[test]
    fn patch_body_never_nulls_recurrence() {
        let i = input(); // recurrence: None
        let patch = google_patch_body(&i, PatchClears::default());
        assert!(patch.get("recurrence").is_none());
    }

    /// …but asking to remove the repeat must send the null that turns a master
    /// back into a single event. Omitting it left the series live on Google
    /// while the UI showed it flattened — until the next sync brought it back.
    #[test]
    fn patch_body_clears_recurrence_when_asked() {
        let i = input(); // recurrence: None — the rule lives on the master
        let patch = google_patch_body(&i, PatchClears { recurrence: true, ..Default::default() });
        assert!(patch["recurrence"].is_null());
        // Nothing else about the event is disturbed by the flattening.
        assert_eq!(patch["summary"], "Sync, w/ team");
        assert!(patch.get("start").is_some());
    }

    /// An explicit clear beats a rule still sitting on the input: the series is
    /// being flattened, so a leftover RRULE must not be re-sent.
    #[test]
    fn patch_body_clear_beats_a_supplied_rule() {
        let mut i = input();
        i.recurrence = Some(RpcRecurrence {
            rrule: "FREQ=WEEKLY;BYDAY=TH".into(),
            exdates: vec![],
        });
        assert!(google_patch_body(&i, PatchClears::default())["recurrence"].is_array());
        assert!(google_patch_body(&i, PatchClears { recurrence: true, ..Default::default() })["recurrence"].is_null());
    }

    /// Both fields are stated on every write, including the defaults: a patch
    /// that omitted them could never undo a previous choice.
    #[test]
    fn busy_and_visibility_are_always_stated() {
        let i = input();
        let body = google_event_body(&i);
        assert_eq!(body["transparency"], "opaque");
        assert_eq!(body["visibility"], "default");

        let mut free_private = input();
        free_private.busy = false;
        free_private.visibility = EventVisibility::Private;
        let body = google_event_body(&free_private);
        assert_eq!(body["transparency"], "transparent");
        assert_eq!(body["visibility"], "private");

        // And a patch back to the defaults says so, rather than going silent.
        let patch = google_patch_body(&i, PatchClears::default());
        assert_eq!(patch["transparency"], "opaque");
        assert_eq!(patch["visibility"], "default");
    }

    /// TRANSP always, CLASS only when the user chose one — iCalendar has no
    /// value meaning "as the calendar is set", and CLASS:PUBLIC would be
    /// claiming a choice nobody made.
    #[test]
    fn vevent_writes_transp_always_and_class_only_when_chosen() {
        let lines = build_vevent_lines("u1", &input(), "20260601T090000Z", None, None);
        assert!(lines.contains(&"TRANSP:OPAQUE".to_string()));
        assert!(!lines.iter().any(|l| l.starts_with("CLASS:")));

        let mut i = input();
        i.busy = false;
        i.visibility = EventVisibility::Private;
        let lines = build_vevent_lines("u1", &i, "20260601T090000Z", None, None);
        assert!(lines.contains(&"TRANSP:TRANSPARENT".to_string()));
        assert!(lines.contains(&"CLASS:PRIVATE".to_string()));
    }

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
                name: Some("Priya".into()),
                email: "priya@example.com".into(),
                response_status: None,
            }],
            conference_url: None,
            busy: true,
            visibility: crate::routes::types::EventVisibility::Default,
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
        assert_eq!(b["attendees"][0]["email"], "priya@example.com");
        assert_eq!(b["location"], "HQ");
    }

    #[test]
    fn ics_converts_zone_to_utc_and_escapes() {
        let ics = build_ics("uid-1", &input(), "20260601T000000Z", Some("me@acme.example"));
        assert!(ics.contains("UID:uid-1"));
        // 09:00 HKT -> 01:00 UTC
        assert!(ics.contains("DTSTART:20260610T010000Z"), "{ics}");
        assert!(ics.contains("DTEND:20260610T020000Z"));
        assert!(ics.contains("SUMMARY:Sync\\, w/ team"));
        assert!(ics.contains("ATTENDEE;CN=Priya;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:priya@example.com"));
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
