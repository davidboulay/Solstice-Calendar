//! Minimal iCalendar (RFC 5545) parser for the VEVENTs iCloud returns.
//!
//! We don't need a general iCal library — just to pull the fields the engine
//! stores out of a `VCALENDAR`/`VEVENT`: identity (UID, RECURRENCE-ID), times
//! (DTSTART/DTEND with DATE / UTC / TZID handling), recurrence (RRULE, kept as
//! a string for expansion), status, and attendees (for RSVP/PARTSTAT). Times
//! resolve to UTC unix millis. Recurrence expansion lives in its own module.

use anyhow::{anyhow, Result};
use chrono::{NaiveDate, NaiveDateTime, TimeZone};

use crate::engine::model::{CalendarId, EventRecord, EventStatus};

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Attendee {
    pub email: String,
    pub cn: Option<String>,
    pub partstat: Option<String>,
}

/// A resolved date/time from a DTSTART/DTEND/RECURRENCE-ID property.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IcalTime {
    /// UTC unix millis.
    pub ms: i64,
    pub all_day: bool,
    /// The original property value (e.g. "20260610T090000Z"), used to key an
    /// override's RECURRENCE-ID.
    pub raw: String,
}

#[derive(Debug, Clone, Default)]
pub struct VEvent {
    pub uid: String,
    pub summary: Option<String>,
    pub location: Option<String>,
    pub description: Option<String>,
    /// A conference link: CONFERENCE (RFC 7986) if present, else URL.
    pub conference_url: Option<String>,
    pub start: Option<IcalTime>,
    pub end: Option<IcalTime>,
    pub rrule: Option<String>,
    /// EXDATE values (raw, as they appear) — occurrences to skip during
    /// expansion. May come from several EXDATE properties, each comma-separated.
    pub exdates: Vec<String>,
    pub recurrence_id: Option<IcalTime>,
    pub status: Option<String>,
    /// TRANSP: OPAQUE (busy, the RFC default) or TRANSPARENT (free).
    pub transparency: Option<String>,
    /// CLASS: PUBLIC / PRIVATE / CONFIDENTIAL.
    pub class: Option<String>,
    pub organizer: Option<String>,
    pub attendees: Vec<Attendee>,
    pub last_modified_ms: Option<i64>,
    /// Minutes-before-start from VALARM TRIGGERs (negative = after start).
    pub reminders: Vec<i32>,
}

/// Parse every VEVENT out of an iCalendar document (a resource may carry a
/// master plus overrides). VTIMEZONE/VALARM sub-components are ignored.
pub fn parse_vevents(ics: &str) -> Vec<VEvent> {
    let lines = unfold(ics);
    let mut events = Vec::new();
    let mut cur: Option<VEvent> = None;
    let mut depth_other = 0; // inside a non-VEVENT sub-component (e.g. VALARM)

    for line in &lines {
        let (name, params, value) = match parse_line(line) {
            Some(t) => t,
            None => continue,
        };
        match (name.as_str(), value.as_str()) {
            ("BEGIN", "VEVENT") => cur = Some(VEvent::default()),
            ("END", "VEVENT") => {
                if let Some(ev) = cur.take()
                    && !ev.uid.is_empty()
                {
                    events.push(ev);
                }
            }
            ("BEGIN", _) if cur.is_some() => depth_other += 1,
            ("END", _) if cur.is_some() && depth_other > 0 => depth_other -= 1,
            _ => {
                if depth_other > 0 {
                    // Inside a VALARM (or other sub-component): capture the alarm
                    // offset so it becomes an event reminder; ignore the rest.
                    if name == "TRIGGER"
                        && let (Some(ev), Some(mins)) =
                            (cur.as_mut(), parse_trigger_minutes(&value))
                    {
                        ev.reminders.push(mins);
                    }
                    continue;
                }
                if let Some(ev) = cur.as_mut() {
                    apply_property(ev, &name, &params, &value);
                }
            }
        }
    }
    events
}

