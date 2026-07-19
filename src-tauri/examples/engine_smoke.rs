//! Live smoke test for the modernized Google engine — connect a real account,
//! sync incrementally, and dump what landed in the store. Proves the pipeline
//! end-to-end without touching the app.
//!
//! Run:  cargo run --example engine_smoke
//!
//! It prints a Google consent URL — open it in your browser, approve, and the
//! loopback catches the redirect. Data goes to a scratch dir under /tmp, so it
//! never touches your real CosmiCal data.

use chrono::{Duration, Utc};
use rencal_lib::engine::google::oauth;
use rencal_lib::engine::model::CalendarId;
use rencal_lib::engine::Engine;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let dir = std::env::temp_dir().join("cosmical-engine-smoke");
    let _ = std::fs::remove_dir_all(&dir);
    println!("Scratch store: {}", dir.display());
    let engine = Engine::open(&dir)?;

    println!("\n== Connecting a Google account ==");
    let (account, refresh) = oauth::connect_with(|url| {
        println!("\nOpen this URL in your browser and approve:\n\n{url}\n");
        Ok(())
    })
    .await?;
    println!("Connected: {} ({})", account.display_name, account.email);
    engine.register_connected(&account, &refresh).await?;

    let cals = engine.store().calendars()?;
    println!("\n== Calendars ({}) ==", cals.len());
    for c in &cals {
        println!("  - {}  (read_only={}, selected={})", c.name, c.read_only, c.selected);
    }

    println!("\n== Syncing (incremental) ==");
    let t0 = Utc::now();
    engine.sync_all().await?;
    println!("Sync took {} ms", (Utc::now() - t0).num_milliseconds());

    let now = Utc::now();
    let from = (now - Duration::days(30)).timestamp_millis();
    let to = (now + Duration::days(60)).timestamp_millis();
    let ids: Vec<CalendarId> = cals.iter().map(|c| c.id.clone()).collect();
    let events = engine.store().events_in_range(&ids, from, to)?;
    println!("\n== Events in [-30d, +60d]: {} ==", events.len());
    for e in events.iter().take(20) {
        let summary = e
            .payload
            .get("summary")
            .and_then(|s| s.as_str())
            .unwrap_or("(no title)");
        println!("  - {summary}");
    }

    // Pending invitations = events where our own attendee entry is
    // needsAction. This is exactly what RSVP acts on; listing them (read-only)
    // lets us target one for a controlled accept test next.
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
