//! Shared HTTP client settings. Every outbound request goes through a client
//! built here so a stalled server can't hang a sync, an RPC or the tray
//! forever: reqwest has no timeout by default.

use std::sync::OnceLock;
use std::time::Duration;

/// How long to wait for a TCP/TLS connection.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Upper bound on a whole API request (connect + send + read the body).
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
/// For large downloads (the update `.deb`): no total cap, but give up when
/// the connection goes silent for this long.
pub const DOWNLOAD_READ_TIMEOUT: Duration = Duration::from_secs(60);

/// A builder preset with the API timeouts, for callers that need to adjust
/// something else (e.g. the redirect policy).
pub fn builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
}

/// The process-wide API client (cheap to clone; shares one connection pool).
pub fn client() -> reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT
        .get_or_init(|| builder().build().expect("build HTTP client"))
        .clone()
}

/// A client for long downloads: connect timeout plus an idle-read timeout,
/// but no overall deadline.
pub fn download_client() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .read_timeout(DOWNLOAD_READ_TIMEOUT)
        .build()
}
