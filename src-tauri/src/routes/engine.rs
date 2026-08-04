//! taurpc surface for the native engine — the app's only calendar backend.

use std::collections::HashMap;

use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Runtime};

use crate::engine::model::{CalendarId, Provider};
use crate::engine::normalize::to_rpc_event;
use crate::routes::types::{
    CalendarEvent, CreateEventInput, GoogleContact, SplitRecurringSeriesInput, UpdateEventInput,
};
use crate::routes::TauResult;

#[derive(Clone, Serialize, Deserialize, Type)]
pub struct EngineAccount {
    pub id: String,
    pub provider: String,
    pub email: String,
    pub display_name: String,
    /// Disabled accounts keep credentials/data but stop syncing and their
    /// calendars are hidden app-wide.
    pub enabled: bool,
}

#[derive(Clone, Serialize, Deserialize, Type)]
pub struct EngineCalendar {
    /// Stable slug == the engine CalendarId; also what `CalendarEvent.calendar_slug` carries.
    pub slug: String,
    pub account_id: String,
    /// "google" | "icloud" | "local" — for the sidebar's account grouping.
    pub provider: String,
    /// The owning account's address (matches the "me" attendee for RSVP).
    pub email: String,
    /// The owning account's label (user-renamable; defaults to the address).
    pub account_name: String,
    pub name: String,
    pub color: Option<String>,
    pub read_only: bool,
    /// The user's own calendar rather than one shared with them — see
    /// model::Calendar. `read_only` can't answer this: a calendar shared with
    /// write access is writable but still isn't yours.
    pub is_owner: bool,
    pub selected: bool,
}

/// A sync deletion blocked by the mass-delete guard, pending user confirmation.
#[derive(Clone, Serialize, Deserialize, Type)]
pub struct EngineSyncBlocked {
    pub calendar_slug: String,
    pub calendar_name: String,
    pub delete_count: u32,
}

#[taurpc::procedures(path = "engine", export_to = "../src/rpc/bindings.ts")]
pub trait EngineApi {
    // `display_name` is the optional custom label chosen during setup.
    async fn connect_google<R: Runtime>(
        app_handle: AppHandle<R>,
        display_name: Option<String>,
    ) -> TauResult<EngineAccount>;
    async fn connect_icloud(
        apple_id: String,
        app_password: String,
        display_name: Option<String>,
    ) -> TauResult<EngineAccount>;
    async fn connect_outlook<R: Runtime>(
        app_handle: AppHandle<R>,
        display_name: Option<String>,
    ) -> TauResult<EngineAccount>;
    async fn list_accounts() -> TauResult<Vec<EngineAccount>>;
    async fn remove_account(account_id: String) -> TauResult<()>;
    // Set the label shown for the account in the sidebar and settings.
    async fn rename_account(account_id: String, display_name: String) -> TauResult<()>;
    // Enable/disable an account: disabled accounts keep credentials and data
    // but stop syncing, and their calendars are hidden app-wide.
    async fn set_account_enabled(account_id: String, enabled: bool) -> TauResult<()>;

    async fn list_calendars() -> TauResult<Vec<EngineCalendar>>;
    // Enable/disable a calendar: disabled calendars stop syncing and are
    // hidden app-wide (their setting UI lives on the account's fold-out).
    async fn set_calendar_selected(calendar_slug: String, selected: bool) -> TauResult<()>;
    // Device-local calendar (no provider, no sync).
    async fn create_local_calendar(name: String, color: Option<String>) -> TauResult<EngineCalendar>;
    async fn delete_local_calendar(calendar_slug: String) -> TauResult<()>;

    // Millis as f64 — JS numbers are f64 and specta forbids exporting i64.
    async fn list_events(
        calendar_slugs: Vec<String>,
        start_ms: f64,
        end_ms: f64,
    ) -> TauResult<Vec<CalendarEvent>>;
    // Case-insensitive summary substring search across the given calendars,
    // sorted by proximity to now.
    async fn search_events(
        calendar_slugs: Vec<String>,
        query: String,
    ) -> TauResult<Vec<CalendarEvent>>;
    // Sync everything. Pull-side deletions above the mass-delete threshold are
    // skipped and returned; confirm by re-syncing with those slugs allowed.
    async fn sync(allow_mass_delete: Vec<String>) -> TauResult<Vec<EngineSyncBlocked>>;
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
    // Invitee/location autocomplete (shared implementations).
    async fn search_google_contacts(query: String) -> TauResult<Vec<GoogleContact>>;
    async fn search_places(query: String) -> TauResult<Vec<String>>;
}

