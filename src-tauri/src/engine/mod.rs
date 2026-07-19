//! Native sync engine for Google (Calendar API) and Apple iCloud (CalDAV).
//!
//! Replaces the `caldir-core` subprocess/pull engine with an incremental,
//! per-account engine backed by a local SQLite store. Built alongside the
//! existing `routes/caldir` path and cut over once proven — see
//! `MODERNIZATION.md` for the full design and phase plan.
//!
//! Nothing here is wired into the app yet; this is the Phase 1 foundation.
#![allow(dead_code, unused_imports)]

pub mod caldav;
pub mod credentials;
pub mod engine;
pub mod google;
pub mod model;
pub mod normalize;
pub mod store;
pub mod sync;

pub use engine::Engine;
