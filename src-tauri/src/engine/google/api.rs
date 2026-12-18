//! Google Calendar API v3 client for the engine.
//!
//! Given an access token (minted per account via the existing n8n proxy — see
//! `crate::google_meet::access_token`), this does calendar discovery, *incremental*
//! event sync via `syncToken`, event CRUD, and RSVP as an attendee
//! `responseStatus` patch (never a full-event edit).

use anyhow::{anyhow, Result};
use serde_json::{json, Value};

use crate::engine::model::{CalendarId, EventRecord, EventStatus};

const CAL_V3: &str = "https://www.googleapis.com/calendar/v3";

/// A calendar as returned by `calendarList.list`.
#[derive(Debug, Clone)]
pub struct RemoteCalendar {
    pub remote_id: String,
    pub name: String,
    pub color: Option<String>,
    pub read_only: bool,
    /// accessRole == "owner". A calendar shared with you is "writer"/"reader".
    pub is_owner: bool,
    pub is_primary: bool,
    pub primary: bool,
    /// Minutes-before-start applied to events that use the calendar default.
    pub default_reminders: Vec<i32>,
}

/// One page of an incremental `events.list`. When `next_page_token` is set,
/// keep paging with it; when `next_sync_token` is set, the walk is complete and
/// that token is the cursor for the next sync.
#[derive(Debug, Default)]
pub struct EventPage {
    pub events: Vec<EventRecord>,
    pub next_page_token: Option<String>,
    pub next_sync_token: Option<String>,
}

pub struct GoogleClient {
    token: String,
    http: reqwest::Client,
}

impl GoogleClient {
    pub fn new(access_token: impl Into<String>) -> Self {
        Self {
            token: access_token.into(),
            http: crate::http::client(),
        }
    }

