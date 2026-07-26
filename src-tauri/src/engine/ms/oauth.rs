//! Interactive per-account Microsoft connect (PKCE loopback, no proxy).
//!
//! Mirrors `engine::google::oauth`: browser consent → loopback callback →
//! code exchange. Microsoft rotates refresh tokens on every refresh, so
//! `refresh_tokens` returns the new refresh token for the caller to persist.

use anyhow::{anyhow, Result};
use serde_json::Value;
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt;

use super::{AUTH_URL, GRAPH, MS_CLIENT_ID, MS_SCOPE, TOKEN_URL};
use crate::engine::model::{Account, AccountId, Provider};
use crate::google_meet;

fn build_auth_url(redirect_uri: &str, state: &str, challenge: &str) -> Result<String> {
    let url = url::Url::parse_with_params(
        AUTH_URL,
        &[
            ("response_type", "code"),
            ("response_mode", "query"),
            ("prompt", "select_account"),
            ("client_id", MS_CLIENT_ID),
            ("redirect_uri", redirect_uri),
            ("scope", MS_SCOPE),
            ("state", state),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
        ],
    )?;
    Ok(url.to_string())
}

/// Run the browser consent + loopback exchange. Returns the connected account
/// and its refresh token; the caller persists both.
pub async fn connect<R: Runtime>(app: &AppHandle<R>) -> Result<(Account, String)> {
    if MS_CLIENT_ID.is_empty() {
        return Err(anyhow!(
            "Microsoft sign-in isn't configured in this build (SOLSTICE_MS_CLIENT_ID is unset)"
        ));
    }
    let listener = crate::oauth::server::create_localhost_listener(0)
        .map_err(|e| anyhow!("start callback server: {e}"))?;
    let port = listener.local_addr()?.port();
    // Microsoft loopback redirects must use http://localhost (127.0.0.1 is
    // rejected for personal accounts).
    let redirect_uri = format!("http://localhost:{port}");
    let state = format!(
        "{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );

    let pkce = google_meet::generate_pkce();
    let auth_url = build_auth_url(&redirect_uri, &state, &pkce.challenge)?;
    app.opener()
        .open_url(&auth_url, None::<&str>)
        .map_err(|e| anyhow!("open browser: {e}"))?;

    let callback = crate::oauth::server::handle_oauth_callback(listener, port, "Microsoft Outlook")
        .await
        .map_err(|e| anyhow!("oauth callback: {e}"))?;
    if callback.state != state {
        return Err(anyhow!("OAuth state mismatch"));
    }

    let tokens = exchange_code(&callback.code, &pkce.verifier, &redirect_uri).await?;
    let email = fetch_identity(&tokens.access).await?;

    let account = Account {
        id: AccountId(format!("outlook:{email}")),
        provider: Provider::Outlook,
        email: email.clone(),
        display_name: email,
        enabled: true,
    };
    Ok((account, tokens.refresh))
}

pub struct Tokens {
    pub access: String,
    pub refresh: String,
}

async fn exchange_code(code: &str, verifier: &str, redirect_uri: &str) -> Result<Tokens> {
    token_request(&[
        ("client_id", MS_CLIENT_ID),
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("code_verifier", verifier),
        ("scope", MS_SCOPE),
    ])
    .await
}

/// Mint a fresh access token. Microsoft rotates the refresh token: the caller
/// must persist `Tokens::refresh` (it may differ from the one passed in).
pub async fn refresh_tokens(refresh_token: &str) -> Result<Tokens> {
    token_request(&[
        ("client_id", MS_CLIENT_ID),
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
        ("scope", MS_SCOPE),
    ])
    .await
}

async fn token_request(form: &[(&str, &str)]) -> Result<Tokens> {
    let res = reqwest::Client::new().post(TOKEN_URL).form(form).send().await?;
    let status = res.status();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let desc = body["error_description"].as_str().unwrap_or("");
        return Err(anyhow!("Microsoft token endpoint {status}: {desc}"));
    }
    let access = body["access_token"]
        .as_str()
        .ok_or_else(|| anyhow!("token response missing access_token"))?
        .to_string();
    // Absent only if offline_access wasn't granted; keep the old one then.
    let refresh = body["refresh_token"].as_str().unwrap_or_default().to_string();
    Ok(Tokens { access, refresh })
}

async fn fetch_identity(access_token: &str) -> Result<String> {
    let res = reqwest::Client::new()
        .get(format!("{GRAPH}/me"))
        .bearer_auth(access_token)
        .send()
        .await?;
    let status = res.status();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(anyhow!("Graph /me {status}: {body}"));
    }
    body["mail"]
        .as_str()
        .or_else(|| body["userPrincipalName"].as_str())
        .map(String::from)
        .ok_or_else(|| anyhow!("Graph /me returned no address"))
}