/// Map a parsed VEVENT to a store record (single occurrence — recurring masters
/// are expanded before this by the sync layer).
pub fn to_record(ev: &VEvent, cal: &CalendarId) -> Option<EventRecord> {
    if ev.uid.is_empty() {
        return None;
    }
    let status = match ev.status.as_deref() {
        Some("CANCELLED") => EventStatus::Cancelled,
        Some("TENTATIVE") => EventStatus::Tentative,
        _ => EventStatus::Confirmed,
    };
    Some(EventRecord {
        calendar_id: cal.clone(),
        uid: ev.uid.clone(),
        recurrence_id: ev.recurrence_id.as_ref().map(|t| t.raw.clone()),
        etag: None, // filled from the CalDAV getetag by the caller
        updated_ms: ev.last_modified_ms,
        start_ms: ev.start.as_ref().map(|t| t.ms),
        end_ms: ev.end.as_ref().map(|t| t.ms),
        status,
        payload: {
            use crate::engine::normalize::{norm_response, normalized_payload};
            let organizer = ev.organizer.as_ref().map(|o| serde_json::json!({ "email": o }));
            let attendees = ev
                .attendees
                .iter()
                .map(|a| {
                    serde_json::json!({
                        "name": a.cn,
                        "email": a.email,
                        "response_status": norm_response(a.partstat.as_deref().unwrap_or("NEEDS-ACTION")),
                    })
                })
                .collect();
            // iCloud has no separate event id; the UID is the resource handle.
            // A single overridden instance gets a composite "<uid>#<rid>" id so
            // every occurrence the UI sees is individually addressable (the
            // engine splits it back apart; see engine::split_occurrence_id).
            let (payload_id, recurring) = match ev.recurrence_id.as_ref() {
                Some(rid) => (format!("{}#{}", ev.uid, rid.raw), Some(ev.uid.as_str())),
                None => (ev.uid.clone(), None),
            };
            let mut p = normalized_payload(
                &payload_id,
                recurring,
                ev.summary.as_deref(),
                ev.description.as_deref(),
                ev.location.as_deref(),
                ev.start.as_ref().map(|t| t.all_day).unwrap_or(false),
                // Was hardcoded None: a CONFERENCE/URL link on an iCloud event
                // never reached the UI, so a link written from Solstice (or by
                // Apple Calendar) vanished on the next read.
                ev.conference_url.as_deref(),
                organizer,
                attendees,
                &ev.reminders,
            );
            // TRANSP defaults to OPAQUE per RFC 5545, so silence means busy.
            p["busy"] = serde_json::json!(ev.transparency.as_deref() != Some("TRANSPARENT"));
            // CLASS's own default is PUBLIC, but a calendar's default is a
            // provider notion above iCalendar: an event that never stated a
            // CLASS is left as "as the calendar is set" rather than being
            // reported as deliberately public.
            match ev.class.as_deref() {
                Some("PUBLIC") => p["visibility"] = serde_json::json!("public"),
                Some("PRIVATE") => p["visibility"] = serde_json::json!("private"),
                Some("CONFIDENTIAL") => p["visibility"] = serde_json::json!("confidential"),
                _ => {}
            }
            p
        },
    })
}

/// Parse a VALARM TRIGGER duration into minutes-before-start. A leading `-`
/// means "before" (positive result); `+`/none means "after" (negative). Handles
/// the common `-PT30M`, `-PT1H`, `-P1D…` forms; absolute-time triggers return
/// None (uncommon and not worth resolving against the event start here).
fn parse_trigger_minutes(value: &str) -> Option<i32> {
    let v = value.trim();
    let (before, rest) = match v.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, v.strip_prefix('+').unwrap_or(v)),
    };
    let rest = rest.strip_prefix('P')?; // durations only (skip absolute DATE-TIME)
    let (date_part, time_part) = match rest.split_once('T') {
        Some((d, t)) => (d, t),
        None => (rest, ""),
    };
    let mut minutes: i64 = 0;
    let mut num = String::new();
    for c in date_part.chars() {
        if c.is_ascii_digit() {
            num.push(c);
        } else {
            let n: i64 = num.parse().unwrap_or(0);
            num.clear();
            match c {
                'W' => minutes += n * 7 * 24 * 60,
                'D' => minutes += n * 24 * 60,
                _ => {}
            }
        }
    }
    for c in time_part.chars() {
        if c.is_ascii_digit() {
            num.push(c);
        } else {
            let n: i64 = num.parse().unwrap_or(0);
            num.clear();
            match c {
                'H' => minutes += n * 60,
                'M' => minutes += n,
                'S' => minutes += n / 60,
                _ => {}
            }
        }
    }
    let signed = if before { minutes } else { -minutes };
    Some(signed as i32)
}