    /// All calendars visible to the account.
    pub async fn list_calendars(&self) -> Result<Vec<RemoteCalendar>> {
        // Follow nextPageToken: the caller prunes calendars missing from this
        // list, so stopping at page 1 would delete every calendar past it.
        let base = format!("{CAL_V3}/users/me/calendarList");
        let mut items: Vec<Value> = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let mut q: Vec<(&str, &str)> = vec![("maxResults", "250")];
            if let Some(pt) = page_token.as_deref() {
                q.push(("pageToken", pt));
            }
            let url = url::Url::parse_with_params(&base, &q)?;
            let body = self.get_json(url.as_str()).await?;
            items.extend(body["items"].as_array().cloned().unwrap_or_default());
            match body["nextPageToken"].as_str() {
                Some(next) if !next.is_empty() && Some(next) != page_token.as_deref() => {
                    page_token = Some(next.to_string());
                }
                _ => break,
            }
        }
        Ok(items
            .iter()
            .map(|c| RemoteCalendar {
                remote_id: c["id"].as_str().unwrap_or_default().to_string(),
                name: c["summaryOverride"]
                    .as_str()
                    .or_else(|| c["summary"].as_str())
                    .unwrap_or_default()
                    .to_string(),
                color: c["backgroundColor"].as_str().map(String::from),
                // "reader"/"freeBusyReader" can't write; "owner"/"writer" can.
                read_only: !matches!(c["accessRole"].as_str(), Some("owner") | Some("writer")),
                is_owner: c["accessRole"].as_str() == Some("owner"),
                is_primary: c["primary"].as_bool().unwrap_or(false),
                primary: c["primary"].as_bool().unwrap_or(false),
                default_reminders: c["defaultReminders"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|r| r["minutes"].as_i64().map(|m| m as i32))
                            .collect()
                    })
                    .unwrap_or_default(),
            })
            .collect())
    }

    /// One page of events. Pass `sync_token` for an incremental delta, or
    /// `time_min`/`time_max` (RFC3339) for the initial full window; pass
    /// `page_token` to continue a multi-page walk.
    pub async fn list_events(
        &self,
        cal: &CalendarId,
        remote_id: &str,
        sync_token: Option<&str>,
        page_token: Option<&str>,
        window: Option<(&str, &str)>,
        default_reminders: &[i32],
    ) -> Result<EventPage> {
        let base = format!("{CAL_V3}/calendars/{}/events", enc(remote_id));
        // singleEvents=true expands recurrences server-side, so each occurrence
        // arrives as its own instance (keyed by uid + originalStartTime) and
        // lands in the right date window — no client-side RRULE engine needed.
        // showDeleted=true so incremental syncs also learn about cancellations.
        // With singleEvents=true the incremental window is fixed at the
        // initial timeMin/timeMax; the periodic full walk (the engine's
        // FULL_RESYNC_INTERVAL_MS) re-slides it.
        let mut q: Vec<(&str, String)> = vec![
            ("showDeleted", "true".into()),
            ("singleEvents", "true".into()),
            ("maxResults", "2500".into()),
        ];
        if let Some(tok) = sync_token {
            q.push(("syncToken", tok.into()));
        } else if let Some((min, max)) = window {
            q.push(("timeMin", min.into()));
            q.push(("timeMax", max.into()));
        }
        if let Some(pt) = page_token {
            q.push(("pageToken", pt.into()));
        }
        let url = url::Url::parse_with_params(&base, &q)?;
        let body = self.get_json(url.as_str()).await?;

        let events = body["items"]
            .as_array()
            .map(|items| {
                items.iter().filter_map(|e| map_event(e, cal, default_reminders)).collect()
            })
            .unwrap_or_default();
        Ok(EventPage {
            events,
            next_page_token: body["nextPageToken"].as_str().map(String::from),
            next_sync_token: body["nextSyncToken"].as_str().map(String::from),
        })
    }

    /// Fetch a single event resource (used to read a recurring master's RRULE
    /// for "edit all"/"this and future").
    pub async fn get_event(&self, remote_id: &str, event_id: &str) -> Result<Value> {
        let url = format!("{CAL_V3}/calendars/{}/events/{}", enc(remote_id), enc(event_id));
        self.get_json(&url).await
    }

    /// Insert an event; returns the created Google event resource.
    pub async fn insert_event(&self, remote_id: &str, body: &Value) -> Result<Value> {
        let url = format!(
            "{CAL_V3}/calendars/{}/events?sendUpdates=all&conferenceDataVersion=1",
            enc(remote_id)
        );
        let res = self
            .http
            .post(&url)
            .bearer_auth(&self.token)
            .json(body)
            .send()
            .await?;
        let status = res.status();
        let b: Value = res.json().await.unwrap_or(Value::Null);
        if !status.is_success() {
            return Err(crate::engine::http_error(status, format!("events.insert {status}: {b}")));
        }
        Ok(b)
    }

    /// Patch an existing event with the given fields; returns the updated resource.
    pub async fn patch_event(&self, remote_id: &str, event_id: &str, body: &Value) -> Result<Value> {
        let url = format!(
            "{CAL_V3}/calendars/{}/events/{}?sendUpdates=all&conferenceDataVersion=1",
            enc(remote_id),
            enc(event_id)
        );
        let res = self
            .http
            .patch(&url)
            .bearer_auth(&self.token)
            .json(body)
            .send()
            .await?;
        let status = res.status();
        let b: Value = res.json().await.unwrap_or(Value::Null);
        if !status.is_success() {
            // Include the request body: Google answers a malformed field with a
            // bare 400 "Required" that names nothing, so without the body a
            // failure is undiagnosable after the fact.
            return Err(crate::engine::http_error(status, format!("events.patch {status}: {b} — request body: {body}")));
        }
        Ok(b)
    }

    /// Delete an event.
    pub async fn delete_event(&self, remote_id: &str, event_id: &str) -> Result<()> {
        let url = format!(
            "{CAL_V3}/calendars/{}/events/{}?sendUpdates=all",
            enc(remote_id),
            enc(event_id)
        );
        let res = self.http.delete(&url).bearer_auth(&self.token).send().await?;
        let status = res.status();
        // 410 Gone = already deleted; treat as success.
        if !status.is_success() && status.as_u16() != 410 {
            let b: Value = res.json().await.unwrap_or(Value::Null);
            return Err(crate::engine::http_error(status, format!("events.delete {status}: {b}")));
        }
        Ok(())
    }

    /// RSVP: patch only the current user's `responseStatus`. This is the whole
    /// invitation fix — no SEQUENCE bump, no organizer-only rejection, and it
    /// runs against *this* account's token so multi-account works.
    pub async fn respond(
        &self,
        remote_id: &str,
        event_id: &str,
        self_email: &str,
        response_status: &str,
    ) -> Result<()> {
        // Read the event, flip our attendee entry, patch it back.
        let get_url = format!("{CAL_V3}/calendars/{}/events/{}", enc(remote_id), enc(event_id));
        let event = self.get_json(&get_url).await?;
        let mut attendees = event["attendees"].as_array().cloned().unwrap_or_default();
        let mut found = false;
        for a in &mut attendees {
            if a["email"].as_str().map(|e| e.eq_ignore_ascii_case(self_email)) == Some(true) {
                a["responseStatus"] = json!(response_status);
                found = true;
            }
        }
        if !found {
            return Err(anyhow!("not an attendee of this event"));
        }
        let res = self
            .http
            .patch(format!("{get_url}?sendUpdates=all"))
            .bearer_auth(&self.token)
            .json(&json!({ "attendees": attendees }))
            .send()
            .await?;
        let status = res.status();
        if !status.is_success() {
            let b: Value = res.json().await.unwrap_or(Value::Null);
            return Err(crate::engine::http_error(status, format!("events.patch {status}: {b}")));
        }
        Ok(())
    }

    async fn get_json(&self, url: &str) -> Result<Value> {
        let res = self
            .http
            .get(url)
            .bearer_auth(&self.token)
            .send()
            .await?;
        let status = res.status();
        let body: Value = res.json().await.unwrap_or(Value::Null);
        if !status.is_success() {
            return Err(crate::engine::http_error(status, format!("Google GET {url} {status}: {body}")));
        }
        Ok(body)
    }
}

