//! Microsoft Graph v1.0 client for the sync engine.
//!
//! `calendarView` returns recurring series pre-expanded into per-occurrence
//! instances inside the requested window (like Google's singleEvents=true),
//! so the store's expanded-occurrence model maps directly. All requests ask
//! for UTC (`Prefer: outlook.timezone="UTC"`) so times parse uniformly.

use anyhow::{anyhow, Result};
use serde_json::{json, Value};

use super::GRAPH;
use crate::engine::model::{CalendarId, EventRecord, EventStatus};
use crate::engine::normalize::{norm_response, normalized_payload};

pub struct RemoteCalendar {
    pub remote_id: String,
    pub name: String,
    pub color: Option<String>,
    pub read_only: bool,
    /// Graph's `isDefaultCalendar`: the one this mailbox's invitations land on.
    pub is_primary: bool,
    /// What to ask for to add a Teams link here — see `teams_provider`.
    pub teams_provider: Option<String>,
}

pub struct GraphClient {
    token: String,
    http: reqwest::Client,
}

impl GraphClient {
    pub fn new(access_token: impl Into<String>) -> Self {
        Self {
            token: access_token.into(),
            http: crate::http::client(),
        }
    }

    /// All calendars visible to the account.
    pub async fn list_calendars(&self) -> Result<Vec<RemoteCalendar>> {
        let body = self.get_json(&format!("{GRAPH}/me/calendars?$top=100")).await?;
        let items = body["value"].as_array().cloned().unwrap_or_default();
        for c in &items {
            log::debug!(
                "graph: calendar {:?} allows online meetings {}",
                c["name"].as_str().unwrap_or_default(),
                c["allowedOnlineMeetingProviders"]
            );
        }
        Ok(items
            .iter()
            .map(|c| RemoteCalendar {
                remote_id: c["id"].as_str().unwrap_or_default().to_string(),
                name: c["name"].as_str().unwrap_or_default().to_string(),
                color: c["hexColor"].as_str().filter(|s| !s.is_empty()).map(String::from),
                read_only: !c["canEdit"].as_bool().unwrap_or(true),
                is_primary: c["isDefaultCalendar"].as_bool().unwrap_or(false),
                teams_provider: teams_provider(c),
            })
            .collect())
    }

    /// Every occurrence in [start, end] (ISO-8601 UTC), following pagination.
    pub async fn calendar_view(
        &self,
        cal: &CalendarId,
        remote_id: &str,
        start: &str,
        end: &str,
    ) -> Result<Vec<EventRecord>> {
        let mut url = url::Url::parse_with_params(
            &format!("{GRAPH}/me/calendars/{remote_id}/calendarView"),
            &[("startDateTime", start), ("endDateTime", end), ("$top", "250")],
        )?
        .to_string();
        let mut records = Vec::new();
        loop {
            let body = self.get_json(&url).await?;
            if let Some(items) = body["value"].as_array() {
                // calendarView expands series into occurrences; a master row
                // slipping through would duplicate its first occurrence.
                records.extend(
                    items
                        .iter()
                        .filter(|e| e["type"].as_str() != Some("seriesMaster"))
                        .filter_map(|e| map_event(e, cal)),
                );
            }
            match body["@odata.nextLink"].as_str() {
                Some(next) => url = next.to_string(),
                None => break,
            }
        }
        Ok(records)
    }

    pub async fn get_event(&self, event_id: &str) -> Result<Value> {
        self.get_json(&format!("{GRAPH}/me/events/{event_id}")).await
    }

    /// Insert an event; returns the created Graph event resource.
    pub async fn insert_event(&self, remote_id: &str, body: &Value) -> Result<Value> {
        self.send_json(
            self.http
                .post(format!("{GRAPH}/me/calendars/{remote_id}/events"))
                .json(body),
            "events.insert",
        )
        .await
    }

    /// Patch an event (works on occurrence ids too — Graph turns the patch
    /// into a series exception server-side).
    pub async fn patch_event(&self, event_id: &str, body: &Value) -> Result<Value> {
        self.send_json(
            self.http.patch(format!("{GRAPH}/me/events/{event_id}")).json(body),
            "events.patch",
        )
        .await
    }

