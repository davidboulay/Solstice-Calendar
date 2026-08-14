//! Can we see — and change — whether Gemini takes notes for a meeting?
//!
//! The Calendar API has no such field (checked: nothing on the Events resource,
//! nothing in conferenceData). It lives on the Meet *space*, as
//! `config.artifactConfig.smartNotesConfig.autoSmartNotesGeneration`, and a
//! space can be addressed by the meeting code we already have in the event's
//! Meet link.
//!
//! The question the docs don't answer: our Meet links are minted by the
//! Calendar API, not created by this app, so `meetings.space.created` doesn't
//! cover them. Everything rests on whether `meetings.space.settings` can read
//! and patch a Calendar-created space that the signed-in user organizes.
//!
//!   SOLSTICE_PROBE_DIR=/tmp/probe cargo run --example meet_space_probe
//!   SOLSTICE_PROBE_DIR=/tmp/probe cargo run --example meet_space_probe -- abc-defg-hij
//!
//! Read-only by default: it only ever GETs. Pass `--patch` to also try turning
//! note-taking on for the space, which is the half that actually answers the
//! ownership question — do that on a meeting of your own with no guests.

use anyhow::{anyhow, Result};
use chrono::{Duration, TimeZone, Utc};
use serde_json::json;
use solstice_lib::engine::credentials::CredentialStore;
use solstice_lib::engine::google::oauth;
use solstice_lib::engine::model::Provider;
use solstice_lib::engine::Engine;

const MEET_API: &str = "https://meet.googleapis.com/v2/spaces";

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let want_patch = args.iter().any(|a| a == "--patch");
    let want_all = args.iter().any(|a| a == "--all");
    let explicit_code = args.iter().find(|a| !a.starts_with("--")).cloned();

    // A scratch directory gets its own consent, so testing a new scope never
    // means disconnecting the real accounts.
    let scratch = std::env::var("SOLSTICE_PROBE_DIR").ok();
    let dir = match &scratch {
        Some(d) => std::path::PathBuf::from(d),
        None => dirs::data_dir()
            .ok_or_else(|| anyhow!("no data dir"))?
            .join("Solstice")
            .join("engine"),
    };
    let engine = Engine::open(&dir)?;

    let existing = engine
        .store()
        .accounts()?
        .into_iter()
        .find(|a| a.provider == Provider::Google);
    let account = match (existing, scratch.is_some()) {
        (Some(a), _) => a,
        (None, true) => {
            println!("\n== Approve this in your browser ==\n");
            let (account, refresh) = oauth::connect_with(|url| {
                println!("{url}\n");
                Ok(())
            })
            .await?;
            engine.register_connected(&account, &refresh).await?;
            account
        }
        (None, false) => return Err(anyhow!("no Google account connected")),
    };
    println!("account: {}", account.email);

    let creds = CredentialStore::open(dir.join("secrets"))?;
    let refresh = creds
        .get(&account.id)?
        .ok_or_else(|| anyhow!("no stored credential"))?;
    let token: serde_json::Value = reqwest::Client::new()
        .post("https://n8n.davidboulay.com/webhook/cosmical/google/oauth/token")
        .json(&json!({ "grant_type": "refresh_token", "refresh_token": refresh }))
        .send()
        .await?
        .json()
        .await?;
    let access = token["access_token"]
        .as_str()
        .ok_or_else(|| anyhow!("no access token: {token}"))?
        .to_string();

    // Every upcoming Meet event at once: the question is which spaces report a
    // config and which don't, and one event can't show a pattern.
    if want_all {
        let http = reqwest::Client::new();
        for (title, when, code, organizer) in find_events(&engine) {
            let body: serde_json::Value = http
                .get(format!("{MEET_API}/{code}"))
                .bearer_auth(&access)
                .send()
                .await?
                .json()
                .await?;
            let cfg = &body["config"]["artifactConfig"];
            println!(
                "{:<38} {:<20} organizer={:<28} config={} notes={}",
                truncate(&title, 36),
                when,
                truncate(&organizer, 26),
                if body["config"].is_object() { "yes" } else { "NO " },
                cfg["smartNotesConfig"]["autoSmartNotesGeneration"]
                    .as_str()
                    .unwrap_or("-")
            );
        }
        return Ok(());
    }

    // A bare argument is either a meeting code or a bit of an event's title —
    // "vaa-yshh-the" or "test gemini". Codes have a fixed shape, so they tell
    // themselves apart.
    let code = match explicit_code.as_deref().and_then(meeting_code_of) {
        Some(c) => c,
        None => {
            let (title, when, code) = find_event(&engine, explicit_code.as_deref())
                .ok_or_else(|| anyhow!("no upcoming event with a Meet link matches that"))?;
            println!("event: {title} — {when}");
            code
        }
    };
    println!("meeting code: {code}");



    let http = reqwest::Client::new();
    let url = format!("{MEET_API}/{code}");
    let resp = http.get(&url).bearer_auth(&access).send().await?;
    let status = resp.status();
    println!("\n--- GET {url} -> {status} ---\n{}", resp.text().await?);

    if want_patch {
        // The half the docs don't answer: may we change a space this app didn't
        // create? Only a real change proves it — patching ON over ON could pass
        // without touching anything. So flip to the opposite, prove it moved,
        // then put it back exactly as found.
        let before = read_notes(&http, &access, &code).await?;
        let flipped = if before == "ON" { "OFF" } else { "ON" };
        println!("\nnotes are {before}; setting {flipped}");

        let status = set_notes(&http, &access, &code, flipped).await?;
        println!("PATCH -> {status}");
        let after = read_notes(&http, &access, &code).await?;
        println!("now reads: {after}  ({})", if after == flipped { "changed" } else { "UNCHANGED" });

        let status = set_notes(&http, &access, &code, &before).await?;
        let restored = read_notes(&http, &access, &code).await?;
        println!("restore PATCH -> {status}; now reads: {restored} (was {before})");
    }

    Ok(())
}