fn enc(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

/// Map a Google event resource into our store record. Returns None for entries
/// we can't key (missing id/uid). Cancelled entries map to `Cancelled` status
/// so the sync layer can remove them.
pub fn map_event(e: &Value, cal: &CalendarId, default_reminders: &[i32]) -> Option<EventRecord> {
    let g_status = e["status"].as_str().unwrap_or("confirmed");
    let uid = e["iCalUID"]
        .as_str()
        .or_else(|| e["id"].as_str())?
        .to_string();

    let recurrence_id = e
        .get("originalStartTime")
        .and_then(parse_gtime_str)
        .map(|s| s.to_string());

    let status = match g_status {
        "cancelled" => EventStatus::Cancelled,
        "tentative" => EventStatus::Tentative,
        _ => EventStatus::Confirmed,
    };

    // Normalized payload so the read path is provider-agnostic. Keep the Google
    // event `id` (needed for RSVP/edit) and recurringEventId (series link).
    use crate::engine::normalize::{norm_response, normalized_payload};
    // Effective reminders: explicit overrides win; otherwise the calendar
    // default when the event opts into it (Google's reminders.useDefault).
    let reminders: Vec<i32> = e["reminders"]["overrides"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|r| r["minutes"].as_i64().map(|m| m as i32))
                .collect::<Vec<_>>()
        })
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| {
            if e["reminders"]["useDefault"].as_bool().unwrap_or(false) {
                default_reminders.to_vec()
            } else {
                Vec::new()
            }
        });
    let all_day = e["start"].get("date").is_some();
    // Where a join link can live, in order of authority:
    //  1. hangoutLink — a Meet on this event.
    //  2. conferenceData.entryPoints — a conference added by Google or an
    //     add-on. Prefer the "video" entry point: the list also carries phone
    //     bridges and SIP addresses, and taking the first one handed the UI a
    //     `tel:` number as the meeting link.
    //  3. extendedProperties.private.conference — a link the user pasted in,
    //     which is where our own writer puts it. Read back last, and only when
    //     non-empty (clearing one stores "" rather than a null, which Google
    //     rejects in that map).
    let conference_url = e["hangoutLink"]
        .as_str()
        .or_else(|| {
            let pts = e["conferenceData"]["entryPoints"].as_array()?;
            pts.iter()
                .find(|p| p["entryPointType"].as_str() == Some("video"))
                .or_else(|| pts.first())
                .and_then(|p| p["uri"].as_str())
        })
        .or_else(|| e["extendedProperties"]["private"]["conference"].as_str())
        .filter(|u| !u.is_empty());
    let organizer = e.get("organizer").filter(|o| o.get("email").is_some()).map(|o| {
        serde_json::json!({
            "name": o["displayName"].as_str(),
            "email": o["email"].as_str(),
        })
    });
    let attendees = e["attendees"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|a| {
                    let email = a["email"].as_str()?;
                    Some(serde_json::json!({
                        "name": a["displayName"].as_str(),
                        "email": email,
                        "response_status": norm_response(a["responseStatus"].as_str().unwrap_or("needsAction")),
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    // Google's documented defaults: guests may invite others unless told
    // otherwise, and may not modify the event unless told they can.
    let guests_can_modify = e["guestsCanModify"].as_bool().unwrap_or(false);
    let guests_can_invite_others = e["guestsCanInviteOthers"].as_bool().unwrap_or(true);

    Some(EventRecord {
        calendar_id: cal.clone(),
        uid,
        recurrence_id,
        etag: e["etag"].as_str().map(String::from),
        updated_ms: e["updated"].as_str().and_then(parse_rfc3339_ms),
        start_ms: e.get("start").and_then(parse_gtime_ms),
        end_ms: e.get("end").and_then(parse_gtime_ms),
        status,
        payload: normalized_payload(
            e["id"].as_str().unwrap_or(""),
            e["recurringEventId"].as_str(),
            e["summary"].as_str(),
            e["description"].as_str(),
            e["location"].as_str(),
            all_day,
            conference_url,
            organizer,
            attendees,
            &reminders,
        ),
    })
    .map(|mut rec| {
        rec.payload["guests_can_modify"] = serde_json::json!(guests_can_modify);
        // "transparent" is Google's word for "doesn't make me busy"; anything
        // else (including an absent field) is busy.
        rec.payload["busy"] = serde_json::json!(e["transparency"].as_str() != Some("transparent"));
        // "default" means "as the calendar is set", which is also what an absent
        // visibility means — so it's stored as-is and needs no special case.
        if let Some(v) = e["visibility"].as_str() {
            rec.payload["visibility"] = serde_json::json!(v);
        }
        rec.payload["guests_can_invite_others"] = serde_json::json!(guests_can_invite_others);
        rec
    })
}

/// A Google date/time object is `{ "dateTime": "..." }` (timed) or
/// `{ "date": "YYYY-MM-DD" }` (all-day). Return unix millis (UTC).
fn parse_gtime_ms(v: &Value) -> Option<i64> {
    if let Some(dt) = v["dateTime"].as_str() {
        return parse_rfc3339_ms(dt);
    }
    if let Some(d) = v["date"].as_str() {
        return parse_date_ms(d);
    }
    None
}

/// The raw RFC3339 / date string (used to key an override's recurrence id).
fn parse_gtime_str(v: &Value) -> Option<&str> {
    v["dateTime"].as_str().or_else(|| v["date"].as_str())
}

fn parse_rfc3339_ms(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|dt| dt.timestamp_millis())
}

fn parse_date_ms(s: &str) -> Option<i64> {
    use chrono::TimeZone;
    let d = chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()?;
    let dt = d.and_hms_opt(0, 0, 0)?;
    Some(chrono::Utc.from_utc_datetime(&dt).timestamp_millis())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cal() -> CalendarId {
        CalendarId("google:me::primary".into())
    }

    #[test]
    fn maps_timed_event() {
        let e = json!({
            "id": "abc", "iCalUID": "abc@google.com", "etag": "\"v1\"",
            "status": "confirmed", "updated": "2026-06-01T10:00:00Z",
            "start": { "dateTime": "2026-06-10T09:00:00Z" },
            "end": { "dateTime": "2026-06-10T10:00:00Z" }
        });
        let r = map_event(&e, &cal(), &[]).unwrap();
        assert_eq!(r.uid, "abc@google.com");
        assert_eq!(r.status, EventStatus::Confirmed);
        assert_eq!(r.start_ms, parse_rfc3339_ms("2026-06-10T09:00:00Z"));
        assert!(r.end_ms.unwrap() > r.start_ms.unwrap());
        assert!(r.recurrence_id.is_none());
    }

    #[test]
    fn maps_all_day_event() {
        let e = json!({
            "id": "d1", "iCalUID": "d1@google.com", "status": "confirmed",
            "start": { "date": "2026-06-10" }, "end": { "date": "2026-06-11" }
        });
        let r = map_event(&e, &cal(), &[]).unwrap();
        assert_eq!(r.start_ms, parse_date_ms("2026-06-10"));
        assert_eq!(r.end_ms, parse_date_ms("2026-06-11"));
    }

    #[test]
    fn maps_cancellation_and_override_key() {
        let e = json!({
            "id": "x", "iCalUID": "series@google.com", "status": "cancelled",
            "originalStartTime": { "dateTime": "2026-06-10T09:00:00Z" }
        });
        let r = map_event(&e, &cal(), &[]).unwrap();
        assert_eq!(r.status, EventStatus::Cancelled);
        assert_eq!(r.uid, "series@google.com");
        assert_eq!(r.recurrence_id.as_deref(), Some("2026-06-10T09:00:00Z"));
    }

    /// A link the user pasted round-trips: our writer stores it under
    /// extendedProperties, so the mapper has to read it back — it didn't, and
    /// the link disappeared from the app on the next sync while sitting safely
    /// on Google.
    #[test]
    fn reads_back_a_pasted_conference_link() {
        let e = json!({
            "id": "p1", "iCalUID": "p1@google.com", "status": "confirmed",
            "start": { "dateTime": "2026-06-10T09:00:00Z" },
            "end": { "dateTime": "2026-06-10T10:00:00Z" },
            "extendedProperties": { "private": { "conference": "https://us06web.zoom.us/j/123" } }
        });
        let r = map_event(&e, &cal(), &[]).unwrap();
        assert_eq!(r.payload["conference_url"], "https://us06web.zoom.us/j/123");
    }

    /// Clearing one stores "" (a null is rejected in that map), which must read
    /// back as "no link" rather than as an empty-string link.
    #[test]
    fn cleared_pasted_link_reads_as_none() {
        let e = json!({
            "id": "p2", "iCalUID": "p2@google.com", "status": "confirmed",
            "start": { "dateTime": "2026-06-10T09:00:00Z" },
            "end": { "dateTime": "2026-06-10T10:00:00Z" },
            "extendedProperties": { "private": { "conference": "" } }
        });
        let r = map_event(&e, &cal(), &[]).unwrap();
        assert!(r.payload["conference_url"].is_null());
    }

    /// A real Meet wins over a stale pasted value.
    #[test]
    fn hangout_link_beats_the_pasted_property() {
        let e = json!({
            "id": "p3", "iCalUID": "p3@google.com", "status": "confirmed",
            "start": { "dateTime": "2026-06-10T09:00:00Z" },
            "end": { "dateTime": "2026-06-10T10:00:00Z" },
            "hangoutLink": "https://meet.google.com/abc-defg-hij",
            "extendedProperties": { "private": { "conference": "https://us06web.zoom.us/j/1" } }
        });
        let r = map_event(&e, &cal(), &[]).unwrap();
        assert_eq!(r.payload["conference_url"], "https://meet.google.com/abc-defg-hij");
    }

    /// entryPoints also lists phone bridges; the video one is the meeting link.
    /// Taking the first entry handed the UI a `tel:` number to "join".
    #[test]
    fn prefers_the_video_entry_point() {
        let e = json!({
            "id": "p4", "iCalUID": "p4@google.com", "status": "confirmed",
            "start": { "dateTime": "2026-06-10T09:00:00Z" },
            "end": { "dateTime": "2026-06-10T10:00:00Z" },
            "conferenceData": { "entryPoints": [
                { "entryPointType": "phone", "uri": "tel:+33-1-23-45-67-89" },
                { "entryPointType": "video", "uri": "https://zoom.us/j/999" },
                { "entryPointType": "sip", "uri": "sip:999@zoomcrc.com" }
            ]}
        });
        let r = map_event(&e, &cal(), &[]).unwrap();
        assert_eq!(r.payload["conference_url"], "https://zoom.us/j/999");
    }

    #[test]
    fn rejects_unkeyable() {
        assert!(map_event(&json!({ "status": "confirmed" }), &cal(), &[]).is_none());
    }
}

/// Reading a meeting's Gemini/recording settings from the Google Meet API.
///
/// These live on the Meet *space*, not on the calendar event — the Calendar API
/// carries nothing about them — and a space can be addressed by the meeting code
/// in the event's Meet link.
///
/// Read-only by design, not by omission: `spaces.patch` refuses a space that
/// Google Calendar created with 403 "Permission denied on resource Space" even
/// when the signed-in user organizes the meeting, so there is nothing to write.
const MEET_SPACES_URL: &str = "https://meet.googleapis.com/v2/spaces";

/// What a meeting will do on its own once it starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct MeetArtifacts {
    pub notes: bool,
    pub recording: bool,
    pub transcription: bool,
}

/// The meeting code out of a Meet URL: `meet.google.com/abc-defg-hij` →
/// `abc-defg-hij`. None for anything else, including other providers' links and
/// Meet URLs that carry a lookup alias rather than a code.
pub fn meet_code_from_url(url: &str) -> Option<String> {
    let rest = url.split("meet.google.com/").nth(1)?;
    let code = rest.split(['?', '#', '/']).next()?.trim();
    let parts: Vec<&str> = code.split('-').collect();
    let shaped = parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphabetic()));
    shaped.then(|| code.to_string())
}

