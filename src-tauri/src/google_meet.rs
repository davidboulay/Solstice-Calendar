//! Turnkey Google Meet link creation via the Google Calendar REST API.
//!
//! CalDAV can't mint Meet links — Google only creates one
//! when an event is inserted through the REST API with
//! `conferenceData.createRequest` + `conferenceDataVersion=1`. So for events
//! that need a Meet link we call that endpoint directly, authorized by a Google
//! OAuth grant the user approves once.
//!
//! The OAuth client is a *public* "Desktop" client: the `client_id` is baked in
//! (it isn't a secret) and the flow is PKCE loopback, so no `client_secret` ever
//! ships in the downloaded binary. The authorization code is never exchanged
//! with Google directly — it's POSTed to the Solstice OAuth proxy (an n8n
//! webhook) which adds the confidential `client_secret` server-side and performs
//! the exchange. Any user who installs Solstice can therefore sign in with a
//! single "Connect" click and no credential entry.

use anyhow::{Result, anyhow};
use base64::Engine;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
/// Combined scope for the single Solstice Google sign-in: creating Meet
/// conferences (calendar.events) plus reading contacts for invitee
/// autocomplete (saved contacts + auto-saved "other" contacts).
pub const SCOPE: &str = "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/contacts.readonly https://www.googleapis.com/auth/contacts.other.readonly";

/// Public OAuth client id (Google "Desktop app" type). Not a secret — it's part
/// of every auth URL. Overridable at build time via `SOLSTICE_GOOGLE_CLIENT_ID`.
pub const CLIENT_ID: &str = match option_env!("SOLSTICE_GOOGLE_CLIENT_ID") {
    Some(v) => v,
    None => "41905271227-hd5rsaj3g2mbkei4d8pssa09ccqgljal.apps.googleusercontent.com",
};

/// Solstice OAuth proxy (Cloudflare Worker, `oauth-proxy/`) holding the client
/// secret server-side. Builds up to v1.7.9 call the old n8n address, which a
/// Worker route still answers.
/// Overridable at build time via `SOLSTICE_OAUTH_PROXY_URL`.
pub const PROXY_URL: &str = match option_env!("SOLSTICE_OAUTH_PROXY_URL") {
    Some(v) => v,
    None => "https://oauth.davidboulay.com/token",
};

/// A PKCE verifier/challenge pair (RFC 7636, S256).
pub struct Pkce {
    pub verifier: String,
    pub challenge: String,
}

/// Generate a fresh PKCE pair. The verifier stays in this process; only the
/// SHA-256 challenge is sent to Google, so an intercepted code is useless
/// without it — which is what protects the open proxy webhook.
pub fn generate_pkce() -> Pkce {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let verifier = b64.encode(bytes);
    let digest = Sha256::digest(verifier.as_bytes());
    let challenge = b64.encode(digest);
    Pkce { verifier, challenge }
}

/// Build the consent URL. `access_type=offline` + `prompt=consent` ensures we
/// get a refresh token even on re-authorization; `code_challenge` enables PKCE.
pub fn build_auth_url(redirect_uri: &str, state: &str, challenge: &str) -> Result<String> {
    let url = url::Url::parse_with_params(
        AUTH_URL,
        &[
            ("response_type", "code"),
            ("access_type", "offline"),
            ("prompt", "consent"),
            ("client_id", CLIENT_ID),
            ("redirect_uri", redirect_uri),
            ("scope", SCOPE),
            ("state", state),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
        ],
    )?;
    Ok(url.to_string())
}

/// POST an OAuth grant to the proxy webhook and return the parsed token JSON.
/// The proxy adds the client_id/secret and forwards to Google's token endpoint.
async fn post_proxy(body: &Value) -> Result<Value> {
    let res = crate::http::client()
        .post(PROXY_URL)
        .json(body)
        .send()
        .await?;
    let status = res.status();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(anyhow!("OAuth proxy {status}: {body}"));
    }
    // Google relays errors as a JSON body with a 200 from the proxy too.
    if let Some(err) = body.get("error").and_then(Value::as_str) {
        let desc = body
            .get("error_description")
            .and_then(Value::as_str)
            .unwrap_or("");
        return Err(anyhow!("Google OAuth error: {err} {desc}"));
    }
    Ok(body)
}

/// Exchange an authorization code (+ PKCE verifier) for a long-lived refresh
/// token, via the proxy.
pub async fn exchange_code(
    code: &str,
    code_verifier: &str,
    redirect_uri: &str,
) -> Result<String> {
    let body = post_proxy(&json!({
        "grant_type": "authorization_code",
        "code": code,
        "code_verifier": code_verifier,
        "redirect_uri": redirect_uri,
    }))
    .await?;
    body["refresh_token"]
        .as_str()
        .map(String::from)
        .ok_or_else(|| anyhow!("Google did not return a refresh token. Remove Solstice from your Google account's connected apps and reconnect."))
}

