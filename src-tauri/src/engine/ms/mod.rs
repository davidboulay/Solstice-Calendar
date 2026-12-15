//! Microsoft (Outlook) calendar backend via Microsoft Graph.
//!
//! OAuth against the Microsoft identity platform (`/common`, so both
//! Microsoft 365 work/school and personal Outlook.com accounts sign in), then
//! Graph v1.0 for calendars, events, RSVP, Teams meeting links, and people
//! search. Unlike the Google flow there is no exchange proxy: Microsoft
//! public clients exchange and refresh tokens directly with PKCE, no secret.

pub mod api;
pub mod oauth;

/// The "Solstice Calendar" app registration (public client, no secret), in
/// David's own Entra directory: any Entra tenant + personal Microsoft accounts,
/// redirect `http://localhost`, delegated Calendars.ReadWrite, People.Read,
/// User.Read and offline_access. Not a secret — it ships in every binary, like
/// Google's client id. `SOLSTICE_MS_CLIENT_ID` overrides it at build time (for
/// a fork with its own registration); build.rs ignores an empty value.
pub const MS_CLIENT_ID: &str = match option_env!("SOLSTICE_MS_CLIENT_ID") {
    Some(v) => v,
    None => "9ad061f6-8922-4a0f-88c8-cc4602c12ecd",
};

/// offline_access gives us the refresh token; the rest covers calendar CRUD,
/// the signed-in identity, and people search for contact autocomplete.
pub const MS_SCOPE: &str = "offline_access User.Read Calendars.ReadWrite People.Read";

pub const AUTH_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
pub const TOKEN_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
pub const GRAPH: &str = "https://graph.microsoft.com/v1.0";