/// Fetch a space's artifact settings. `Ok(None)` when the space isn't visible to
/// this account — plenty of meetings are somebody else's, and that is ordinary
/// rather than an error worth surfacing.
pub async fn fetch_meet_artifacts(access_token: &str, code: &str) -> Result<Option<MeetArtifacts>> {
    let res = crate::http::client()
        .get(format!("{MEET_SPACES_URL}/{code}"))
        .bearer_auth(access_token)
        .send()
        .await?;
    if !res.status().is_success() {
        log::debug!("meet space {code}: {} — treating as not visible", res.status());
        return Ok(None);
    }
    let v: serde_json::Value = res.json().await?;
    let cfg = &v["config"]["artifactConfig"];
    // No artifactConfig at all means the space didn't tell us — which is not the
    // same as "nothing is switched on", and must not be reported as such. The
    // caller shows a row only when we positively read the settings.
    if !cfg.is_object() {
        log::debug!("meet space {code}: no artifactConfig in the response");
        return Ok(None);
    }
    let on = |path: &str, key: &str| cfg[path][key].as_str() == Some("ON");
    Ok(Some(MeetArtifacts {
        notes: on("smartNotesConfig", "autoSmartNotesGeneration"),
        recording: on("recordingConfig", "autoRecordingGeneration"),
        transcription: on("transcriptionConfig", "autoTranscriptionGeneration"),
    }))
}

