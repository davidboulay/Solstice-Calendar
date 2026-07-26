//! App-level Google features: the optional dedicated Google connection used
//! for contact autocomplete, and the per-feature toggles. Meet links on events
//! are minted by the engine through the owning account's own token — this
//! module only manages the auxiliary connection and settings.

use crate::google_meet;
use crate::routes::types::{GoogleContact, GoogleMeetStatus};
use crate::routes::TauResult;
use solstice_config::SolsticeConfig;
use tauri::{AppHandle, Runtime};
use tauri_plugin_opener::OpenerExt;

#[taurpc::procedures(path = "google", export_to = "../src/rpc/bindings.ts")]
pub trait GoogleApi {
    async fn meet_status() -> TauResult<GoogleMeetStatus>;
    async fn set_features(meet_enabled: bool, contacts_enabled: bool) -> TauResult<()>;
    // Microsoft (Outlook) per-feature toggles: (teams_enabled, contacts_enabled).
    async fn outlook_features() -> TauResult<(bool, bool)>;
    async fn set_outlook_features(teams_enabled: bool, contacts_enabled: bool) -> TauResult<()>;
    async fn connect<R: Runtime>(app_handle: AppHandle<R>) -> TauResult<()>;
    async fn disconnect() -> TauResult<()>;
}

#[derive(Clone)]
pub struct GoogleApiImpl;

#[taurpc::resolvers]
impl GoogleApi for GoogleApiImpl {
    async fn meet_status(self) -> TauResult<GoogleMeetStatus> {
        let cfg = SolsticeConfig::load();
        // "Connected" when either the dedicated token or any engine Google
        // account can serve the features.
        let engine_google = crate::engine::engine()
            .ok()
            .and_then(|e| e.any_google_refresh_token())
            .is_some();
        Ok(GoogleMeetStatus {
            // Always configured: the public client id + proxy URL are baked in.
            configured: true,
            connected: cfg.google_meet_refresh_token.is_some() || engine_google,
            meet_enabled: cfg.google_meet_enabled,
            contacts_enabled: cfg.google_contacts_enabled,
        })
    }

    /// Enable/disable individual Google features.
    async fn set_features(self, meet_enabled: bool, contacts_enabled: bool) -> TauResult<()> {
        let mut cfg = SolsticeConfig::load();
        cfg.google_meet_enabled = meet_enabled;
        cfg.google_contacts_enabled = contacts_enabled;
        cfg.save()
    }

    async fn outlook_features(self) -> TauResult<(bool, bool)> {
        let cfg = SolsticeConfig::load();
        Ok((cfg.outlook_teams_enabled, cfg.outlook_contacts_enabled))
    }

    /// Enable/disable individual Microsoft (Outlook) features.
    async fn set_outlook_features(
        self,
        teams_enabled: bool,
        contacts_enabled: bool,
    ) -> TauResult<()> {
        let mut cfg = SolsticeConfig::load();
        cfg.outlook_teams_enabled = teams_enabled;
        cfg.outlook_contacts_enabled = contacts_enabled;
        cfg.save()
    }

    /// One-time consent: open Google's OAuth page (PKCE), capture the code on
    /// the loopback, exchange it through the proxy for a refresh token, and
    /// persist it.
    async fn connect<R: Runtime>(self, app: AppHandle<R>) -> TauResult<()> {
        let listener = crate::oauth::server::create_localhost_listener(0)
            .map_err(|e| format!("Failed to start callback server: {e}"))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let redirect_uri = format!("http://127.0.0.1:{port}");
        let state = format!(
            "{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        );

        let pkce = google_meet::generate_pkce();

        let auth_url = google_meet::build_auth_url(&redirect_uri, &state, &pkce.challenge)
            .map_err(|e| e.to_string())?;
        app.opener()
            .open_url(auth_url.as_str(), None::<&str>)
            .map_err(|e| format!("Failed to open browser: {e}"))?;

        let callback = crate::oauth::server::handle_oauth_callback(listener, port, "Google")
            .await
            .map_err(|e| format!("OAuth callback failed: {e}"))?;
        crate::routes::engine::refocus_app(&app);
        if callback.state != state {
            return Err("OAuth state mismatch".to_string());
        }

        let refresh = google_meet::exchange_code(&callback.code, &pkce.verifier, &redirect_uri)
            .await
            .map_err(|e| e.to_string())?;

        let mut cfg = SolsticeConfig::load();
        cfg.google_meet_refresh_token = Some(refresh.clone());
        cfg.save()?;

        // Prime the People API search cache so invitee autocomplete returns
        // results promptly on first use. Best-effort — never block on it.
        if let Ok(token) = google_meet::access_token(&refresh).await {
            google_meet::warmup_contacts(&token).await;
        }
        Ok(())
    }

    async fn disconnect(self) -> TauResult<()> {
        let mut cfg = SolsticeConfig::load();
        cfg.google_meet_refresh_token = None;
        cfg.save()
    }
}

/// Search Google contacts for invitee autocomplete. Prefers the dedicated
/// connection's token, falling back to any engine Google account. Returns an
/// empty list (rather than erroring) when nothing is connected or the contacts
/// scope wasn't granted, so the UI silently falls back to event-mined
/// suggestions.
pub(crate) async fn search_contacts(query: String) -> TauResult<Vec<GoogleContact>> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let cfg = SolsticeConfig::load();
    if !cfg.google_contacts_enabled {
        return Ok(Vec::new());
    }
    let refresh = cfg.google_meet_refresh_token.or_else(|| {
        crate::engine::engine()
            .ok()
            .and_then(|e| e.any_google_refresh_token())
    });
    let Some(refresh) = refresh else {
        return Ok(Vec::new());
    };
    let Ok(token) = google_meet::access_token(&refresh).await else {
        return Ok(Vec::new());
    };
    match google_meet::search_contacts(&token, query).await {
        Ok(contacts) => Ok(contacts
            .into_iter()
            .map(|c| GoogleContact {
                name: c.name,
                email: c.email,
            })
            .collect()),
        Err(_) => Ok(Vec::new()),
    }
}