async fn read_notes(http: &reqwest::Client, access: &str, code: &str) -> Result<String> {
    let body: serde_json::Value = http
        .get(format!("{MEET_API}/{code}"))
        .bearer_auth(access)
        .send()
        .await?
        .json()
        .await?;
    Ok(body["config"]["artifactConfig"]["smartNotesConfig"]["autoSmartNotesGeneration"]
        .as_str()
        .unwrap_or("(absent)")
        .to_string())
}

async fn set_notes(
    http: &reqwest::Client,
    access: &str,
    code: &str,
    value: &str,
) -> Result<reqwest::StatusCode> {
    let resp = http
        .patch(format!(
            "{MEET_API}/{code}?updateMask=config.artifactConfig.smartNotesConfig"
        ))
        .bearer_auth(access)
        .json(&json!({
            "config": { "artifactConfig": { "smartNotesConfig": {
                "autoSmartNotesGeneration": value
            } } }
        }))
        .send()
        .await?;
    let status = resp.status();
    if !status.is_success() {
        println!("  body: {}", resp.text().await.unwrap_or_default());
    }
    Ok(status)
}

/// An upcoming event with a Meet link: the first whose title contains `needle`
/// (case-insensitive), or simply the first one when no needle is given.
fn find_event(engine: &Engine, needle: Option<&str>) -> Option<(String, String, String)> {
    let cals: Vec<_> = engine.store().calendars().ok()?.into_iter().map(|c| c.id).collect();
    let now = Utc::now().timestamp_millis();
    let events = engine
        .store()
        .events_in_range(&cals, now, now + Duration::days(30).num_milliseconds())
        .ok()?;
    let needle = needle.map(str::to_lowercase);
    events.iter().find_map(|e| {
        let title = e.payload.get("summary")?.as_str()?;
        if let Some(n) = &needle {
            if !title.to_lowercase().contains(n.as_str()) {
                return None;
            }
        }
        let code = meeting_code_of(e.payload.get("conference_url")?.as_str()?)?;
        let when = e
            .start_ms
            .and_then(|ms| Utc.timestamp_millis_opt(ms).single())
            .map(|t| t.format("%a %e %b %H:%M UTC").to_string())
            .unwrap_or_default();
        Some((title.to_string(), when, code))
    })
}

/// "https://meet.google.com/abc-defg-hij?authuser=0" → "abc-defg-hij".
fn meeting_code_of(url: &str) -> Option<String> {
    let rest = url.split("meet.google.com/").nth(1)?;
    let code = rest.split(['?', '#', '/']).next()?.trim();
    // Meet codes are three letter groups; anything else is a lookup alias we
    // shouldn't send.
    let parts: Vec<&str> = code.split('-').collect();
    if parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphabetic())) {
        Some(code.to_string())
    } else {
        None
    }
}

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        s.chars().take(n - 1).collect::<String>() + "…"
    }
}

/// Every upcoming event with a Meet link: title, when, code, organizer.
fn find_events(engine: &Engine) -> Vec<(String, String, String, String)> {
    let Ok(cals) = engine.store().calendars() else {
        return Vec::new();
    };
    let ids: Vec<_> = cals.into_iter().map(|c| c.id).collect();
    let now = Utc::now().timestamp_millis();
    let Ok(events) = engine
        .store()
        .events_in_range(&ids, now, now + Duration::days(21).num_milliseconds())
    else {
        return Vec::new();
    };
    let mut seen = std::collections::HashSet::new();
    events
        .iter()
        .filter_map(|e| {
            let code = meeting_code_of(e.payload.get("conference_url")?.as_str()?)?;
            if !seen.insert(code.clone()) {
                return None;
            }
            let when = e
                .start_ms
                .and_then(|ms| Utc.timestamp_millis_opt(ms).single())
                .map(|t| t.format("%a %e %b %H:%M").to_string())
                .unwrap_or_default();
            Some((
                e.payload.get("summary")?.as_str()?.to_string(),
                when,
                code,
                e.payload["organizer"]["email"].as_str().unwrap_or("-").to_string(),
            ))
        })
        .collect()
}