/// http/https only — case-insensitively, since iCalendar doesn't promise a case.
fn is_web_url(v: &str) -> bool {
    let lower = v.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

fn apply_property(ev: &mut VEvent, name: &str, params: &[(String, String)], value: &str) {
    match name {
        "UID" => ev.uid = value.to_string(),
        "SUMMARY" => ev.summary = Some(unescape_text(value)),
        "LOCATION" => ev.location = Some(unescape_text(value)),
        "DESCRIPTION" => ev.description = Some(unescape_text(value)),
        // URI values are not TEXT, so they are taken verbatim. CONFERENCE is
        // the purpose-built property and wins; URL is a weaker signal (some
        // clients put a web page there), so it only fills a gap.
        "CONFERENCE" => ev.conference_url = Some(value.trim().to_string()),
        // Only a web link. Apple writes URL:message:<id> on events created from
        // Mail (and messages://… for those from Messages), which is a pointer
        // back to the email, not somewhere to join — importing those as the
        // conference link put a bogus meeting on half the iCloud calendar.
        "URL" if ev.conference_url.is_none() && is_web_url(value.trim()) => {
            ev.conference_url = Some(value.trim().to_string())
        }
        "STATUS" => ev.status = Some(value.to_string()),
        "TRANSP" => ev.transparency = Some(value.trim().to_ascii_uppercase()),
        "CLASS" => ev.class = Some(value.trim().to_ascii_uppercase()),
        "RRULE" => ev.rrule = Some(value.to_string()),
        "EXDATE" => ev.exdates.extend(value.split(',').map(|v| v.trim().to_string())),
        "DTSTART" => ev.start = parse_time(params, value),
        "DTEND" => ev.end = parse_time(params, value),
        "RECURRENCE-ID" => ev.recurrence_id = parse_time(params, value),
        "LAST-MODIFIED" | "DTSTAMP" if ev.last_modified_ms.is_none() => {
            ev.last_modified_ms = parse_time(params, value).map(|t| t.ms)
        }
        "ORGANIZER" => ev.organizer = Some(caladdress_email(params, value)),
        "ATTENDEE" => ev.attendees.push(Attendee {
            email: caladdress_email(params, value),
            cn: param(params, "CN"),
            partstat: param(params, "PARTSTAT"),
        }),
        _ => {}
    }
}

/// Set the PARTSTAT on the current user's ATTENDEE line, preserving every other
/// property of the raw ICS (so RSVP is a minimal edit + PUT, the RFC 6638 way).
/// Matches the attendee by `self_email` appearing in the line (mailto value or
/// EMAIL= param). Unfolds first, then rejoins; iCloud accepts the result.
pub fn set_attendee_partstat(ics: &str, self_email: &str, partstat: &str) -> String {
    let target = self_email.to_ascii_lowercase();
    let mut lines = unfold(ics);
    for l in lines.iter_mut() {
        if l.to_ascii_uppercase().starts_with("ATTENDEE") && l.to_ascii_lowercase().contains(&target)
        {
            *l = replace_partstat(l, partstat);
        }
    }
    lines.join("\r\n") + "\r\n"
}

fn replace_partstat(line: &str, partstat: &str) -> String {
    if let Some(idx) = line.to_ascii_uppercase().find("PARTSTAT=") {
        let start = idx + "PARTSTAT=".len();
        let end = line[start..]
            .find([';', ':'])
            .map(|e| start + e)
            .unwrap_or(line.len());
        format!("{}{}{}", &line[..start], partstat, &line[end..])
    } else if let Some(colon) = find_value_colon(line) {
        format!("{};PARTSTAT={}{}", &line[..colon], partstat, &line[colon..])
    } else {
        line.to_string()
    }
}

/// Resolve a calendar-user address to an email. iCloud (RFC 6638) uses a
/// principal URL as the value and carries the real address in an `EMAIL=`
/// parameter; a plain `mailto:` value is the common case elsewhere. Prefer the
/// EMAIL parameter, then strip a `mailto:` value.
fn caladdress_email(params: &[(String, String)], value: &str) -> String {
    if let Some(email) = param(params, "EMAIL")
        && !email.trim().is_empty()
    {
        return strip_mailto(&email);
    }
    strip_mailto(value)
}

// --- line handling ------------------------------------------------------

/// Unfold RFC 5545 continuation lines (a line beginning with space/tab is a
/// continuation of the previous one).
pub(crate) fn unfold(ics: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for raw in ics.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if (line.starts_with(' ') || line.starts_with('\t'))
            && let Some(last) = out.last_mut()
        {
            last.push_str(&line[1..]);
            continue;
        }
        out.push(line.to_string());
    }
    out
}

