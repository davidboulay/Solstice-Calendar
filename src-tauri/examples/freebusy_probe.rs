//! Does "Find a time" work with the scopes we already have?
//!
//! Read-only probe against the real Google Calendar `freeBusy` endpoint, using
//! the account and refresh token the installed app already stores. It asks three
//! questions and prints the raw answers:
//!
//!   1. Does `freeBusy` accept a token minted from our current scope set
//!      (calendar.events + calendarlist.readonly)?
//!   2. Does it return busy blocks for the signed-in user's own calendar?
//!   3. What comes back for someone else — a colleague in the same Workspace
//!      domain, and an address outside it?
//!
//! It also asks iCloud the same question via CalDAV scheduling (RFC 6638): a
//! VFREEBUSY posted to the schedule outbox. That one only ever asks about the
//! signed-in user's own address — enough to learn whether iCloud answers
//! free/busy at all, without involving anybody else.
//!
//!   cargo run --example freebusy_probe -- other@example.com another@gmail.com
//!
//! Reads the app's real data directory. Nothing is written anywhere; freeBusy is
//! a query (it's a POST only because the item list goes in the body).

use anyhow::{anyhow, Result};
use chrono::{Duration, Utc};
use serde_json::json;
use solstice_lib::engine::credentials::CredentialStore;
use solstice_lib::engine::google::oauth;
use solstice_lib::engine::model::Provider;
use solstice_lib::engine::Engine;

const FREEBUSY_URL: &str = "https://www.googleapis.com/calendar/v3/freeBusy";

#[tokio::main]
async fn main() -> Result<()> {
    // SOLSTICE_PROBE_DIR points this at a scratch directory with its own consent,
    // so a scope being tested doesn't mean disconnecting the real accounts (which
    // would resync everything). Unset, it reads the installed app's data.
    let scratch = std::env::var("SOLSTICE_PROBE_DIR").ok();
    let dir = match &scratch {
        Some(d) => std::path::PathBuf::from(d),
        None => dirs::data_dir()
            .ok_or_else(|| anyhow!("no data dir"))?
            .join("Solstice")
            .join("engine"),
    };
    println!("data dir: {}", dir.display());

    let engine = Engine::open(&dir)?;
    let existing = engine
        .store()
        .accounts()?
        .into_iter()
        .find(|a| a.provider == Provider::Google);
    let account = match (existing, scratch.is_some()) {
        (Some(a), _) => a,
        // Only ever consent into a scratch dir.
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

    // Same exchange the app does: the refresh token goes to the OAuth proxy,
    // which adds the client secret server-side.
    let creds = CredentialStore::open(dir.join("secrets"))?;
    let refresh = creds
        .get(&account.id)?
        .ok_or_else(|| anyhow!("no stored credential for this account"))?;
    let token_body: serde_json::Value = reqwest::Client::new()
        .post("https://n8n.davidboulay.com/webhook/cosmical/google/oauth/token")
        .json(&json!({ "grant_type": "refresh_token", "refresh_token": refresh }))
        .send()
        .await?
        .json()
        .await?;
    let access = token_body["access_token"]
        .as_str()
        .ok_or_else(|| anyhow!("no access token: {token_body}"))?
        .to_string();
    println!("access token: minted ok ({} chars)", access.len());

    let now = Utc::now();
    let mut items: Vec<String> = vec![account.email.clone()];
    items.extend(std::env::args().skip(1));

    for who in &items {
        let body = json!({
            "timeMin": now.to_rfc3339(),
            "timeMax": (now + Duration::days(2)).to_rfc3339(),
            "items": [{ "id": who }],
        });
        let resp = reqwest::Client::new()
            .post(FREEBUSY_URL)
            .bearer_auth(&access)
            .json(&body)
            .send()
            .await?;
        let status = resp.status();
        let text = resp.text().await?;
        println!("\n--- {who} -> HTTP {status} ---\n{text}");
    }

    // Titles: does events.list on someone else's calendar id work? It does
    // wherever they share event details, and 404s where they share free/busy only.
    for who in &items {
        match solstice_lib::engine::google::api::fetch_titled_busy(
            &access,
            who,
            now.timestamp_millis(),
            (now + Duration::days(2)).timestamp_millis(),
        )
        .await
        {
            Ok(Some(slots)) => {
                println!("\n--- titles for {who}: {} events ---", slots.len());
                for slot in slots.iter().take(4) {
                    println!("    {:?}", slot.title);
                }
            }
            Ok(None) => println!("\n--- titles for {who}: not shared (free/busy only) ---"),
            Err(e) => println!("\n--- titles for {who}: failed: {e} ---"),
        }
    }

    probe_icloud(&engine, &dir).await;

    Ok(())
}

/// Does iCloud answer a free/busy query through CalDAV scheduling?
async fn probe_icloud(engine: &Engine, dir: &std::path::Path) {
    let Ok(accounts) = engine.store().accounts() else { return };
    let Some(account) = accounts.into_iter().find(|a| a.provider == Provider::ICloud) else {
        println!("\n--- iCloud: no account connected, skipped ---");
        return;
    };
    let login = account.id.0.strip_prefix("icloud:").unwrap_or(&account.email).to_string();
    let Ok(creds) = CredentialStore::open(dir.join("secrets")) else { return };
    let Ok(Some(app_password)) = creds.get(&account.id) else {
        println!("\n--- iCloud: no stored app password, skipped ---");
        return;
    };

    let client = solstice_lib::engine::caldav::client::CalDavClient::icloud(login, app_password);
    let outbox = match client.schedule_outbox_url().await {
        Ok(u) => u,
        Err(e) => {
            println!("\n--- iCloud: no schedule outbox ({e}) ---");
            return;
        }
    };
    println!("\n--- iCloud outbox: {outbox} ---");

    // iCloud only accepts an ORGANIZER it recognises as this principal, which is
    // the calendar-user-address, not necessarily the login.
    let identity = match client.discover().await {
        Ok(d) => {
            println!("iCloud addresses: {:?}", d.addresses);
            d.identity_email.unwrap_or_else(|| account.email.clone())
        }
        Err(e) => {
            println!("iCloud discover failed ({e}); falling back to the account email");
            account.email.clone()
        }
    };

    let now = Utc::now();
    let stamp = |t: chrono::DateTime<Utc>| t.format("%Y%m%dT%H%M%SZ").to_string();
    // Self only: this asks the server about the signed-in user's own calendar.
    let itip = format!(
        "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Solstice//probe//EN\r\nMETHOD:REQUEST\r\n         BEGIN:VFREEBUSY\r\nUID:solstice-probe-{}\r\nDTSTAMP:{}\r\nDTSTART:{}\r\nDTEND:{}\r\n         ORGANIZER:mailto:{}\r\nATTENDEE;CUTYPE=INDIVIDUAL:mailto:{}\r\nEND:VFREEBUSY\r\nEND:VCALENDAR\r\n",
        stamp(now),
        stamp(now),
        stamp(now),
        stamp(now + Duration::days(2)),
        identity,
        identity,
    );
    match client.post_schedule(&outbox, &itip).await {
        Ok(resp) => println!("iCloud freebusy response:\n{resp}"),
        Err(e) => println!("iCloud freebusy failed: {e}"),
    }
}