#[derive(Clone)]
pub struct EngineApiImpl;

#[taurpc::resolvers]
impl EngineApi for EngineApiImpl {
    async fn connect_google<R: Runtime>(
        self,
        app_handle: AppHandle<R>,
        display_name: Option<String>,
    ) -> TauResult<EngineAccount> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        let account = eng
            .connect_google(&app_handle)
            .await
            .map_err(|e| e.to_string())?;
        refocus_app(&app_handle);
        apply_name(&account.id, display_name)?;
        account_dto_fresh(&account.id)
    }

    async fn connect_icloud(
        self,
        apple_id: String,
        app_password: String,
        display_name: Option<String>,
    ) -> TauResult<EngineAccount> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        let account = eng
            .connect_icloud(apple_id.trim(), app_password.trim())
            .await
            .map_err(|e| e.to_string())?;
        apply_name(&account.id, display_name)?;
        account_dto_fresh(&account.id)
    }

    async fn set_account_enabled(self, account_id: String, enabled: bool) -> TauResult<()> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        eng.store()
            .set_account_enabled(&crate::engine::model::AccountId(account_id), enabled)
            .map_err(|e| e.to_string())
    }

    async fn set_calendar_selected(
        self,
        calendar_slug: String,
        selected: bool,
    ) -> TauResult<()> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        eng.store()
            .set_calendar_selected(
                &crate::engine::model::CalendarId(calendar_slug),
                selected,
            )
            .map_err(|e| e.to_string())
    }

    async fn connect_outlook<R: Runtime>(
        self,
        app_handle: AppHandle<R>,
        display_name: Option<String>,
    ) -> TauResult<EngineAccount> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        let account = eng
            .connect_outlook(&app_handle)
            .await
            .map_err(|e| e.to_string())?;
        refocus_app(&app_handle);
        apply_name(&account.id, display_name)?;
        account_dto_fresh(&account.id)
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

    async fn rename_account(self, account_id: String, display_name: String) -> TauResult<()> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        eng.rename_account(&crate::engine::model::AccountId(account_id), &display_name)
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
            // A disabled account's calendars are invisible app-wide.
            .filter(|c| {
                accounts
                    .iter()
                    .find(|a| a.id == c.account_id)
                    .map(|a| a.enabled)
                    .unwrap_or(true)
            })
            .map(|c| {
                let acct = accounts.iter().find(|a| a.id == c.account_id);
                EngineCalendar {
                    provider: provider_str(acct.map(|a| a.provider)),
                    email: acct.map(|a| a.email.clone()).unwrap_or_default(),
                    account_name: acct.map(|a| a.display_name.clone()).unwrap_or_default(),
                    slug: c.id.0,
                    account_id: c.account_id.0,
                    name: c.name,
                    color: c.color,
                    read_only: c.read_only,
                    is_owner: c.is_owner,
                    selected: c.selected,
                }
            })
            .collect())
    }

    async fn create_local_calendar(
        self,
        name: String,
        color: Option<String>,
    ) -> TauResult<EngineCalendar> {
        let eng = crate::engine::engine().map_err(|e| e.to_string())?;
        let cal = eng
            .create_local_calendar(&name, color.as_deref())
            .map_err(|e| e.to_string())?;
        let accounts = eng.store().accounts().map_err(|e| e.to_string())?;
        let acct = accounts.iter().find(|a| a.id == cal.account_id);
        Ok(EngineCalendar {
            provider: provider_str(acct.map(|a| a.provider)),
            email: String::new(),
            account_name: acct.map(|a| a.display_name.clone()).unwrap_or_default(),
            slug: cal.id.0,
            account_id: cal.account_id.0,
            name: cal.name,
            color: cal.color,
            read_only: false,
            is_owner: true,
            selected: true,
        })
    }

    async fn delete_local_calendar(self, calendar_slug: String) -> TauResult<()> {
        crate::engine::engine()
            .map_err(|e| e.to_string())?
            .delete_local_calendar(&calendar_slug)
            .map_err(|e| e.to_string())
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

    async fn sync(self, allow_mass_delete: Vec<String>) -> TauResult<Vec<EngineSyncBlocked>> {
        let blocked = crate::engine::engine()
            .map_err(|e| e.to_string())?
            .sync_all(&allow_mass_delete)
            .await
            .map_err(|e| e.to_string())?;
        Ok(blocked
            .into_iter()
            .map(|b| EngineSyncBlocked {
                calendar_slug: b.calendar_slug,
                calendar_name: b.calendar_name,
                delete_count: b.count,
            })
            .collect())
    }

    async fn create_event(self, input: CreateEventInput) -> TauResult<CalendarEvent> {
        crate::engine::engine()
            .map_err(|e| e.to_string())?
            .create_event(input)
            .await
            .map_err(|e| log_err("create_event", e))
    }

    async fn update_event(self, input: UpdateEventInput) -> TauResult<()> {
        crate::engine::engine()
            .map_err(|e| e.to_string())?
            .update_event(input)
            .await
            .map_err(|e| log_err("update_event", e))
    }

    async fn delete_event(self, calendar_slug: String, event_id: String) -> TauResult<()> {
        crate::engine::engine()
            .map_err(|e| e.to_string())?
            .delete_event(&calendar_slug, &event_id)
            .await
            .map_err(|e| log_err("delete_event", e))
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
            .map_err(|e| log_err("split_recurring_series_at", e))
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
            .map_err(|e| log_err("rsvp", e))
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
        // Despite the historical name this is the app-wide contact search:
        // Google People results first, then Microsoft Graph people from any
        // connected Outlook account, deduped by address.
        let mut results = crate::routes::google::search_contacts(query.clone()).await?;
        if let Ok(eng) = crate::engine::engine() {
            if let Ok(people) = eng.search_outlook_contacts(&query).await {
                let seen: std::collections::HashSet<String> =
                    results.iter().map(|c| c.email.to_ascii_lowercase()).collect();
                results.extend(
                    people
                        .into_iter()
                        .filter(|(_, email)| !seen.contains(&email.to_ascii_lowercase()))
                        .map(|(name, email)| GoogleContact { name, email }),
                );
            }
        }
        Ok(results)
    }

    async fn search_places(self, query: String) -> TauResult<Vec<String>> {
        crate::routes::places::search(query).await
    }
}