#[cfg(test)]
mod meet_tests {
    use super::meet_code_from_url;

    #[test]
    fn reads_the_code_out_of_a_meet_link() {
        assert_eq!(
            meet_code_from_url("https://meet.google.com/abc-defg-hij").as_deref(),
            Some("abc-defg-hij")
        );
        // Query strings and trailing paths are common on links people paste.
        assert_eq!(
            meet_code_from_url("https://meet.google.com/abc-defg-hij?authuser=0&hs=1").as_deref(),
            Some("abc-defg-hij")
        );
        // Not Meet, and Meet without a code-shaped path.
        assert!(meet_code_from_url("https://us06web.zoom.us/j/123").is_none());
        assert!(meet_code_from_url("https://meet.google.com/lookup/xyz123").is_none());
        assert!(meet_code_from_url("https://meet.google.com/").is_none());
    }
}

/// Free/busy lookup — the data behind "find a time".
///
/// Needs the `calendar.events.freebusy` scope; a token without it is refused
/// outright with ACCESS_TOKEN_SCOPE_INSUFFICIENT.
const FREEBUSY_URL: &str = "https://www.googleapis.com/calendar/v3/freeBusy";

/// One person's answer. `visible: false` is the case that matters most: Google
/// replies **200** for someone whose calendar you can't see, with an empty busy
/// list and an `errors` entry beside it — so code that reads only `busy` would
/// show them as free all day, every day, and suggest a time nobody checked.
#[derive(Debug, Clone, PartialEq)]
pub struct PersonBusy {
    pub email: String,
    pub visible: bool,
    /// Occupied time. A title is present only where the person shares event
    /// details with you — free/busy alone never carries one.
    pub busy: Vec<BusySlot>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BusySlot {
    pub start_ms: i64,
    pub end_ms: i64,
    pub title: Option<String>,
    pub location: Option<String>,
    pub description: Option<String>,
    pub organizer: Option<String>,
    /// Google's own link to the event, for opening it where it can be changed.
    pub html_link: Option<String>,
}

pub async fn fetch_freebusy(
    access_token: &str,
    emails: &[String],
    from_ms: i64,
    to_ms: i64,
) -> Result<Vec<PersonBusy>> {
    use chrono::TimeZone as _;
    let rfc3339 = |ms: i64| {
        chrono::Utc
            .timestamp_millis_opt(ms)
            .single()
            .map(|t| t.to_rfc3339())
            .unwrap_or_default()
    };
    let body = json!({
        "timeMin": rfc3339(from_ms),
        "timeMax": rfc3339(to_ms),
        "items": emails.iter().map(|e| json!({ "id": e })).collect::<Vec<_>>(),
    });
    let res = crate::http::client()
        .post(FREEBUSY_URL)
        .bearer_auth(access_token)
        .json(&body)
        .send()
        .await?;
    if !res.status().is_success() {
        let status = res.status();
        let text = res.text().await.unwrap_or_default();
        return Err(crate::engine::http_error(status, format!("freeBusy {status}: {text}")));
    }
    let v: Value = res.json().await?;
    Ok(parse_freebusy(&v, emails))
}

/// Split out from the request so the shape — including the 200-with-errors case
/// — is unit-tested rather than trusted.
pub fn parse_freebusy(v: &Value, emails: &[String]) -> Vec<PersonBusy> {
    emails
        .iter()
        .map(|email| {
            let entry = &v["calendars"][email];
            // An `errors` entry means "not yours to see", whatever `busy` says.
            let visible = entry.is_object() && !entry["errors"].is_array();
            let busy = entry["busy"]
                .as_array()
                .map(|blocks| {
                    blocks
                        .iter()
                        .filter_map(|b| {
                            Some(BusySlot {
                                start_ms: parse_rfc3339_ms(b["start"].as_str()?)?,
                                end_ms: parse_rfc3339_ms(b["end"].as_str()?)?,
                                title: None,
                                location: None,
                                description: None,
                                organizer: None,
                                html_link: None,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            PersonBusy {
                email: email.clone(),
                visible,
                busy,
            }
        })
        .collect()
}

#[cfg(test)]
mod freebusy_tests {
    use super::*;

    #[test]
    fn reads_blocks_and_marks_the_invisible() {
        // Both halves came back 200 from the live API; the difference is `errors`.
        let v = json!({
            "calendars": {
                "me@acme.example": { "busy": [
                    { "start": "2026-08-14T06:00:00Z", "end": "2026-08-14T07:30:00Z" }
                ]},
                "outsider@gmail.com": {
                    "errors": [{ "domain": "global", "reason": "notFound" }],
                    "busy": []
                }
            }
        });
        let emails = vec!["me@acme.example".to_string(), "outsider@gmail.com".to_string()];
        let got = parse_freebusy(&v, &emails);

        assert!(got[0].visible);
        assert_eq!(got[0].busy.len(), 1);
        assert_eq!(got[0].busy[0].start_ms, 1786687200000); // 2026-08-14T06:00:00Z
        // Free/busy carries no titles; only events.list does.
        assert!(got[0].busy[0].title.is_none());

        // The trap: empty busy + errors must never read as "free all day".
        assert!(!got[1].visible);
        assert!(got[1].busy.is_empty());
    }

    #[test]
    fn a_missing_entry_is_not_visible() {
        // Google omitting someone entirely is also "we don't know", not "free".
        let got = parse_freebusy(&json!({ "calendars": {} }), &["who@x.com".to_string()]);
        assert!(!got[0].visible);
    }
}

/// A colleague's events *with titles*, when they share details with you.
///
/// `freeBusy` never carries a title — by design, it's the "when am I taken"
/// endpoint. But `events.list` on someone else's calendar id succeeds whenever
/// they've shared event details with you (a Workspace domain often does within
/// the organisation), and that response has summaries in it.
///
/// `Ok(None)` means the calendar refused us: they share free/busy only, or not at
/// all. That isn't an error — it's the normal case for most people — so the
/// caller keeps the untitled blocks free/busy already gave it.
pub async fn fetch_titled_busy(
    access_token: &str,
    email: &str,
    from_ms: i64,
    to_ms: i64,
) -> Result<Option<Vec<BusySlot>>> {
    use chrono::TimeZone as _;
    let rfc3339 = |ms: i64| {
        chrono::Utc
            .timestamp_millis_opt(ms)
            .single()
            .map(|t| t.to_rfc3339())
            .unwrap_or_default()
    };
    let url = url::Url::parse_with_params(
        &format!("{CAL_V3}/calendars/{}/events", enc(email)),
        &[
            ("singleEvents", "true".to_string()),
            ("orderBy", "startTime".to_string()),
            ("maxResults", "250".to_string()),
            ("timeMin", rfc3339(from_ms)),
            ("timeMax", rfc3339(to_ms)),
            // Only what a strip needs. Asking for less also means a calendar
            // shared as "free/busy only" can't leak anything through a field we
            // didn't intend to read.
            // Only what a read-only detail view shows. Asking for named fields
            // also means a calendar shared as free/busy-only can't leak through
            // something we didn't intend to read.
            (
                "fields",
                "items(start,end,summary,location,description,organizer(email,displayName),\
                 htmlLink,transparency,status,eventType)"
                    .to_string(),
            ),
        ],
    )?;

    let res = crate::http::client()
        .get(url.as_str())
        .bearer_auth(access_token)
        .send()
        .await?;
    if !res.status().is_success() {
        log::debug!("titles for {email}: {} — free/busy only", res.status());
        return Ok(None);
    }
    let body: Value = res.json().await?;
    let slots = body["items"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter(|e| e["status"].as_str() != Some("cancelled"))
                // "transparent" events don't occupy time, so they don't belong on
                // a busy strip — this is what free/busy leaves out too.
                .filter(|e| e["transparency"].as_str() != Some("transparent"))
                .filter_map(|e| {
                    let start = event_time_ms(&e["start"])?;
                    let end = event_time_ms(&e["end"])?;
                    Some(BusySlot {
                        start_ms: start,
                        end_ms: end,
                        title: e["summary"].as_str().map(str::to_string),
                        location: str_nonempty(&e["location"]),
                        description: str_nonempty(&e["description"]),
                        organizer: e["organizer"]["displayName"]
                            .as_str()
                            .or_else(|| e["organizer"]["email"].as_str())
                            .map(str::to_string),
                        html_link: str_nonempty(&e["htmlLink"]),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    Ok(Some(slots))
}

/// A Google event start/end, which is either a dateTime or an all-day date.
fn event_time_ms(v: &Value) -> Option<i64> {
    if let Some(dt) = v["dateTime"].as_str() {
        return parse_rfc3339_ms(dt);
    }
    let date = v["date"].as_str()?;
    parse_rfc3339_ms(&format!("{date}T00:00:00Z"))
}

fn str_nonempty(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.trim().is_empty()).map(str::to_string)
}
