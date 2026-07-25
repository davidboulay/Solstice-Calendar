//! taurpc surface for the native engine (flag-gated cutover). Mirrors the
//! caldir read/account operations the UI needs, backed by `engine::Engine`.
//! Enabled via the `use_engine` config flag; off by default and reversible.

use std::collections::HashMap;

use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Runtime};

use crate::engine::model::{CalendarId, Provider};
use crate::engine::normalize::to_rpc_event;
use crate::routes::caldir::types::{
    CalendarEvent, CreateEventInput, GoogleContact, SplitRecurringSeriesInput, UpdateEventInput,
};
use crate::routes::TauResult;
use rencal_config::RencalConfig;

#[derive(Clone, Serialize, Deserialize, Type)]
pub struct EngineAccount {
    pub id: String,
    pub provider: String,
    pub email: String,
    pub display_name: String,
}

#[derive(Clone, Serialize, Deserialize, Type)]
pub struct EngineCalendar {
    /// Stable slug == the engine CalendarId; also what `CalendarEvent.calendar_slug` carries.
    pub slug: String,
    pub account_id: String,
    /// "google" | "icloud" — for the sidebar grouping the caldir path shows.
    pub provider: String,
    /// The owning account's address (matches the "me" attendee for RSVP).
    pub email: String,
    pub name: String,
    pub color: Option<String>,
    pub read_only: bool,
    pub selected: bool,
}

#[taurpc::procedures(path = "engine", export_to = "../src/rpc/bindings.ts")]
pub trait EngineApi {
    // Whether reads/sync should go through the engine.
    async fn get_enabled() -> TauResult<bool>;
    async fn set_enabled(enabled: bool) -> TauResult<()>;

    async fn connect_google<R: Runtime>(app_handle: AppHandle<R>) -> TauResult<EngineAccount>;
    async fn connect_icloud(apple_id: String, app_password: String) -> TauResult<EngineAccount>;
    async fn list_accounts() -> TauResult<Vec<EngineAccount>>;
    async fn remove_account(account_id: String) -> TauResult<()>;

    async fn list_calendars() -> TauResult<Vec<EngineCalendar>>;
    // Millis as f64 — JS numbers are f64 and specta forbids exporting i64.
    async fn list_events(
        calendar_slugs: Vec<String>,
        start_ms: f64,
        end_ms: f64,
    ) -> TauResult<Vec<CalendarEvent>>;
    // Case-insensitive summary substring search across the given calendars,
    // sorted by proximity to now (matches the caldir search).
    async fn search_events(
        calendar_slugs: Vec<String>,
        query: String,
    ) -> TauResult<Vec<CalendarEvent>>;
    async fn sync() -> TauResult<()>;
    async fn create_event(input: CreateEventInput) -> TauResult<CalendarEvent>;
    async fn update_event(input: UpdateEventInput) -> TauResult<()>;
    async fn delete_event(calendar_slug: String, event_id: String) -> TauResult<()>;
    // Fetch one event (with its recurrence) — used to edit a whole series.
    async fn get_event(calendar_slug: String, event_id: String) -> TauResult<Option<CalendarEvent>>;
    // "This and future events": split the series at an occurrence.
    async fn split_recurring_series_at(input: SplitRecurringSeriesInput) -> TauResult<CalendarEvent>;
    async fn rsvp(calendar_slug: String, event_id: String, response: String) -> TauResult<()>;
    // Upcoming events where the account's own attendee entry is still
    // needs-action — the pending-invitation list for the badge/tray dot.
    async fn list_invites(calendar_slugs: Vec<String>) -> TauResult<Vec<CalendarEvent>>;
    // Invitee/location autocomplete. Both are account-source-agnostic (contacts
    // use the app's Google-contacts connection; places hit OpenStreetMap), so
    // the engine simply reuses the shared implementations.
    async fn search_google_contacts(query: String) -> TauResult<Vec<GoogleContact>>;
    async fn search_places(query: String) -> TauResult<Vec<String>>;
}

#[derive(Clone)]
pub struct EngineApiImpl;

#[taurpc::resolvers]
impl EngineApi for EngineApiImpl {
    async fn get_enabled(self) -> TauResult<bool> {
        Ok(RencalConfig::load().use_engine)
    }