/// Bring the app back to the front after a browser OAuth round-trip — the
/// return page is a dead-end tab that can't raise us, so we raise ourselves
/// the moment the flow completes. Prefers the Settings window (where connect
/// flows start), falls back to the main window. Best-effort: Wayland
/// compositors may downgrade focus-stealing to an attention hint.
pub(crate) fn refocus_app<R: Runtime>(app: &AppHandle<R>) {
    use tauri::Manager;
    // Raise the whole app: main window first, then Settings (where connect
    // flows start) on top of it.
    for label in ["main", "settings"] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.unminimize();
            let _ = w.set_focus();
        }
    }
}

/// Map an engine error to the string the frontend shows, logging it first.
///
/// Handler errors used to reach the user only as a toast, so a one-off write
/// failure left no trace on disk and couldn't be diagnosed after the fact.
/// Every user-visible write path funnels through here.
fn log_err(op: &str, e: impl std::fmt::Display) -> String {
    let msg = e.to_string();
    log::error!("rpc {op} failed: {msg}");
    msg
}

fn provider_str(p: Option<Provider>) -> String {
    match p {
        Some(Provider::ICloud) => "icloud",
        Some(Provider::Outlook) => "outlook",
        Some(Provider::Local) => "local",
        _ => "google",
    }
    .to_string()
}

fn apply_name(id: &crate::engine::model::AccountId, display_name: Option<String>) -> TauResult<()> {
    let Some(name) = display_name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()) else {
        return Ok(());
    };
    crate::engine::engine()
        .map_err(|e| e.to_string())?
        .rename_account(id, &name)
        .map_err(|e| e.to_string())
}

/// Re-read the account after connect (+ optional rename) so the DTO carries
/// the final display_name.
fn account_dto_fresh(id: &crate::engine::model::AccountId) -> Result<EngineAccount, String> {
    let eng = crate::engine::engine().map_err(|e| e.to_string())?;
    eng.store()
        .accounts()
        .map_err(|e| e.to_string())?
        .iter()
        .find(|a| &a.id == id)
        .map(account_dto)
        .ok_or_else(|| "account not found after connect".to_string())
}

fn account_dto(a: &crate::engine::model::Account) -> EngineAccount {
    EngineAccount {
        id: a.id.0.clone(),
        provider: provider_str(Some(a.provider)),
        email: a.email.clone(),
        display_name: a.display_name.clone(),
        enabled: a.enabled,
    }
}