/// A property's parameters: (name, value) pairs.
type Params = Vec<(String, String)>;

/// Split `NAME;PARAM=VAL;PARAM2=VAL2:VALUE` into (name, params, value).
fn parse_line(line: &str) -> Option<(String, Params, String)> {
    let colon = find_value_colon(line)?;
    let (head, value) = (&line[..colon], &line[colon + 1..]);
    let mut parts = head.split(';');
    let name = parts.next()?.to_ascii_uppercase();
    let params = parts
        .filter_map(|p| {
            let eq = p.find('=')?;
            Some((p[..eq].to_ascii_uppercase(), p[eq + 1..].trim_matches('"').to_string()))
        })
        .collect();
    Some((name, params, value.to_string()))
}

/// The colon that separates the property head from its value — not one inside a
/// quoted parameter (e.g. a URI param value).
fn find_value_colon(line: &str) -> Option<usize> {
    let mut in_quote = false;
    for (i, c) in line.char_indices() {
        match c {
            '"' => in_quote = !in_quote,
            ':' if !in_quote => return Some(i),
            _ => {}
        }
    }
    None
}

fn param(params: &[(String, String)], key: &str) -> Option<String> {
    params
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(key))
        .map(|(_, v)| v.clone())
}

fn strip_mailto(v: &str) -> String {
    v.trim().strip_prefix("mailto:").unwrap_or(v.trim()).to_string()
}

fn unescape_text(v: &str) -> String {
    v.replace("\\n", "\n")
        .replace("\\N", "\n")
        .replace("\\,", ",")
        .replace("\\;", ";")
        .replace("\\\\", "\\")
}

fn partstat_to_google(p: Option<&str>) -> &'static str {
    match p.map(|s| s.to_ascii_uppercase()).as_deref() {
        Some("ACCEPTED") => "accepted",
        Some("DECLINED") => "declined",
        Some("TENTATIVE") => "tentative",
        _ => "needsAction",
    }
}

// --- time parsing -------------------------------------------------------

fn parse_time(params: &[(String, String)], value: &str) -> Option<IcalTime> {
    let raw = value.trim().to_string();
    let is_date = param(params, "VALUE").map(|v| v.eq_ignore_ascii_case("DATE")) == Some(true)
        || (raw.len() == 8 && !raw.contains('T'));

    if is_date {
        let d = NaiveDate::parse_from_str(&raw, "%Y%m%d").ok()?;
        let dt = d.and_hms_opt(0, 0, 0)?;
        return Some(IcalTime {
            ms: chrono::Utc.from_utc_datetime(&dt).timestamp_millis(),
            all_day: true,
            raw,
        });
    }

    // DATE-TIME: "...Z" is UTC; otherwise resolve against TZID or treat as UTC.
    let (naive, is_utc) = if let Some(stripped) = raw.strip_suffix('Z') {
        (NaiveDateTime::parse_from_str(stripped, "%Y%m%dT%H%M%S").ok()?, true)
    } else {
        (NaiveDateTime::parse_from_str(&raw, "%Y%m%dT%H%M%S").ok()?, false)
    };

    let ms = if is_utc {
        chrono::Utc.from_utc_datetime(&naive).timestamp_millis()
    } else if let Some(tzid) = param(params, "TZID") {
        match tzid.parse::<chrono_tz::Tz>() {
            Ok(tz) => tz
                .from_local_datetime(&naive)
                .single()
                .map(|dt| dt.timestamp_millis())
                .unwrap_or_else(|| chrono::Utc.from_utc_datetime(&naive).timestamp_millis()),
            Err(_) => chrono::Utc.from_utc_datetime(&naive).timestamp_millis(),
        }
    } else {
        // Floating time — best effort as UTC.
        chrono::Utc.from_utc_datetime(&naive).timestamp_millis()
    };
    Some(IcalTime { ms, all_day: false, raw })
}

