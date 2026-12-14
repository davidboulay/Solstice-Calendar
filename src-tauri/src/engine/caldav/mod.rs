//! iCloud CalDAV backend: discovery, incremental sync (sync-collection/CTag),
//! event CRUD, and iTIP scheduling for invitations.

pub mod client;
pub mod discovery;
pub mod edit;
pub mod ical;
pub mod recur;
pub mod report;