/// Mint a short-lived access token from the stored refresh token, via the proxy.
///
/// Also returns how long it lasts, so callers can hold on to it. Every mint is
/// two network hops — us to the proxy, the proxy to Google — and Google issues
/// these for an hour, so re-minting per request was paying that twice for nothing.
pub async fn access_token_with_expiry(refresh_token: &str) -> Result<(String, i64)> {
    let body = post_proxy(&json!({
        "grant_type": "refresh_token",
        "refresh_token": refresh_token,
    }))
    .await?;
    let token = body["access_token"]
        .as_str()
        .map(String::from)
        .ok_or_else(|| anyhow!("Google did not return an access token"))?;
    // Google sends expires_in (seconds, typically 3599). Absent, assume the
    // documented hour and shave a margin off it below.
    let ttl = body["expires_in"].as_i64().unwrap_or(3600);
    Ok((token, ttl))
}

pub async fn access_token(refresh_token: &str) -> Result<String> {
    access_token_with_expiry(refresh_token).await.map(|(t, _)| t)
}

// --- Contacts (Google People API) ---------------------------------------

const PEOPLE_SEARCH_URL: &str = "https://people.googleapis.com/v1/people:searchContacts";
const OTHER_CONTACTS_SEARCH_URL: &str = "https://people.googleapis.com/v1/otherContacts:search";

/// A contact for invitee autocomplete / name resolution.
pub struct Contact {
    pub name: Option<String>,
    pub email: String,
}

/// Warm the People API search cache. Google requires a priming request (empty
/// query) before `searchContacts`/`otherContacts:search` return results; we do
/// this once right after connecting. Best-effort.
pub async fn warmup_contacts(access_token: &str) {
    let client = crate::http::client();
    for base in [PEOPLE_SEARCH_URL, OTHER_CONTACTS_SEARCH_URL] {
        let Ok(url) = url::Url::parse_with_params(
            base,
            &[("query", ""), ("readMask", "names,emailAddresses")],
        ) else {
            continue;
        };
        let _ = client.get(url).bearer_auth(access_token).send().await;
    }
}

/// Normalize a People API email value: strip a `mailto:` scheme prefix and
/// reject anything that isn't a plausible address (the API sometimes returns
/// encoded contact ids or scheme-prefixed values in `emailAddresses[].value`).
fn normalize_email(raw: &str) -> Option<String> {
    let mut e = raw.trim();
    if let Some(rest) = e
        .get(..7)
        .filter(|p| p.eq_ignore_ascii_case("mailto:"))
        .map(|_| &e[7..])
    {
        e = rest.trim();
    }
    if e.chars().any(char::is_whitespace) {
        return None;
    }
    let (local, domain) = e.split_once('@')?;
    if local.is_empty() || !domain.contains('.') || domain.starts_with('.') || domain.ends_with('.')
    {
        return None;
    }
    Some(e.to_string())
}

fn parse_people(body: &Value) -> Vec<Contact> {
    body["results"]
        .as_array()
        .map(|results| {
            results
                .iter()
                .filter_map(|r| {
                    let person = &r["person"];
                    // Pick the first entry that's actually a valid email address.
                    let email = person["emailAddresses"]
                        .as_array()?
                        .iter()
                        .filter_map(|e| e["value"].as_str())
                        .find_map(normalize_email)?;
                    let name = person["names"]
                        .as_array()
                        .and_then(|a| a.first())
                        .and_then(|n| n["displayName"].as_str())
                        .map(String::from);
                    Some(Contact { name, email })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Search the user's saved + auto-saved Google contacts by name or email.
pub async fn search_contacts(access_token: &str, query: &str) -> Result<Vec<Contact>> {
    let client = crate::http::client();
    let mut out: Vec<Contact> = Vec::new();
    for base in [PEOPLE_SEARCH_URL, OTHER_CONTACTS_SEARCH_URL] {
        let url = url::Url::parse_with_params(
            base,
            &[
                ("query", query),
                ("readMask", "names,emailAddresses"),
                ("pageSize", "10"),
            ],
        )?;
        let res = client.get(url).bearer_auth(access_token).send().await?;
        if res.status().is_success() {
            let body: Value = res.json().await.unwrap_or(Value::Null);
            out.extend(parse_people(&body));
        }
    }

    // Dedup by lowercased email, preferring an entry that carries a name.
    let mut index = std::collections::HashMap::<String, usize>::new();
    let mut deduped: Vec<Contact> = Vec::new();
    for c in out {
        let key = c.email.to_lowercase();
        match index.get(&key) {
            Some(&i) => {
                if deduped[i].name.is_none() && c.name.is_some() {
                    deduped[i].name = c.name;
                }
            }
            None => {
                index.insert(key, deduped.len());
                deduped.push(c);
            }
        }
    }
    Ok(deduped)
}

#[cfg(test)]
mod tests {
    use super::normalize_email;

    #[test]
    fn normalize_email_handles_multibyte_prefixes() {
        assert_eq!(normalize_email("MAILTO:a@b.com").as_deref(), Some("a@b.com"));
        // Byte 7 falls inside a multibyte char: must not panic.
        assert_eq!(normalize_email("abcdefé@x.org").as_deref(), Some("abcdefé@x.org"));
        assert_eq!(normalize_email("日本@例え.jp").as_deref(), Some("日本@例え.jp"));
        assert_eq!(normalize_email("ééééé"), None);
    }
}
