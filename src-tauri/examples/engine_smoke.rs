//! Live smoke test for the modernized Google engine.
//!
//! First run connects a real Google account (opens a consent URL, loopback
//! catches the redirect) and caches it in a scratch dir under /tmp, so later
//! runs reuse it without re-authing.
//!
//!   cargo run --example engine_smoke                  # connect + sync + dump
//!   cargo run --example engine_smoke -- rsvp <id> accepted   # accept an invite
//!
//! Data lives in /tmp/solstice-engine-smoke — never your real Solstice data.

use chrono::{Duration, Utc};
use solstice_lib::engine::google::oauth;
use solstice_lib::engine::model::{CalendarId, Provider};
use solstice_lib::engine::Engine;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let dir = std::env::temp_dir().join("solstice-engine-smoke");
    let engine = Engine::open(&dir)?;
    let args: Vec<String> = std::env::args().collect();

    // Reuse a previously-connected account if present; otherwise connect one.
    let account = match engine
        .store()
        .accounts()?
        .into_iter()
        .find(|a| a.provider == Provider::Google)
    {
        Some(a) => {
            println!("Reusing connected account: {}", a.email);
            a
        }
        None => {
            println!("== Connecting a Google account ==");
            let (account, refresh) = oauth::connect_with(|url| {
                println!("\nOpen this URL in your browser and approve:\n\n{url}\n");
                Ok(())
            })
            .await?;
            println!("Connected: {} ({})", account.display_name, account.email);
            engine.register_connected(&account, &refresh).await?;
            account
        }
    };

    // Optionally connect iCloud (first run only) from env:
    //   ICLOUD_USER=appleid@icloud.com ICLOUD_APP_PASSWORD=xxxx-xxxx-xxxx-xxxx
    if let Ok(user) = std::env::var("ICLOUD_USER") {
        let has_icloud = engine
            .store()
            .accounts()?
            .iter()
            .any(|a| a.provider == Provider::ICloud);
        if has_icloud {
            println!("Reusing connected iCloud account.");
        } else {
            let pw = std::env::var("ICLOUD_APP_PASSWORD").unwrap_or_default();
            println!("\n== Connecting iCloud ({user}) ==");
            match engine.connect_icloud(&user, &pw).await {
                Ok(a) => println!("iCloud connected: {}", a.email),
                Err(e) => println!("iCloud connect failed: {e}"),
            }
        }
    }

    // --- rsvp <event_id> <status> ---------------------------------------
    if args.get(1).map(String::as_str) == Some("rsvp") {
        let event_id = args.get(2).cloned().unwrap_or_default();
        let status = args.get(3).cloned().unwrap_or_else(|| "accepted".into());
        let cals = engine.store().calendars()?;
        // RSVP on the account's primary calendar (remote_id == the address).
        let cal = cals
            .iter()
            .find(|c| c.account_id == account.id && c.remote_id.eq_ignore_ascii_case(&account.email))
            .ok_or_else(|| anyhow::anyhow!("primary calendar not found"))?;
        println!(
            "\nRSVP '{status}' to event {event_id} on '{}' as {}...",
            cal.name, account.email
        );
        engine.rsvp(cal, &event_id, &account.email, &status).await?;
        println!("RSVP sent OK ✅");
        return Ok(());
    }

    // --- default: sync + dump -------------------------------------------
    let cals = engine.store().calendars()?;
    println!("\n== Calendars ({}) ==", cals.len());
    for c in &cals {
        println!("  - {}  (read_only={}, selected={})", c.name, c.read_only, c.selected);
    }

    println!("\n== Syncing (incremental) ==");
    let t0 = Utc::now();
    engine.sync_all(&[]).await?;
    println!("Sync took {} ms", (Utc::now() - t0).num_milliseconds());

    let now = Utc::now();
    let from = (now - Duration::days(30)).timestamp_millis();
    let to = (now + Duration::days(60)).timestamp_millis();
    let ids: Vec<CalendarId> = cals.iter().map(|c| c.id.clone()).collect();
    let events = engine.store().events_in_range(&ids, from, to)?;
    println!("\n== Events in [-30d, +60d]: {} ==", events.len());
    for e in events.iter().take(20) {
        let summary = e.payload.get("summary").and_then(|s| s.as_str()).unwrap_or("(no title)");
        println!("  - {summary}");
    }

    println!("\n== Pending invitations (needsAction) ==");
    let mut pending = 0;
    for e in &events {
        let mine_needs_action = e
            .payload
            .get("attendees")
            .and_then(|a| a.as_array())
            .map(|arr| {
                arr.iter().any(|a| {
                    a.get("email").and_then(|v| v.as_str()).map(|em| em.eq_ignore_ascii_case(&account.email))
                        == Some(true)
                        && a.get("responseStatus").and_then(|v| v.as_str()) == Some("needsAction")
                })
            })
            .unwrap_or(false);
        if mine_needs_action {
            pending += 1;
            let summary = e.payload.get("summary").and_then(|s| s.as_str()).unwrap_or("(no title)");
            let id = e.payload.get("id").and_then(|s| s.as_str()).unwrap_or("?");
            let cal = e.calendar_id.0.rsplit("::").next().unwrap_or("?");
            println!("  - [{cal}] {summary}\n      event_id={id}");
        }
    }
    if pending == 0 {
        println!("  (none)");
    }

    println!("\nSmoke test complete.");
    Ok(())
}
