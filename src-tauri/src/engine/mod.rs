//! Native sync engine for Google (Calendar API), Apple iCloud (CalDAV), and
//! Microsoft Outlook (MS Graph).
//!
//! Replaces the `caldir-core` subprocess/pull engine with an incremental,
//! per-account engine backed by a local SQLite store. Built alongside the
//! existing `routes/caldir` path and cut over once proven — see
//! `MODERNIZATION.md` for the full design and phase plan.
//!
//! Nothing here is wired into the app yet; this is the Phase 1 foundation.
#![allow(dead_code, unused_imports)]

#[allow(clippy::module_inception)]
pub mod engine;
pub mod caldav;
pub mod credentials;
pub mod google;
pub mod model;
pub mod ms;
pub mod normalize;
pub mod store;
pub mod sync;
pub mod write;

pub use engine::Engine;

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
