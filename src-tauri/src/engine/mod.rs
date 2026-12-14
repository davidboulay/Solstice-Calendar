//! Native sync engine for Google (Calendar API), Apple iCloud (CalDAV),
//! Microsoft Outlook (MS Graph), and local calendars.
//!
//! An incremental, per-account engine backed by a local SQLite store (see
//! `store`). The store holds expanded occurrences only; the taurpc handlers in
//! `routes/engine.rs` call into the process-wide [`Engine`] from [`engine()`].
#![allow(dead_code, unused_imports)]

pub mod caldav;
pub mod credentials;
#[allow(clippy::module_inception)]
pub mod engine;
pub mod google;
pub mod model;
pub mod ms;
pub mod normalize;
pub mod store;
pub mod sync;
pub mod write;

pub use engine::Engine;

/// A provider answered an HTTP request with a non-success status. Provider
/// clients return this (wrapped in `anyhow::Error`) so callers can branch on
/// the status code instead of searching error text for "404".
#[derive(Debug)]
pub struct HttpStatusError {
    pub status: u16,
    pub message: String,
}

impl std::fmt::Display for HttpStatusError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for HttpStatusError {}

/// Build an [`HttpStatusError`] as an `anyhow::Error`. `message` is the full
/// human-readable text (it usually already names the status).
pub fn http_error(status: reqwest::StatusCode, message: impl Into<String>) -> anyhow::Error {
    anyhow::Error::new(HttpStatusError {
        status: status.as_u16(),
        message: message.into(),
    })
}

/// The HTTP status carried by `e` (anywhere in its context chain), if the
/// error came from a provider response rather than e.g. a network failure.
pub fn http_status(e: &anyhow::Error) -> Option<u16> {
    e.chain()
        .find_map(|c| c.downcast_ref::<HttpStatusError>())
        .map(|h| h.status)
}

/// True only when the provider said the resource does not exist (404 / 410).
/// Timeouts, 5xx and other failures are *not* "not found".
pub fn is_not_found(e: &anyhow::Error) -> bool {
    matches!(http_status(e), Some(404 | 410))
}

use std::sync::OnceLock;

static ENGINE: OnceLock<Engine> = OnceLock::new();

/// The process-wide engine, opened lazily under the app data dir
/// (`<data>/Solstice/engine/`). Shared by every taurpc handler.
pub fn engine() -> anyhow::Result<&'static Engine> {
    if let Some(e) = ENGINE.get() {
        return Ok(e);
    }
    let data = dirs::data_dir().ok_or_else(|| anyhow::anyhow!("no data dir"))?;
    let dir = data.join("Solstice").join("engine");
    // Rename migration: pre-1.0 builds kept the engine under CosmiCal/.
    let old = data.join("CosmiCal").join("engine");
    if old.exists() && !dir.exists() {
        let _ = std::fs::create_dir_all(data.join("Solstice"));
        if let Err(e) = std::fs::rename(&old, &dir) {
            log::warn!("engine dir migration failed ({e}); staying on the old path");
            let opened = Engine::open(&old)?;
            return Ok(ENGINE.get_or_init(|| opened));
        }
    }
    let opened = Engine::open(&dir)?;
    Ok(ENGINE.get_or_init(|| opened))
}

#[cfg(test)]
mod http_error_tests {
    use super::*;

    #[test]
    fn status_survives_context() {
        let e = http_error(reqwest::StatusCode::NOT_FOUND, "CalDAV GET x 404 Not Found")
            .context("updating event");
        assert_eq!(http_status(&e), Some(404));
        assert!(is_not_found(&e));
    }

    #[test]
    fn other_errors_are_not_not_found() {
        let e = http_error(reqwest::StatusCode::BAD_GATEWAY, "CalDAV GET x 502: 404 page");
        assert!(!is_not_found(&e));
        // Error text mentioning 404 is not a status.
        let plain = anyhow::anyhow!("timed out fetching /404.ics");
        assert_eq!(http_status(&plain), None);
        assert!(!is_not_found(&plain));
    }
}