/// Parse the RRULE + DTSTART lines back into a form the expansion module reads.
/// Exposed so expansion can rebuild an `RRuleSet` string.
pub fn rrule_of(ev: &VEvent) -> Option<&str> {
    ev.rrule.as_deref()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTIMEZONE\r\nTZID:Asia/Hong_Kong\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT\r\nUID:abc-123\r\nSUMMARY:Lunch with Priya\\, and team\r\nLOCATION:Central\r\nDTSTART;TZID=Asia/Hong_Kong:20260610T120000\r\nDTEND;TZID=Asia/Hong_Kong:20260610T130000\r\nSTATUS:CONFIRMED\r\nORGANIZER;CN=Priya:mailto:priya@example.com\r\nATTENDEE;CN=David;PARTSTAT=NEEDS-ACTION:mailto:david@acme.example\r\nLAST-MODIFIED:20260601T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

    /// CONFERENCE (RFC 7986) is what a client turns into a Join button, and it
    /// is a URI value — taken verbatim, never TEXT-unescaped, or a query
    /// string's commas would be mangled.
    #[test]
    fn reads_the_conference_property() {
        let ics = SAMPLE.replace(
            "LOCATION:Central\r\n",
            "LOCATION:Central\r\nCONFERENCE;VALUE=URI;FEATURE=VIDEO:https://us06web.zoom.us/j/1?pwd=a,b\r\n",
        );
        let e = &parse_vevents(&ics)[0];
        assert_eq!(
            e.conference_url.as_deref(),
            Some("https://us06web.zoom.us/j/1?pwd=a,b")
        );
    }

    /// URL only fills a gap: plenty of events use it for a web page, so
    /// CONFERENCE wins wherever both are present.
    #[test]
    fn url_is_the_fallback_and_conference_wins() {
        let only_url = SAMPLE.replace(
            "LOCATION:Central\r\n",
            "LOCATION:Central\r\nURL:https://whereby.com/room\r\n",
        );
        assert_eq!(
            parse_vevents(&only_url)[0].conference_url.as_deref(),
            Some("https://whereby.com/room")
        );

        let both = SAMPLE.replace(
            "LOCATION:Central\r\n",
            "LOCATION:Central\r\nURL:https://example.com/page\r\nCONFERENCE;VALUE=URI:https://whereby.com/room\r\n",
        );
        assert_eq!(
            parse_vevents(&both)[0].conference_url.as_deref(),
            Some("https://whereby.com/room")
        );
    }

    /// Apple writes URL:message:<id> on events created from Mail and
    /// messages://… on those from Messages. Importing those as the conference
    /// link put a bogus meeting on half the iCloud calendar.
    #[test]
    fn apple_mail_urls_are_not_conference_links() {
        for url in [
            "message:%3Cabc@smtp-relay.sendinblue.com%3E?c=1",
            "messages://open?message-guid=BBD49AF8",
            "webcal://example.com/feed.ics",
        ] {
            let ics = SAMPLE.replace(
                "LOCATION:Central\r\n",
                &format!("LOCATION:Central\r\nURL:{url}\r\n"),
            );
            assert_eq!(parse_vevents(&ics)[0].conference_url, None, "should ignore {url}");
        }
        // …but a real web link in URL is still taken.
        let web = SAMPLE.replace(
            "LOCATION:Central\r\n",
            "LOCATION:Central\r\nURL:https://meet.jit.si/Room\r\n",
        );
        assert_eq!(
            parse_vevents(&web)[0].conference_url.as_deref(),
            Some("https://meet.jit.si/Room")
        );
    }

    #[test]
    fn no_conference_property_means_none() {
        assert_eq!(parse_vevents(SAMPLE)[0].conference_url, None);
    }

    /// TRANSP and CLASS read back — and their absence means "busy" and "as the
    /// calendar is set", not "free" and "deliberately public".
    #[test]
    fn parses_transp_and_class() {
        let ics = SAMPLE.replace(
            "STATUS:CONFIRMED\r\n",
            "STATUS:CONFIRMED\r\nTRANSP:TRANSPARENT\r\nCLASS:PRIVATE\r\n",
        );
        let e = &parse_vevents(&ics)[0];
        assert_eq!(e.transparency.as_deref(), Some("TRANSPARENT"));
        assert_eq!(e.class.as_deref(), Some("PRIVATE"));

        let bare = &parse_vevents(SAMPLE)[0];
        assert!(bare.transparency.is_none());
        assert!(bare.class.is_none());
    }

    #[test]
    fn parses_vevent_fields_and_tz() {
        let evs = parse_vevents(SAMPLE);
        assert_eq!(evs.len(), 1);
        let e = &evs[0];
        assert_eq!(e.uid, "abc-123");
        assert_eq!(e.summary.as_deref(), Some("Lunch with Priya, and team"));
        assert_eq!(e.organizer.as_deref(), Some("priya@example.com"));
        assert_eq!(e.attendees.len(), 1);
        assert_eq!(e.attendees[0].email, "david@acme.example");
        assert_eq!(e.attendees[0].partstat.as_deref(), Some("NEEDS-ACTION"));
        // 12:00 HKT = 04:00 UTC
        let expected = chrono::Utc
            .with_ymd_and_hms(2026, 6, 10, 4, 0, 0)
            .unwrap()
            .timestamp_millis();
        assert_eq!(e.start.as_ref().unwrap().ms, expected);
        assert!(!e.start.as_ref().unwrap().all_day);
    }

    #[test]
    fn maps_all_day_and_utc() {
        let ics = "BEGIN:VEVENT\nUID:d1\nSUMMARY:Holiday\nDTSTART;VALUE=DATE:20260714\nDTEND;VALUE=DATE:20260715\nEND:VEVENT\n";
        let e = &parse_vevents(ics)[0];
        assert!(e.start.as_ref().unwrap().all_day);
        let rec = to_record(e, &CalendarId("icloud:x::home".into())).unwrap();
        assert_eq!(rec.uid, "d1");
        assert_eq!(rec.status, EventStatus::Confirmed);

        let utc = "BEGIN:VEVENT\nUID:u1\nDTSTART:20260610T090000Z\nEND:VEVENT\n";
        let e2 = &parse_vevents(utc)[0];
        assert!(!e2.start.as_ref().unwrap().all_day);
        assert_eq!(
            e2.start.as_ref().unwrap().ms,
            chrono::Utc.with_ymd_and_hms(2026, 6, 10, 9, 0, 0).unwrap().timestamp_millis()
        );
    }

    #[test]
    fn sets_partstat_on_self_attendee_only() {
        let ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x\r\nORGANIZER:mailto:boss@x.com\r\nATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:me@x.com\r\nATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:other@x.com\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let out = set_attendee_partstat(ics, "me@x.com", "ACCEPTED");
        assert!(out.contains("ATTENDEE;PARTSTAT=ACCEPTED:mailto:me@x.com"));
        // The other attendee is untouched.
        assert!(out.contains("ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:other@x.com"));
        // Inserts PARTSTAT when absent.
        let no_ps = "BEGIN:VEVENT\r\nATTENDEE:mailto:me@x.com\r\nEND:VEVENT\r\n";
        assert!(set_attendee_partstat(no_ps, "me@x.com", "DECLINED")
            .contains("ATTENDEE;PARTSTAT=DECLINED:mailto:me@x.com"));
    }

    #[test]
    fn resolves_icloud_principal_addresses_via_email_param() {
        // iCloud puts a principal URL in the value and the real email in EMAIL=.
        let ics = "BEGIN:VEVENT\nUID:x\nORGANIZER;CN=David;EMAIL=me@gmail.com;SCHEDULE-STATUS=1.1:/123/principal/\nATTENDEE;CN=Guest;EMAIL=guest@x.com;PARTSTAT=NEEDS-ACTION:/456/principal/\nDTSTART:20260610T090000Z\nEND:VEVENT\n";
        let e = &parse_vevents(ics)[0];
        assert_eq!(e.organizer.as_deref(), Some("me@gmail.com"));
        assert_eq!(e.attendees[0].email, "guest@x.com");
        assert_eq!(e.attendees[0].partstat.as_deref(), Some("NEEDS-ACTION"));
    }

    #[test]
    fn captures_rrule_and_recurrence_id() {
        let ics = "BEGIN:VEVENT\nUID:series\nDTSTART:20260601T090000Z\nRRULE:FREQ=WEEKLY;BYDAY=MO\nEND:VEVENT\nBEGIN:VEVENT\nUID:series\nRECURRENCE-ID:20260608T090000Z\nDTSTART:20260608T100000Z\nEND:VEVENT\n";
        let evs = parse_vevents(ics);
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0].rrule.as_deref(), Some("FREQ=WEEKLY;BYDAY=MO"));
        assert!(evs[0].recurrence_id.is_none());
        assert_eq!(evs[1].recurrence_id.as_ref().unwrap().raw, "20260608T090000Z");
    }
}
