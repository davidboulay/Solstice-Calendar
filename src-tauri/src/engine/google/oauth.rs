//! Interactive per-account Google connect (PKCE loopback + n8n proxy exchange).
//!
//! Reuses the crate's OAuth primitives (`google_meet::{generate_pkce,
//! exchange_code, access_token}`) and loopback server, but authorizes with the
//! engine's broader `ENGINE_SCOPE` and resolves the account's own email via
//! userinfo. Returns the account identity plus its refresh token so each
//! account is stored — and later synced — under its *own* credential.

use anyhow::{anyhow, Result};
use serde_json::Value;
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt;

use super::ENGINE_SCOPE;
use crate::engine::model::{Account, AccountId, Provider};
use crate::google_meet;

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const USERINFO_URL: &str = "https://www.googleapis.com/oauth2/v3/userinfo";

fn build_auth_url(redirect_uri: &str, state: &str, challenge: &str) -> Result<String> {
    let url = url::Url::parse_with_params(
        AUTH_URL,
        &[
            ("response_type", "code"),
            ("access_type", "offline"),
            ("prompt", "consent"),
            ("client_id", google_meet::CLIENT_ID),
            ("redirect_uri", redirect_uri),
            ("scope", ENGINE_SCOPE),
            ("state", state),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
        ],
    )?;
    Ok(url.to_string())
}

/// Run the browser consent + loopback exchange, opening the consent URL with
/// the app's system opener. Returns the connected account and its refresh
/// token; the caller persists the token and upserts the account + calendars.
pub async fn connect<R: Runtime>(app: &AppHandle<R>) -> Result<(Account, String)> {
    let app = app.clone();
    connect_with(move |url| {
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|e| anyhow!("open browser: {e}"))
    })
    .await
}

/// Core connect flow, decoupled from Tauri: `present` is handed the consent URL
/// (open it in a browser / print it) — so both the app and a headless smoke
/// test drive the same code path.
pub async fn connect_with<F>(present: F) -> Result<(Account, String)>
where
    F: FnOnce(&str) -> Result<()>,
{
    let listener = crate::oauth::server::create_localhost_listener(0)
        .map_err(|e| anyhow!("start callback server: {e}"))?;
    let port = listener.local_addr()?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}");
    let state = format!(
        "{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );

    let pkce = google_meet::generate_pkce();
    let auth_url = build_auth_url(&redirect_uri, &state, &pkce.challenge)?;
    present(&auth_url)?;

    let callback = crate::oauth::server::handle_oauth_callback(listener, port, "Google Calendar")
        .await
        .map_err(|e| anyhow!("oauth callback: {e}"))?;
    if callback.state != state {
        return Err(anyhow!("OAuth state mismatch"));
    }

    let refresh = google_meet::exchange_code(&callback.code, &pkce.verifier, &redirect_uri).await?;
    let access = google_meet::access_token(&refresh).await?;
    let email = fetch_email(&access).await?;

    let account = Account {
        id: AccountId(format!("google:{email}")),
        provider: Provider::Google,
        email: email.clone(),
        display_name: email,
        enabled: true,
    };
    Ok((account, refresh))
}

async fn fetch_email(access_token: &str) -> Result<String> {
    let res = reqwest::Client::new()
        .get(USERINFO_URL)
        .bearer_auth(access_token)
        .send()
        .await?;
    let status = res.status();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(anyhow!("userinfo {status}: {body}"));
    }
    body["email"]
        .as_str()
        .map(String::from)
        .ok_or_else(|| anyhow!("userinfo returned no email"))
}