    pub async fn delete_event(&self, event_id: &str) -> Result<()> {
        let res = self
            .http
            .delete(format!("{GRAPH}/me/events/{event_id}"))
            .bearer_auth(&self.token)
            .send()
            .await?;
        let status = res.status();
        // 404 = already gone; that's the state we wanted.
        if !status.is_success() && status.as_u16() != 404 {
            let b: Value = res.json().await.unwrap_or(Value::Null);
            return Err(crate::engine::http_error(status, format!("events.delete {status}: {b}")));
        }
        Ok(())
    }

    /// RSVP. Graph has first-class endpoints; `sendResponse` emails the
    /// organizer like the other providers do.
    pub async fn respond(&self, event_id: &str, response: &str) -> Result<()> {
        let action = match response.to_ascii_lowercase().replace(['-', '_'], "").as_str() {
            "accepted" => "accept",
            "declined" => "decline",
            "tentative" => "tentativelyAccept",
            other => return Err(anyhow!("unsupported RSVP response: {other}")),
        };
        let res = self
            .http
            .post(format!("{GRAPH}/me/events/{event_id}/{action}"))
            .bearer_auth(&self.token)
            .json(&json!({ "sendResponse": true }))
            .send()
            .await?;
        let status = res.status();
        if !status.is_success() {
            let b: Value = res.json().await.unwrap_or(Value::Null);
            return Err(crate::engine::http_error(status, format!("events.{action} {status}: {b}")));
        }
        Ok(())
    }

    /// People search for contact autocomplete (relevance-ranked by Graph).
    pub async fn search_people(&self, query: &str) -> Result<Vec<(Option<String>, String)>> {
        let url = url::Url::parse_with_params(
            &format!("{GRAPH}/me/people"),
            &[("$search", query), ("$top", "8")],
        )?;
        let body = self.get_json(url.as_str()).await?;
        let items = body["value"].as_array().cloned().unwrap_or_default();
        Ok(items
            .iter()
            .filter_map(|p| {
                let email = p["scoredEmailAddresses"]
                    .as_array()
                    .and_then(|a| a.first())
                    .and_then(|e| e["address"].as_str())?
                    .to_string();
                let name = p["displayName"].as_str().map(String::from);
                Some((name, email))
            })
            .collect())
    }

    async fn get_json(&self, url: &str) -> Result<Value> {
        let res = self
            .http
            .get(url)
            .bearer_auth(&self.token)
            .header("Prefer", "outlook.timezone=\"UTC\"")
            .send()
            .await?;
        let status = res.status();
        let body: Value = res.json().await.unwrap_or(Value::Null);
        if !status.is_success() {
            return Err(crate::engine::http_error(status, format!("Graph GET {url} {status}: {body}")));
        }
        Ok(body)
    }

    async fn send_json(&self, req: reqwest::RequestBuilder, what: &str) -> Result<Value> {
        let res = req
            .bearer_auth(&self.token)
            .header("Prefer", "outlook.timezone=\"UTC\"")
            .send()
            .await?;
        let status = res.status();
        let body: Value = res.json().await.unwrap_or(Value::Null);
        if !status.is_success() {
            return Err(crate::engine::http_error(status, format!("Graph {what} {status}: {body}")));
        }
        Ok(body)
    }
}

