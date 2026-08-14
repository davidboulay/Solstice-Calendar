//! Did busy/free and visibility actually reach the provider?
//!
//! Reads back the raw fields for events whose title matches, straight from
//! Google and iCloud — not from our own store, which would just be showing our
//! own parse back to us:
//!
//!   Google: transparency (opaque/transparent), visibility (default/public/…)
//!   iCloud: TRANSP (OPAQUE/TRANSPARENT), CLASS (PUBLIC/PRIVATE/…)
//!
//!   cargo run --example event_fields_probe            # matches "Test busy"
//!   cargo run --example event_fields_probe -- "Lunch"
//!
//! With `--set free-private` it also *writes*: it puts the matched events through
//! the app's own update path with busy=false and visibility=private, then reads
//! them back. Only a non-default value proves anything — Google omits
//! `transparency` and `visibility` from a response when they're at their
//! defaults, so a Busy/Default event reads back as silence either way.
//!
//! Guest-free test events only: the update goes out exactly as the app sends it.

use anyhow::{anyhow, Result};
use chrono::{Duration, Utc};
use serde_json::json;
use solstice_lib::engine::caldav::client::CalDavClient;
use solstice_lib::engine::credentials::CredentialStore;
use solstice_lib::engine::model::Provider;
use solstice_lib::engine::Engine;

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let set_free_private = args.iter().any(|a| a == "free-private");
    let needle = args
        .iter()
        .find(|a| !a.starts_with("--") && *a != "free-private")
        .cloned()
        .unwrap_or_else(|| "Test busy".into());
    let dir = dirs::data_dir()
        .ok_or_else(|| anyhow!("no data dir"))?
        .join("Solstice")
        .join("engine");
    let engine = Engine::open(&dir)?;
    let creds = CredentialStore::open(dir.join("secrets"))?;

    let accounts = engine.store().accounts()?;
    let calendars = engine.store().calendars()?;
    let ids: Vec<_> = calendars.iter().map(|c| c.id.clone()).collect();
    let now = Utc::now().timestamp_millis();
    let events = engine.store().events_in_range(
        &ids,
        now - Duration::days(7).num_milliseconds(),
        now + Duration::days(30).num_milliseconds(),
    )?;

    let matches: Vec<_> = events
        .iter()
        .filter(|e| {
            e.payload["summary"]
                .as_str()
                .map(|s| s.to_lowercase().contains(&needle.to_lowercase()))
                .unwrap_or(false)
        })
        .collect();
    if matches.is_empty() {
        return Err(anyhow!("no event matching {needle:?} in the store"));
    }

    for rec in matches {
        let Some(cal) = calendars.iter().find(|c| c.id == rec.calendar_id) else {
            continue;
        };
        let Some(account) = accounts.iter().find(|a| a.id == cal.account_id) else {
            continue;
        };
        let title = rec.payload["summary"].as_str().unwrap_or("(untitled)");
        if set_free_private {
            if let Err(e) = set_free_and_private(&engine, rec, cal).await {
                println!("    update failed: {e}");
            } else {
                println!("    updated through the app's own write path");
            }
        }
        let id = rec.payload["id"].as_str().unwrap_or(&rec.uid);
        println!("\n=== {title} — {} ({:?}) ===", cal.name, account.provider);
        println!("    our parse: busy={} visibility={}", rec.payload["busy"], rec.payload["visibility"]);

        match account.provider {
            Provider::Google => {
                let refresh = creds
                    .get(&account.id)?
                    .ok_or_else(|| anyhow!("no credential"))?;
                let token: serde_json::Value = reqwest::Client::new()
                    .post("https://n8n.davidboulay.com/webhook/cosmical/google/oauth/token")
                    .json(&json!({ "grant_type": "refresh_token", "refresh_token": refresh }))
                    .send()
                    .await?
                    .json()
                    .await?;
                let access = token["access_token"].as_str().unwrap_or_default();
                // The bare event id: our ids carry a "__recurrence" suffix that
                // Google doesn't know about.
                let event_id = id.split("__").next().unwrap_or(id);
                let base = format!(
                    "https://www.googleapis.com/calendar/v3/calendars/{}/events/{}",
                    url::form_urlencoded::byte_serialize(cal.remote_id.as_bytes()).collect::<String>(),
                    url::form_urlencoded::byte_serialize(event_id.as_bytes()).collect::<String>(),
                );
                let url = url::Url::parse_with_params(
                    &base,
                    &[("fields", "summary,transparency,visibility")],
                )?;
                let body: serde_json::Value = reqwest::Client::new()
                    .get(url.as_str())
                    .bearer_auth(access)
                    .send()
                    .await?
                    .json()
                    .await?;
                println!("    google:    {body}");
            }
            Provider::ICloud => {
                let login = account
                    .id
                    .0
                    .strip_prefix("icloud:")
                    .unwrap_or(&account.email)
                    .to_string();
                let password = creds
                    .get(&account.id)?
                    .ok_or_else(|| anyhow!("no app password"))?;
                let client = CalDavClient::icloud(login, password);
                match client.get_ics(&cal.remote_id, &rec.uid).await {
                    Ok((ics, _etag)) => {
                        for line in ics.lines().filter(|l| {
                            let u = l.to_ascii_uppercase();
                            u.starts_with("TRANSP") || u.starts_with("CLASS")
                        }) {
                            println!("    icloud:    {}", line.trim());
                        }
                        if !ics.to_ascii_uppercase().contains("TRANSP") {
                            println!("    icloud:    (no TRANSP line — reads as OPAQUE/busy)");
                        }
                        if !ics.to_ascii_uppercase().contains("CLASS") {
                            println!("    icloud:    (no CLASS line — calendar default)");
                        }
                    }
                    Err(e) => println!("    icloud:    fetch failed: {e}"),
                }
            }
            _ => println!("    (provider has nothing to read back)"),
        }
    }
    Ok(())
}

/// Put an event through the real update path with busy=false, visibility=private.
///
/// Deliberately the app's own `update_event`, not a hand-built request: the point
/// is to test the body builders that ship, including the patch semantics that
/// have to state a value to change it.
async fn set_free_and_private(
    engine: &Engine,
    rec: &solstice_lib::engine::model::EventRecord,
    cal: &solstice_lib::engine::model::Calendar,
) -> Result<()> {
    use solstice_lib::engine::normalize::to_rpc_event;
    use solstice_lib::routes::types::{EventVisibility, UpdateEventInput};

    let ev = to_rpc_event(rec, &cal.id.0);
    engine
        .update_event(UpdateEventInput {
            id: ev.id,
            calendar_slug: cal.id.0.clone(),
            new_calendar_slug: None,
            summary: ev.summary,
            description: ev.description,
            location: ev.location,
            start: ev.start,
            end: ev.end,
            recurrence: None,
            clear_recurrence: false,
            clear_conference: false,
            reminders: ev.reminders,
            attendees: ev.attendees,
            conference_url: ev.conference_url,
            create_google_meet: false,
            create_teams_meeting: false,
            busy: false,
            visibility: EventVisibility::Private,
        })
        .await
}