    async fn set_enabled(self, enabled: bool) -> TauResult<()> {
        let mut cfg = RencalConfig::load();
        cfg.use_engine = enabled;
        cfg.save()
    }

    async fn connect_google<R: Runtime>(self, app_handle: AppHandle<R>) -> TauResult<EngineAccount> {
        let account = crate::engine::engine()
            .map_err(|e| e.to_string())?
            .connect_google(&app_handle)
            .await
            .map_err(|e| e.to_string())?;
        Ok(account_dto(&account))
    }

    async fn connect_icloud(self, apple_id: String, app_password: String) -> TauResult<EngineAccount> {
        let account = crate::engine::engine()
            .map_err(|e| e.to_string())?
            .connect_icloud(apple_id.trim(), app_password.trim())
            .await
            .map_err(|e| e.to_string())?;
        Ok(account_dto(&account))
    }

    async fn list_accounts(self) -> TauResult<Vec<EngineAccount>> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        Ok(eng
            .store()
            .accounts()
            .map_err(|e| e.to_string())?
            .iter()
            .map(account_dto)
            .collect())
    }

    async fn remove_account(self, account_id: String) -> TauResult<()> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        eng.remove_account(&crate::engine::model::AccountId(account_id))
            .map_err(|e| e.to_string())
    }

    async fn list_calendars(self) -> TauResult<Vec<EngineCalendar>> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        let accounts = eng.store().accounts().map_err(|e| e.to_string())?;
        Ok(eng
            .store()
            .calendars()
            .map_err(|e| e.to_string())?
            .into_iter()
            .map(|c| {
                let acct = accounts.iter().find(|a| a.id == c.account_id);
                EngineCalendar {
                    provider: match acct.map(|a| a.provider) {
                        Some(Provider::ICloud) => "icloud",
                        _ => "google",
                    }
                    .to_string(),
                    email: acct.map(|a| a.email.clone()).unwrap_or_default(),
                    slug: c.id.0,
                    account_id: c.account_id.0,
                    name: c.name,
                    color: c.color,
                    read_only: c.read_only,
                    selected: c.selected,
                }
            })
            .collect())
    }

    async fn list_events(
        self,
        calendar_slugs: Vec<String>,
        start_ms: f64,
        end_ms: f64,
    ) -> TauResult<Vec<CalendarEvent>> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        let ids: Vec<CalendarId> = calendar_slugs.into_iter().map(CalendarId).collect();
        let records = eng
            .store()
            .events_in_range(&ids, start_ms as i64, end_ms as i64)
            .map_err(|e| e.to_string())?;
        Ok(records
            .iter()
            .map(|r| to_rpc_event(r, &r.calendar_id.0))
            .collect())
    }

    async fn search_events(
        self,
        calendar_slugs: Vec<String>,
        query: String,
    ) -> TauResult<Vec<CalendarEvent>> {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        let ids: Vec<CalendarId> = calendar_slugs.into_iter().map(CalendarId).collect();
        // Search the whole store (all time), not a window.
        let mut records = eng
            .store()
            .events_in_range(&ids, i64::MIN, i64::MAX)
            .map_err(|e| e.to_string())?;
        records.retain(|r| {
            r.payload
                .get("summary")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase()
                .contains(&q)
        });
        // Sort by proximity to now (undated events last).
        let now = Utc::now().timestamp_millis();
        records.sort_by_key(|r| r.start_ms.map(|s| (s - now).abs()).unwrap_or(i64::MAX));
        Ok(records
            .iter()
            .map(|r| to_rpc_event(r, &r.calendar_id.0))
            .collect())
    }

    async fn sync(self) -> TauResult<()> {
        crate::engine::engine()
            .map_err(|e| e.to_string())?
            .sync_all()
            .await
            .map_err(|e| e.to_string())
    }

    async fn create_event(self, input: CreateEventInput) -> TauResult<CalendarEvent> {
        crate::engine::engine()
            .map_err(|e| e.to_string())?
            .create_event(input)
            .await
            .map_err(|e| e.to_string())
    }

    async fn update_event(self, input: UpdateEventInput) -> TauResult<()> {
        crate::engine::engine()
            .map_err(|e| e.to_string())?
            .update_event(input)
            .await
            .map_err(|e| e.to_string())
    }

    async fn delete_event(self, calendar_slug: String, event_id: String) -> TauResult<()> {
        crate::engine::engine()
            .map_err(|e| e.to_string())?
            .delete_event(&calendar_slug, &event_id)
            .await
            .map_err(|e| e.to_string())
    }

    async fn get_event(
        self,
        calendar_slug: String,
        event_id: String,
    ) -> TauResult<Option<CalendarEvent>> {
        crate::engine::engine()
            .map_err(|e| e.to_string())?
            .get_event(&calendar_slug, &event_id)
            .await
            .map_err(|e| e.to_string())
    }

    async fn split_recurring_series_at(
        self,
        input: SplitRecurringSeriesInput,
    ) -> TauResult<CalendarEvent> {
        crate::engine::engine()
            .map_err(|e| e.to_string())?
            .split_recurring_series_at(input)
            .await
            .map_err(|e| e.to_string())
    }

    async fn rsvp(self, calendar_slug: String, event_id: String, response: String) -> TauResult<()> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        let cal = eng
            .store()
            .calendars()
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|c| c.id.0 == calendar_slug)
            .ok_or_else(|| "calendar not found".to_string())?;
        let account = eng
            .store()
            .accounts()
            .map_err(|e| e.to_string())?
            .into_iter()
            .find(|a| a.id == cal.account_id)
            .ok_or_else(|| "account not found".to_string())?;
        eng.rsvp(&cal, &event_id, &account.email, &response)
            .await
            .map_err(|e| e.to_string())
    }

    async fn list_invites(self, calendar_slugs: Vec<String>) -> TauResult<Vec<CalendarEvent>> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        let accounts = eng.store().accounts().map_err(|e| e.to_string())?;
        // Map each requested calendar slug to its account's own address.
        let cal_email: HashMap<String, String> = eng
            .store()
            .calendars()
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter(|c| calendar_slugs.is_empty() || calendar_slugs.contains(&c.id.0))
            .map(|c| {
                let email = accounts
                    .iter()
                    .find(|a| a.id == c.account_id)
                    .map(|a| a.email.clone())
                    .unwrap_or_default();
                (c.id.0, email)
            })
            .collect();

        let ids: Vec<CalendarId> = cal_email.keys().cloned().map(CalendarId).collect();
        let now = Utc::now();
        let from = (now - Duration::days(1)).timestamp_millis();
        let to = (now + Duration::days(365)).timestamp_millis();
        let records = eng
            .store()
            .events_in_range(&ids, from, to)
            .map_err(|e| e.to_string())?;

        Ok(records
            .iter()
            .filter(|r| {
                let Some(email) = cal_email.get(&r.calendar_id.0) else {
                    return false;
                };
                // A genuine invitation is organized by someone else. Self-
                // organized events (and events with no organizer, e.g. a plain
                // event you created) are never invitations, even if the provider
                // left your PARTSTAT as needs-action.
                let organizer_is_other = r.payload["organizer"]["email"]
                    .as_str()
                    .map(|o| !o.eq_ignore_ascii_case(email))
                    .unwrap_or(false);
                if !organizer_is_other {
                    return false;
                }
                r.payload["attendees"]
                    .as_array()
                    .map(|arr| {
                        arr.iter().any(|a| {
                            a["email"].as_str().map(|e| e.eq_ignore_ascii_case(email)) == Some(true)
                                && a["response_status"].as_str() == Some("needs-action")
                        })
                    })
                    .unwrap_or(false)
            })
            .map(|r| to_rpc_event(r, &r.calendar_id.0))
            .collect())
    }

    async fn search_google_contacts(self, query: String) -> TauResult<Vec<GoogleContact>> {
        crate::routes::caldir::google_meet::search_contacts(query).await
    }

    async fn search_places(self, query: String) -> TauResult<Vec<String>> {
        crate::routes::caldir::places::search(query).await
    }
}

fn account_dto(a: &crate::engine::model::Account) -> EngineAccount {
    EngineAccount {
        id: a.id.0.clone(),
        provider: match a.provider {
            Provider::Google => "google",
            Provider::ICloud => "icloud",
        }
        .to_string(),
        email: a.email.clone(),
        display_name: a.display_name.clone(),
    }
}