/// Map a Graph event resource into our store record. Occurrences/exceptions
/// key under the series master (uid = seriesMasterId) with their original
/// start as the recurrence id, so the (uid, recurrence_id) keying matches the
/// other providers. The payload keeps the occurrence's own Graph id — that id
/// is what edit/delete/RSVP operate on directly.
pub fn map_event(e: &Value, cal: &CalendarId) -> Option<EventRecord> {
    let id = e["id"].as_str()?.to_string();
    let series_master = e["seriesMasterId"].as_str();
    let uid = series_master
        .or_else(|| e["iCalUId"].as_str())
        .unwrap_or(&id)
        .to_string();
    let recurrence_id = if series_master.is_some() {
        e["originalStart"]
            .as_str()
            .or_else(|| e["start"]["dateTime"].as_str())
            .map(String::from)
    } else {
        None
    };

    let status = if e["isCancelled"].as_bool().unwrap_or(false) {
        EventStatus::Cancelled
    } else if e["showAs"].as_str() == Some("tentative") {
        EventStatus::Tentative
    } else {
        EventStatus::Confirmed
    };

    let all_day = e["isAllDay"].as_bool().unwrap_or(false);
    let conference_url = e["onlineMeeting"]["joinUrl"]
        .as_str()
        .or_else(|| e["onlineMeetingUrl"].as_str())
        .filter(|s| !s.is_empty());
    let organizer = e["organizer"]["emailAddress"]["address"].as_str().map(|addr| {
        json!({
            "name": e["organizer"]["emailAddress"]["name"].as_str(),
            "email": addr,
        })
    });
    let attendees: Vec<Value> = e["attendees"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|a| {
                    let email = a["emailAddress"]["address"].as_str()?;
                    Some(json!({
                        "name": a["emailAddress"]["name"].as_str(),
                        "email": email,
                        "response_status": norm_response(map_graph_response(
                            a["status"]["response"].as_str().unwrap_or("none"),
                        )),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();
    // Graph exposes one pre-start reminder per event.
    let reminders: Vec<i32> = if e["isReminderOn"].as_bool().unwrap_or(false) {
        e["reminderMinutesBeforeStart"]
            .as_i64()
            .map(|m| vec![m as i32])
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    // Graph's showAs has five values; "free" is the only one that leaves you
    // available. workingElsewhere and oof both occupy the slot.
    let busy = e["showAs"].as_str() != Some("free");
    // sensitivity: normal | personal | private | confidential. "normal" is the
    // calendar default; "personal" has no counterpart elsewhere and is closest
    // to private.
    let visibility = match e["sensitivity"].as_str() {
        Some("private") | Some("personal") => Some("private"),
        Some("confidential") => Some("confidential"),
        _ => None,
    };

    Some(EventRecord {
        calendar_id: cal.clone(),
        uid,
        recurrence_id,
        etag: e["@odata.etag"].as_str().map(String::from),
        updated_ms: e["lastModifiedDateTime"].as_str().and_then(parse_graph_ms),
        start_ms: parse_graph_time(&e["start"], all_day),
        end_ms: parse_graph_time(&e["end"], all_day),
        status,
        payload: {
            let mut p = normalized_payload(
                &id,
                series_master,
                e["subject"].as_str(),
                e["bodyPreview"].as_str().filter(|s| !s.is_empty()),
                e["location"]["displayName"].as_str().filter(|s| !s.is_empty()),
                all_day,
                conference_url,
                organizer,
                attendees,
                &reminders,
            );
            p["busy"] = json!(busy);
            if let Some(v) = visibility {
                p["visibility"] = json!(v);
            }
            p
        },
    })
}

/// Graph attendee responses: none | organizer | tentativelyAccepted |
/// accepted | declined | notResponded → our canonical tokens.
fn map_graph_response(s: &str) -> &'static str {
    match s {
        "accepted" | "organizer" => "accepted",
        "declined" => "declined",
        "tentativelyAccepted" => "tentative",
        _ => "needsAction",
    }
}

/// Graph date/time: `{ "dateTime": "2026-06-10T09:00:00.0000000", "timeZone": "UTC" }`.
/// We always request UTC via the Prefer header; all-day events come as
/// midnight-to-midnight UTC datetimes with isAllDay=true.
fn parse_graph_time(v: &Value, _all_day: bool) -> Option<i64> {
    v["dateTime"].as_str().and_then(parse_graph_ms)
}

fn parse_graph_ms(s: &str) -> Option<i64> {
    // Graph timestamps have no offset suffix (they're in the Prefer zone, UTC
    // for us) and up to 7 fractional digits.
    let trimmed = s.trim_end_matches('Z');
    let fmt_frac = "%Y-%m-%dT%H:%M:%S%.f";
    chrono::NaiveDateTime::parse_from_str(trimmed, fmt_frac)
        .ok()
        .map(|dt| chrono::Utc.from_utc_datetime(&dt).timestamp_millis())
}

use chrono::TimeZone;

/// The `onlineMeetingProvider` to request for a Teams link on this calendar,
/// read from its `allowedOnlineMeetingProviders`:
/// - work and school mailboxes list `teamsForBusiness`, and get that;
/// - personal Outlook.com mailboxes list `unknown` (or `teamsForConsumer`).
///   Naming `teamsForBusiness` there makes Graph drop the meeting silently,
///   but `isOnlineMeeting` with no provider gets a teams.live.com link, so
///   these return `PERSONAL_TEAMS`, which `graph_event_body` sends that way;
/// - read-only calendars, and ones listing nothing (birthdays), get None.
pub fn teams_provider(calendar: &Value) -> Option<String> {
    if calendar["canEdit"].as_bool() == Some(false) {
        return None;
    }
    let listed: Vec<&str> = calendar["allowedOnlineMeetingProviders"]
        .as_array()
        .map(|p| p.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    if listed.contains(&"teamsForBusiness") {
        Some("teamsForBusiness".into())
    } else if listed.iter().any(|p| matches!(*p, "unknown" | "teamsForConsumer")) {
        Some(PERSONAL_TEAMS.into())
    } else {
        None
    }
}

/// `teams_provider`'s answer for personal mailboxes: ask for an online
/// meeting without naming a provider.
pub const PERSONAL_TEAMS: &str = "unknown";

/// A Graph `events.patch` body: like `graph_event_body`, but every removable
/// field is sent explicitly so clearing it actually clears it. Graph PATCH is
/// partial-update, so an omitted key means "leave unchanged" — the same trap
/// as Google's events.patch.
pub fn graph_patch_body(
    input: &crate::routes::types::CreateEventInput,
    teams: Option<&str>,
    clear_recurrence: bool,
) -> Option<Value> {
    let mut body = graph_event_body(input, teams)?;
    // null on a seriesMaster turns it back into a single event. Only ever on an
    // explicit request — see google_patch_body for why absence isn't enough.
    if clear_recurrence {
        body["recurrence"] = Value::Null;
    }
    if input.description.as_deref().unwrap_or("").is_empty() {
        body["body"] = json!({ "contentType": "text", "content": "" });
    }
    if input.location.as_deref().unwrap_or("").is_empty() {
        body["location"] = json!({ "displayName": "" });
    }
    if input.attendees.is_empty() {
        body["attendees"] = json!([]);
    }
    if input.reminders.is_empty() {
        body["isReminderOn"] = json!(false);
    }
    if teams.is_none() {
        body["isOnlineMeeting"] = json!(false);
    }
    Some(body)
}

/// Build the Graph event body from our provider-agnostic input. `teams`, the
/// calendar's `teams_provider`, asks Graph to provision a Teams meeting whose
/// join URL maps back into `conference_url`; None asks for none. Returns None when the
/// input carries a recurrence rule Graph's structured recurrence can't
/// express — better to refuse than to silently write a different schedule.
pub fn graph_event_body(
    input: &crate::routes::types::CreateEventInput,
    teams: Option<&str>,
) -> Option<Value> {
    use crate::routes::types::{EventVisibility, RpcEventTime};

    let time = |t: &RpcEventTime| match t {
        RpcEventTime::Date { date } => json!({ "dateTime": format!("{date}T00:00:00"), "timeZone": "UTC" }),
        RpcEventTime::DatetimeUtc { instant } => {
            json!({ "dateTime": instant.trim_end_matches('Z'), "timeZone": "UTC" })
        }
        RpcEventTime::DatetimeFloating { wallclock } => {
            json!({ "dateTime": wallclock, "timeZone": "UTC" })
        }
        RpcEventTime::DatetimeZoned { wallclock, tzid } => {
            json!({ "dateTime": wallclock, "timeZone": tzid })
        }
    };
    let all_day = matches!(input.start, RpcEventTime::Date { .. });

    let mut body = json!({
        "subject": input.summary,
        "start": time(&input.start),
        "end": time(&input.end),
        "isAllDay": all_day,
    });
    if let Some(d) = input.description.as_deref().filter(|s| !s.is_empty()) {
        body["body"] = json!({ "contentType": "text", "content": d });
    }
    if let Some(l) = input.location.as_deref().filter(|s| !s.is_empty()) {
        body["location"] = json!({ "displayName": l });
    }
    if !input.attendees.is_empty() {
        body["attendees"] = Value::Array(
            input
                .attendees
                .iter()
                .map(|a| {
                    json!({
                        "type": "required",
                        "emailAddress": { "address": a.email, "name": a.name },
                    })
                })
                .collect(),
        );
    }
    // Always stated, like the other enumerated fields: Graph patches are partial,
    // so "back to busy" and "back to the calendar default" have to be said.
    body["showAs"] = json!(if input.busy { "busy" } else { "free" });
    body["sensitivity"] = json!(match input.visibility {
        EventVisibility::Default | EventVisibility::Public => "normal",
        EventVisibility::Private => "private",
        EventVisibility::Confidential => "confidential",
    });
    if let Some(mins) = input.reminders.first() {
        body["isReminderOn"] = json!(true);
        body["reminderMinutesBeforeStart"] = json!(mins);
    }
    if let Some(rec) = &input.recurrence {
        body["recurrence"] = rrule_to_graph_recurrence(&rec.rrule, &input.start)?;
    }
    if let Some(provider) = teams {
        body["isOnlineMeeting"] = json!(true);
        if provider != PERSONAL_TEAMS {
            body["onlineMeetingProvider"] = json!(provider);
        }
    }
    Some(body)
}

/// Read a Graph structured recurrence back into an RRULE string (the inverse
/// of `rrule_to_graph_recurrence`, same subset). None when absent/unmappable.
pub fn graph_to_rrule(recurrence: &Value) -> Option<String> {
    let pattern = recurrence.get("pattern")?;
    let interval = pattern["interval"].as_i64().unwrap_or(1);
    let mut parts: Vec<String> = Vec::new();
    match pattern["type"].as_str()? {
        "daily" => parts.push("FREQ=DAILY".into()),
        "weekly" => {
            parts.push("FREQ=WEEKLY".into());
            if let Some(days) = pattern["daysOfWeek"].as_array() {
                let code = |d: &str| -> Option<&'static str> {
                    Some(match d {
                        "monday" => "MO",
                        "tuesday" => "TU",
                        "wednesday" => "WE",
                        "thursday" => "TH",
                        "friday" => "FR",
                        "saturday" => "SA",
                        "sunday" => "SU",
                        _ => return None,
                    })
                };
                let byday: Option<Vec<&str>> =
                    days.iter().map(|d| d.as_str().and_then(code)).collect();
                parts.push(format!("BYDAY={}", byday?.join(",")));
            }
        }
        "absoluteMonthly" => parts.push("FREQ=MONTHLY".into()),
        "absoluteYearly" => parts.push("FREQ=YEARLY".into()),
        _ => return None,
    }
    if interval > 1 {
        parts.push(format!("INTERVAL={interval}"));
    }
    match recurrence["range"]["type"].as_str() {
        Some("endDate") => {
            let d = recurrence["range"]["endDate"].as_str()?;
            parts.push(format!("UNTIL={}T235959Z", d.replace('-', "")));
        }
        Some("numbered") => {
            let n = recurrence["range"]["numberOfOccurrences"].as_i64()?;
            parts.push(format!("COUNT={n}"));
        }
        _ => {}
    }
    Some(parts.join(";"))
}

/// Translate the subset of RRULEs our composer produces (FREQ, INTERVAL,
/// BYDAY, UNTIL, COUNT) into Graph's structured recurrence. Returns None for
/// rules outside that subset — the caller then declines the request instead
/// of silently writing a different schedule.
fn rrule_to_graph_recurrence(
    rrule: &str,
    start: &crate::routes::types::RpcEventTime,
) -> Option<Value> {
    use crate::routes::types::RpcEventTime;

    let start_date = match start {
        RpcEventTime::Date { date } => date.clone(),
        RpcEventTime::DatetimeUtc { instant } => instant.get(..10)?.to_string(),
        RpcEventTime::DatetimeFloating { wallclock }
        | RpcEventTime::DatetimeZoned { wallclock, .. } => wallclock.get(..10)?.to_string(),
    };

    let mut freq = None;
    let mut interval: i64 = 1;
    let mut until: Option<String> = None;
    let mut count: Option<i64> = None;
    let mut byday: Vec<String> = Vec::new();
    for part in rrule.trim().trim_start_matches("RRULE:").split(';') {
        let (k, v) = part.split_once('=')?;
        match k.to_ascii_uppercase().as_str() {
            "FREQ" => freq = Some(v.to_ascii_uppercase()),
            "INTERVAL" => interval = v.parse().ok()?,
            "UNTIL" => until = Some(v.to_string()),
            "COUNT" => count = v.parse().ok(),
            "BYDAY" => byday = v.split(',').map(|d| d.to_string()).collect(),
            _ => return None, // BYMONTHDAY etc. — not representable yet
        }
    }

    let day_name = |d: &str| -> Option<&'static str> {
        Some(match d {
            "MO" => "monday",
            "TU" => "tuesday",
            "WE" => "wednesday",
            "TH" => "thursday",
            "FR" => "friday",
            "SA" => "saturday",
            "SU" => "sunday",
            _ => return None,
        })
    };

    let pattern = match freq?.as_str() {
        "DAILY" => json!({ "type": "daily", "interval": interval }),
        "WEEKLY" => {
            let days: Option<Vec<&str>> = if byday.is_empty() {
                None
            } else {
                byday.iter().map(|d| day_name(d)).collect()
            };
            json!({
                "type": "weekly",
                "interval": interval,
                "daysOfWeek": days?,
            })
        }
        "MONTHLY" if byday.is_empty() => {
            let day: i64 = start_date.get(8..10)?.parse().ok()?;
            json!({ "type": "absoluteMonthly", "interval": interval, "dayOfMonth": day })
        }
        "YEARLY" if byday.is_empty() => {
            let month: i64 = start_date.get(5..7)?.parse().ok()?;
            let day: i64 = start_date.get(8..10)?.parse().ok()?;
            json!({ "type": "absoluteYearly", "interval": interval, "month": month, "dayOfMonth": day })
        }
        _ => return None,
    };

    let range = if let Some(u) = until {
        let end_date = format!("{}-{}-{}", u.get(..4)?, u.get(4..6)?, u.get(6..8)?);
        json!({ "type": "endDate", "startDate": start_date, "endDate": end_date })
    } else if let Some(n) = count {
        json!({ "type": "numbered", "startDate": start_date, "numberOfOccurrences": n })
    } else {
        json!({ "type": "noEnd", "startDate": start_date })
    };

    Some(json!({ "pattern": pattern, "range": range }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cal() -> CalendarId {
        CalendarId("outlook:me::AAA".into())
    }

    #[test]
    fn maps_timed_event() {
        let e = json!({
            "id": "ev1", "iCalUId": "uid-1", "type": "singleInstance",
            "@odata.etag": "W/\"x\"",
            "lastModifiedDateTime": "2026-07-01T10:00:00.1234567",
            "subject": "Standup",
            "start": { "dateTime": "2026-07-10T09:00:00.0000000", "timeZone": "UTC" },
            "end": { "dateTime": "2026-07-10T09:30:00.0000000", "timeZone": "UTC" },
            "organizer": { "emailAddress": { "address": "boss@x.com", "name": "Boss" } },
            "attendees": [
                { "emailAddress": { "address": "me@x.com", "name": "Me" },
                  "status": { "response": "tentativelyAccepted" } }
            ],
            "isReminderOn": true, "reminderMinutesBeforeStart": 10
        });
        let r = map_event(&e, &cal()).unwrap();
        assert_eq!(r.uid, "uid-1");
        assert!(r.recurrence_id.is_none());
        assert_eq!(r.status, EventStatus::Confirmed);
        assert_eq!(r.payload["id"], "ev1");
        assert_eq!(r.payload["summary"], "Standup");
        assert_eq!(r.payload["attendees"][0]["response_status"], "tentative");
        assert_eq!(r.payload["reminders"][0], 10);
        assert_eq!(r.end_ms.unwrap() - r.start_ms.unwrap(), 30 * 60 * 1000);
    }

    #[test]
    fn keys_occurrence_under_series_master() {
        let e = json!({
            "id": "occ1", "iCalUId": "uid-x", "type": "occurrence",
            "seriesMasterId": "master1",
            "originalStart": "2026-07-11T09:00:00Z",
            "subject": "Series",
            "start": { "dateTime": "2026-07-11T09:00:00.0000000", "timeZone": "UTC" },
            "end": { "dateTime": "2026-07-11T10:00:00.0000000", "timeZone": "UTC" }
        });
        let r = map_event(&e, &cal()).unwrap();
        assert_eq!(r.uid, "master1");
        assert_eq!(r.recurrence_id.as_deref(), Some("2026-07-11T09:00:00Z"));
        assert_eq!(r.payload["id"], "occ1");
        assert_eq!(r.payload["recurring_event_id"], "master1");
    }

    #[test]
    fn maps_series_master_as_plain_row() {
        // Masters map (create/get paths need them); the sync path filters
        // them out before mapping so they never land in the store.
        let e = json!({
            "id": "m", "type": "seriesMaster", "iCalUId": "uid-m", "subject": "S",
            "start": { "dateTime": "2026-07-13T09:00:00.0000000" },
            "end": { "dateTime": "2026-07-13T10:00:00.0000000" }
        });
        let r = map_event(&e, &cal()).unwrap();
        assert_eq!(r.uid, "uid-m");
        assert!(r.recurrence_id.is_none());
    }

    #[test]
    fn rrule_roundtrips_through_graph() {
        let rec = rrule_to_graph_recurrence(
            "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10",
            &crate::routes::types::RpcEventTime::Date { date: "2026-07-13".into() },
        )
        .unwrap();
        let rrule = graph_to_rrule(&rec).unwrap();
        assert_eq!(rrule, "FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2;COUNT=10");
    }

    #[test]
    fn cancellation_maps_to_cancelled() {
        let e = json!({
            "id": "c1", "type": "occurrence", "seriesMasterId": "m1",
            "isCancelled": true,
            "start": { "dateTime": "2026-07-12T09:00:00.0000000" },
            "end": { "dateTime": "2026-07-12T10:00:00.0000000" }
        });
        assert_eq!(map_event(&e, &cal()).unwrap().status, EventStatus::Cancelled);
    }

    #[test]
    fn builds_weekly_recurrence() {
        let rec = rrule_to_graph_recurrence(
            "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE",
            &crate::routes::types::RpcEventTime::Date { date: "2026-07-13".into() },
        )
        .unwrap();
        assert_eq!(rec["pattern"]["type"], "weekly");
        assert_eq!(rec["pattern"]["interval"], 2);
        assert_eq!(rec["pattern"]["daysOfWeek"][1], "wednesday");
        assert_eq!(rec["range"]["type"], "noEnd");
        assert_eq!(rec["range"]["startDate"], "2026-07-13");
    }

    #[test]
    fn rejects_unsupported_rrule() {
        assert!(rrule_to_graph_recurrence(
            "RRULE:FREQ=MONTHLY;BYDAY=2TU",
            &crate::routes::types::RpcEventTime::Date { date: "2026-07-13".into() },
        )
        .is_none());
    }

    #[test]
    fn teams_provider_follows_the_mailbox() {
        let p = |v: Value| teams_provider(&v);
        // A work or school mailbox.
        assert_eq!(
            p(json!({ "canEdit": true, "allowedOnlineMeetingProviders": ["teamsForBusiness"] })),
            Some("teamsForBusiness".into())
        );
        // A personal Outlook.com mailbox: no provider named.
        assert_eq!(
            p(json!({ "canEdit": true, "allowedOnlineMeetingProviders": ["unknown"] })),
            Some(PERSONAL_TEAMS.into())
        );
        // Birthdays, read-only calendars, nothing listed.
        assert_eq!(p(json!({ "canEdit": true, "allowedOnlineMeetingProviders": [] })), None);
        assert_eq!(
            p(json!({ "canEdit": false, "allowedOnlineMeetingProviders": ["teamsForBusiness"] })),
            None
        );
        assert_eq!(p(json!({})), None);
    }

    #[test]
    fn personal_teams_names_no_provider() {
        let input: crate::routes::types::CreateEventInput = serde_json::from_value(json!({
            "calendar_slug": "c", "summary": "s",
            "start": { "kind": "date", "date": "2026-12-18" },
            "end": { "kind": "date", "date": "2026-12-19" },
            "recurrence": null, "reminders": [], "attendees": [],
            "description": null, "location": null,
        }))
        .unwrap();
        let personal = graph_event_body(&input, Some(PERSONAL_TEAMS)).unwrap();
        assert_eq!(personal["isOnlineMeeting"], json!(true));
        assert!(personal.get("onlineMeetingProvider").is_none());
        let work = graph_event_body(&input, Some("teamsForBusiness")).unwrap();
        assert_eq!(work["onlineMeetingProvider"], json!("teamsForBusiness"));
        assert!(graph_event_body(&input, None).unwrap().get("isOnlineMeeting").is_none());
    }
}
