//! Engine facade: the object the taurpc handlers (`routes/engine.rs`) call.
//!
//! Owns the local SQLite store and the credential store, drives per-account
//! sync (Google incremental with a 410 full-resync fallback and a periodic full
//! walk; iCloud CalDAV by CTag; Outlook via MS Graph; local calendars in the
//! store only), and exposes the read and write operations the UI needs.

use std::path::Path;

use anyhow::{anyhow, Result};
use chrono::{Duration, Utc};
use serde_json::json;

use super::caldav::client::CalDavClient;
use super::caldav::{edit, ical, recur};
use super::credentials::CredentialStore;
use super::google::api::GoogleClient;
use super::google::oauth;
use super::model::{Account, AccountId, Calendar, CalendarId, EventRecord, Provider};
use super::ms::{self, api::GraphClient};
use super::normalize::to_rpc_event;
use super::store::Store;
use super::sync::{advance_cursor, clear_cursor_for_full_resync, reconcile_events};
use super::write;
use crate::google_meet;
use crate::routes::types::{
    CalendarEvent, CreateEventInput, EventAttendee, RpcEventTime, RpcRecurrence,
    SplitRecurringSeriesInput, UpdateEventInput,
};

/// How far back/forward the initial (tokenless) sync window reaches. Subsequent
/// syncs are incremental via the stored syncToken, so this cost is paid once.
const WINDOW_DAYS: i64 = 365;

/// Pull-side mass-delete guard. A sync pass that would remove at least this
/// many stored events AND more than half of the calendar's window is blocked
/// until the user allows it — a transient empty/partial provider response must
/// never silently wipe a calendar. Held-back deletions are returned from
/// `sync` so the UI can confirm and re-sync with an allow list.
const MASS_DELETE_THRESHOLD: usize = 10;

/// Re-run a FULL windowed Google walk this often. Incremental passes never
/// tombstone occurrences of a master that was deleted or split while our
/// window aged, so a daily full pass re-slides the ±1y window and prunes rows
/// Google no longer returns.
const FULL_RESYNC_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;

/// A syncToken Google rejects (410) within this long of issuing it isn't an
/// expiry: the calendar just doesn't honor its own tokens. Such calendars sync
/// by the daily full walk only (see `Engine::tokens_unreliable`).
const FRESH_TOKEN_MS: i64 = 60 * 60 * 1000;

/// Google's public holiday calendars (`en.french#holiday@group.v.calendar.google.com`)
/// issue a syncToken and then reject it as expired on its first use, so every
/// incremental pass turned into a 410 plus a full re-download.
fn is_google_holiday_calendar(remote_id: &str) -> bool {
    remote_id.ends_with("#holiday@group.v.calendar.google.com")
}

/// The synthetic account local calendars hang off ("On this device").
const LOCAL_ACCOUNT_ID: &str = "local";

/// A sync deletion that tripped the mass-delete guard and was skipped. The UI
/// confirms with the user, then re-syncs with the calendar in the allow list.
#[derive(Debug, Clone)]
pub struct BlockedDelete {
    pub calendar_slug: String,
    pub calendar_name: String,
    pub count: u32,
}

/// Split a composite occurrence id ("<uid>#<recurrence-id>") back into its
/// parts. Non-recurring ids pass through untouched. iCloud/local occurrences
/// carry these so every instance the UI sees is individually addressable.
fn split_occurrence_id(id: &str) -> (&str, Option<&str>) {
    match id.split_once('#') {
        Some((uid, rid)) if !rid.is_empty() => (uid, Some(rid)),
        _ => (id, None),
    }
}

pub struct Engine {
    store: Store,
    creds: CredentialStore,
    /// Live access tokens by account, with the instant they stop being usable.
    ///
    /// Minting one costs two hops (us → the OAuth proxy → Google) and Google
    /// issues them for an hour, so doing it per request made every small read —
    /// availability, a Meet space — wait on an avoidable round trip.
    tokens: std::sync::Mutex<std::collections::HashMap<AccountId, (String, i64)>>,
    /// Google calendars seen rejecting a syncToken right after issuing it, this
    /// session. They skip incremental passes and sync by the daily full walk.
    tokenless_cals: std::sync::Mutex<std::collections::HashSet<CalendarId>>,
}

impl Engine {
    /// Open the engine's store + credential store under `data_dir`.
    pub fn open(data_dir: impl AsRef<Path>) -> Result<Self> {
        let dir = data_dir.as_ref();
        std::fs::create_dir_all(dir)?;
        Ok(Self {
            store: Store::open(dir.join("engine.db"))?,
            creds: CredentialStore::open(dir.join("secrets"))?,
            tokens: Default::default(),
            tokenless_cals: Default::default(),
        })
    }

    pub fn store(&self) -> &Store {
        &self.store
    }

    // --- accounts --------------------------------------------------------

    /// Interactively connect a Google account, persist its own refresh token,
    /// and pull its calendar list. Returns the connected account.
    pub async fn connect_google<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
    ) -> Result<Account> {
        let (account, refresh) = oauth::connect(app).await?;
        self.register_connected(&account, &refresh).await?;
        Ok(account)
    }

    /// Persist a freshly-connected account: store its own refresh token, upsert
    /// the account, and pull its calendar list. Split out so a headless flow
    /// (e.g. the smoke test) can reuse it after driving OAuth itself.
    pub async fn register_connected(&self, account: &Account, refresh: &str) -> Result<()> {
        self.creds.put(&account.id, refresh)?;
        // A reconnect exists to widen what the account may do, so the token from
        // the old grant — which still has the old scopes — must not be reused.
        if let Ok(mut cache) = self.tokens.lock() {
            cache.remove(&account.id);
        }
        self.store.upsert_account(account, Utc::now().timestamp_millis())?;
        self.refresh_calendars(account).await?;
        Ok(())
    }

    /// Interactively connect a Microsoft (Outlook) account via MS Graph,
    /// persist its refresh token, and pull its calendar list.
    pub async fn connect_outlook<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
    ) -> Result<Account> {
        let (account, refresh) = ms::oauth::connect(app).await?;
        self.register_connected(&account, &refresh).await?;
        Ok(account)
    }

    /// Connect an iCloud account with an Apple ID + app-specific password.
    /// Discovery validates the credentials before we persist anything.
    pub async fn connect_icloud(&self, apple_id: &str, app_password: &str) -> Result<Account> {
        let client = CalDavClient::icloud(apple_id, app_password);
        let discovered = client.discover().await?;
        // Identity for organizer/self-matching is the iCloud address (often a
        // @me.com), which can differ from the Apple ID login; the login stays
        // encoded in the account id for CalDAV auth.
        log::info!(
            "icloud connect: login={apple_id} identity={:?} calendar-user-address-set={:?}",
            discovered.identity_email,
            discovered.addresses
        );
        let identity = discovered
            .identity_email
            .unwrap_or_else(|| apple_id.to_string());
        let account = Account {
            id: AccountId(format!("icloud:{apple_id}")),
            provider: Provider::ICloud,
            email: identity.clone(),
            display_name: identity,
            enabled: true,
        };
        self.creds.put(&account.id, app_password)?;
        self.store.upsert_account(&account, Utc::now().timestamp_millis())?;
        self.store_icloud_calendars(&account, discovered.calendars)?;
        Ok(account)
    }

    /// Upsert the calendars CalDAV discovery found for an iCloud account and
    /// return their ids. `selected` only applies to new rows: the upsert keeps
    /// the user's existing choice.
    fn store_icloud_calendars(
        &self,
        account: &Account,
        calendars: Vec<super::caldav::discovery::DiscoveredCalendar>,
    ) -> Result<Vec<CalendarId>> {
        let mut ids = Vec::with_capacity(calendars.len());
        for c in calendars {
            let id = CalendarId(format!("{}::{}", account.id.0, c.href));
            self.store.upsert_calendar(&Calendar {
                id: id.clone(),
                account_id: account.id.clone(),
                remote_id: c.href,
                name: c.display_name,
                color: c.color,
                read_only: c.read_only,
                // CalDAV discovery only walks the user's own home set.
                is_owner: true,
                // CalDAV has no "primary" flag, so every iCloud calendar counts
                // as one. Better than picking one by name and being wrong about
                // which alerts you get.
                is_primary: true,
                teams_provider: None,
                selected: true,
                default_reminders: vec![],
            })?;
            ids.push(id);
        }
        Ok(ids)
    }

    pub fn remove_account(&self, id: &AccountId) -> Result<()> {
        self.creds.delete(id)?;
        if let Ok(mut cache) = self.tokens.lock() {
            cache.remove(id);
        }
        self.store.remove_account(id) // cascades calendars/events/state/outbox
    }

    /// Set a user-chosen label on an account — what the sidebar shows for its
    /// calendar group. Survives reconnects (upsert keeps the stored name).
    pub fn rename_account(&self, id: &AccountId, display_name: &str) -> Result<()> {
        let name = display_name.trim();
        if name.is_empty() {
            return Err(anyhow!("account name can't be empty"));
        }
        self.store.rename_account(id, name)
    }

    /// A refresh token from any connected Google account — the fallback for
    /// app-level Google features (contact autocomplete) when the dedicated
    /// connection isn't set up.
    pub fn any_google_refresh_token(&self) -> Option<String> {
        let accounts = self.store.accounts().ok()?;
        accounts
            .iter()
            .filter(|a| a.provider == Provider::Google)
            .find_map(|a| self.creds.get(&a.id).ok().flatten())
    }

    // --- local calendars ---------------------------------------------------

    /// The synthetic "On this device" account that local calendars belong to,
    /// created on first use.
    fn ensure_local_account(&self) -> Result<Account> {
        let id = AccountId(LOCAL_ACCOUNT_ID.to_string());
        if let Some(existing) = self.store.accounts()?.into_iter().find(|a| a.id == id) {
            return Ok(existing);
        }
        let account = Account {
            id: id.clone(),
            provider: Provider::Local,
            email: String::new(),
            display_name: "On this device".to_string(),
            enabled: true,
        };
        self.store.upsert_account(&account, Utc::now().timestamp_millis())?;
        Ok(account)
    }

    /// Create a device-local calendar (no provider, no sync).
    pub fn create_local_calendar(&self, name: &str, color: Option<&str>) -> Result<Calendar> {
        let name = name.trim();
        if name.is_empty() {
            return Err(anyhow!("calendar name can't be empty"));
        }
        let account = self.ensure_local_account()?;
        let key = format!("{:016x}", rand::random::<u64>());
        let cal = Calendar {
            id: CalendarId(format!("{}::{}", account.id.0, key)),
            account_id: account.id,
            remote_id: key,
            name: name.to_string(),
            color: color.map(str::to_string),
            read_only: false,
            is_owner: true, // created here, by definition
            is_primary: true,
            teams_provider: None,
            selected: true,
            default_reminders: vec![],
        };
        self.store.upsert_calendar(&cal)?;
        Ok(cal)
    }

    /// Delete a local calendar and everything on it. Provider calendars are
    /// managed at the provider and only ever removed by account removal/sync.
    pub fn delete_local_calendar(&self, slug: &str) -> Result<()> {
        let cal = self.calendar_by_slug(slug)?;
        let account = self.account_of(&cal)?;
        if account.provider != Provider::Local {
            return Err(anyhow!("only local calendars can be deleted"));
        }
        self.store.remove_calendar(&cal.id)
    }

    /// An access token for an account, reusing the live one where there is one.
    ///
    /// Kept a minute short of its real expiry so a token can't lapse between the
    /// check here and the request that uses it.
    async fn access_token(&self, id: &AccountId) -> Result<String> {
        const MARGIN_MS: i64 = 60_000;
        let now = Utc::now().timestamp_millis();
        if let Some((token, good_until)) = self.tokens.lock().ok().and_then(|c| c.get(id).cloned())
            && good_until > now
        {
            return Ok(token);
        }

        let refresh = self
            .creds
            .get(id)?
            .ok_or_else(|| anyhow!("no stored credential for {}", id.0))?;
        let (token, ttl_secs) = google_meet::access_token_with_expiry(&refresh).await?;
        if let Ok(mut cache) = self.tokens.lock() {
            cache.insert(id.clone(), (token.clone(), now + ttl_secs * 1000 - MARGIN_MS));
        }
        Ok(token)
    }

    /// Microsoft access token. Graph rotates the refresh token on every
    /// refresh — persist the replacement or the account silently signs out.
    async fn ms_access_token(&self, id: &AccountId) -> Result<String> {
        let refresh = self
            .creds
            .get(id)?
            .ok_or_else(|| anyhow!("no stored credential for {}", id.0))?;
        let tokens = ms::oauth::refresh_tokens(&refresh).await?;
        if !tokens.refresh.is_empty() && tokens.refresh != refresh {
            self.creds.put(id, &tokens.refresh)?;
        }
        Ok(tokens.access)
    }

    /// Refresh the account's calendar list into the store.
    async fn refresh_calendars(&self, account: &Account) -> Result<()> {
        let mut kept: Vec<CalendarId> = Vec::new();
        match account.provider {
            Provider::Google => {
                let client = GoogleClient::new(self.access_token(&account.id).await?);
                for rc in client.list_calendars().await? {
                    // Skip Google's synthetic contacts-birthdays calendar —
                    // noise for a work calendar, and its events can't be
                    // edited or responded to anyway.
                    if rc.remote_id.ends_with("#contacts@group.v.calendar.google.com") {
                        continue;
                    }
                    let id = CalendarId(format!("{}::{}", account.id.0, rc.remote_id));
                    self.store.upsert_calendar(&Calendar {
                        id: id.clone(),
                        account_id: account.id.clone(),
                        remote_id: rc.remote_id,
                        name: rc.name,
                        color: rc.color,
                        read_only: rc.read_only,
                        is_owner: rc.is_owner,
                        is_primary: rc.is_primary,
                        teams_provider: None,
                        selected: true,
                        default_reminders: rc.default_reminders,
                    })?;
                    kept.push(id);
                }
            }
            Provider::Outlook => {
                let client = GraphClient::new(self.ms_access_token(&account.id).await?);
                for rc in client.list_calendars().await? {
                    let id = CalendarId(format!("{}::{}", account.id.0, rc.remote_id));
                    self.store.upsert_calendar(&Calendar {
                        id: id.clone(),
                        account_id: account.id.clone(),
                        remote_id: rc.remote_id,
                        name: rc.name,
                        color: rc.color,
                        read_only: rc.read_only,
                        // Graph's calendar list doesn't distinguish owned from
                        // shared here; treating them as owned keeps today's
                        // behaviour rather than silently muting alerts.
                        is_owner: true,
                        is_primary: rc.is_primary,
                        teams_provider: rc.teams_provider,
                        selected: true,
                        default_reminders: vec![],
                    })?;
                    kept.push(id);
                }
            }
            Provider::ICloud => {
                let password = self
                    .creds
                    .get(&account.id)?
                    .ok_or_else(|| anyhow!("no stored password for {}", account.email))?;
                let client = CalDavClient::icloud(icloud_login(account), &password);
                // Discovery either returns the whole home set or fails, so a
                // network error never reaches the removal below.
                let discovered = client.discover().await?;
                kept = self.store_icloud_calendars(account, discovered.calendars)?;
            }
            // Local calendars are user-managed.
            Provider::Local => return Ok(()),
        }
        // Drop calendars the account no longer has (deleted/unsubscribed at
        // the provider); their events cascade away.
        self.store.remove_calendars_not_in(&account.id, &kept)?;
        Ok(())
    }

    // --- sync ------------------------------------------------------------

    /// Sync every connected account's selected calendars (Google incrementally,
    /// iCloud via CTag-gated windowed CalDAV). `allow_mass_delete` lists
    /// calendar slugs whose large pull-side deletions the user has confirmed;
    /// returns the deletions that were blocked pending confirmation.
    pub async fn sync_all(&self, allow_mass_delete: &[String]) -> Result<Vec<BlockedDelete>> {
        let mut blocked = Vec::new();
        for account in self.store.accounts()? {
            // A disabled account keeps its data and credentials but is left
            // alone until re-enabled.
            if !account.enabled {
                continue;
            }
            let result = match account.provider {
                Provider::Google => self.sync_google_account(&account, allow_mass_delete).await,
                Provider::ICloud => self.sync_icloud_account(&account, allow_mass_delete).await,
                Provider::Outlook => self.sync_outlook_account(&account, allow_mass_delete).await,
                // Local calendars have no remote to sync.
                Provider::Local => Ok(Vec::new()),
            };
            match result {
                Ok(mut b) => blocked.append(&mut b),
                // One account's failure never blocks the others.
                Err(e) => log::warn!("engine: sync failed for {}: {e}", account.email),
            }
        }
        Ok(blocked)
    }

    // --- iCloud (CalDAV) -------------------------------------------------

    async fn sync_icloud_account(
        &self,
        account: &Account,
        allow_mass_delete: &[String],
    ) -> Result<Vec<BlockedDelete>> {
        use futures::stream::{self, StreamExt};

        // Re-discover calendars each sync, like Google and Outlook: calendars
        // added or deleted in iCloud appear or go away without a reconnect.
        if let Err(e) = self.refresh_calendars(account).await {
            log::warn!("engine: refresh_calendars failed for {}: {e}", account.email);
        }

        let password = self
            .creds
            .get(&account.id)?
            .ok_or_else(|| anyhow!("no stored password for {}", account.email))?;
        let client = CalDavClient::icloud(icloud_login(account), &password);
        let calendars: Vec<Calendar> = self
            .store
            .calendars()?
            .into_iter()
            .filter(|c| c.account_id == account.id && c.selected)
            .collect();

        let blocked: Vec<Option<BlockedDelete>> = stream::iter(calendars)
            .map(|cal| {
                let client = &client;
                let allowed = allow_mass_delete.contains(&cal.id.0);
                async move {
                    match self.sync_icloud_calendar(client, &cal, allowed).await {
                        Ok(b) => b,
                        Err(e) => {
                            log::warn!("engine: icloud sync failed for {}: {e}", cal.name);
                            None
                        }
                    }
                }
            })
            .buffer_unordered(Self::SYNC_CONCURRENCY)
            .collect()
            .await;
        Ok(blocked.into_iter().flatten().collect())
    }

    async fn sync_icloud_calendar(
        &self,
        client: &CalDavClient,
        cal: &Calendar,
        allow_mass_delete: bool,
    ) -> Result<Option<BlockedDelete>> {
        // CTag gate: skip entirely when nothing in the collection changed.
        let state = self.store.sync_state(&cal.id)?;
        let ctag = client.get_ctag(&cal.remote_id).await?;
        if ctag.is_some() && ctag == state.ctag {
            return Ok(None);
        }

        let now = Utc::now();
        let from = now - Duration::days(WINDOW_DAYS);
        let to = now + Duration::days(WINDOW_DAYS);
        let (from_ms, to_ms) = (from.timestamp_millis(), to.timestamp_millis());
        let start = from.format("%Y%m%dT%H%M%SZ").to_string();
        let end = to.format("%Y%m%dT%H%M%SZ").to_string();

        let resources = client.calendar_query(&cal.remote_id, &start, &end).await?;

        // Parse each resource's VCALENDAR, expanding recurring masters into
        // per-occurrence records within the window.
        let mut records: Vec<EventRecord> = Vec::new();
        for res in &resources {
            let Some(ics) = res.calendar_data.as_deref() else {
                continue;
            };
            for vevent in ical::parse_vevents(ics) {
                if vevent.rrule.is_some() {
                    let mut occ = recur::expand(&vevent, &cal.id, from_ms, to_ms);
                    for r in &mut occ {
                        r.etag = res.etag.clone();
                    }
                    records.extend(occ);
                } else if let Some(mut rec) = ical::to_record(&vevent, &cal.id) {
                    rec.etag = res.etag.clone();
                    records.push(rec);
                }
            }
        }

        // Mass-delete guard: a calendar-query has no per-item tombstones, so
        // the windowed replace below infers deletions. A transient empty or
        // partial response would read as "everything vanished" — when most of
        // the stored window would go at once, keep the data, keep the old
        // ctag (so the next sync retries), and surface it for confirmation.
        let existing =
            self.store
                .events_in_range(std::slice::from_ref(&cal.id), from_ms, to_ms)?;
        let incoming: std::collections::HashSet<(String, String)> = records
            .iter()
            .map(|r| (r.uid.clone(), r.recurrence_id.clone().unwrap_or_default()))
            .collect();
        let stale = existing
            .iter()
            .filter(|r| !incoming.contains(&(r.uid.clone(), r.recurrence_id.clone().unwrap_or_default())))
            .count();
        if !allow_mass_delete && stale >= MASS_DELETE_THRESHOLD && stale * 2 > existing.len() {
            reconcile_events(&self.store, &records)?; // still take upserts
            return Ok(Some(BlockedDelete {
                calendar_slug: cal.id.0.clone(),
                calendar_name: cal.name.clone(),
                count: stale as u32,
            }));
        }

        // Windowed replace: clear the window, then insert the current set — a
        // calendar-query has no per-item tombstones, so this drops deletions.
        self.store.delete_events_in_range(&cal.id, from_ms, to_ms)?;
        reconcile_events(&self.store, &records)?;
        advance_cursor(&self.store, &cal.id, None, ctag, now.timestamp_millis())?;
        Ok(None)
    }

    /// Force-refresh one iCloud calendar from the server right now (used after
    /// a series edit so the stored occurrences reflect the new resource state).
    /// Drops the ctag first so the gate can't skip, and bypasses the guard —
    /// the change being pulled is one the user just made.
    async fn resync_icloud_calendar(&self, client: &CalDavClient, cal: &Calendar) -> Result<()> {
        let mut state = self.store.sync_state(&cal.id)?;
        state.ctag = None;
        self.store.put_sync_state(&cal.id, &state)?;
        self.sync_icloud_calendar(client, cal, true).await.map(|_| ())
    }

    /// People search across every connected Outlook account, for contact
    /// autocomplete. One account failing never hides the others' results.
    /// Gated by the Outlook contacts feature toggle.
    pub async fn search_outlook_contacts(
        &self,
        query: &str,
    ) -> Result<Vec<(Option<String>, String)>> {
        if !solstice_config::SolsticeConfig::load().outlook_contacts_enabled {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        for account in self.store.accounts()? {
            if account.provider != Provider::Outlook {
                continue;
            }
            // One account's expired/revoked token must not hide the others'
            // results: skip it, like a failed search.
            let token = match self.ms_access_token(&account.id).await {
                Ok(t) => t,
                Err(e) => {
                    log::warn!("outlook people search skipped for {}: {e}", account.email);
                    continue;
                }
            };
            let client = GraphClient::new(token);
            match client.search_people(query).await {
                Ok(mut people) => out.append(&mut people),
                Err(e) => log::warn!("outlook people search failed for {}: {e}", account.email),
            }
        }
        Ok(out)
    }

    // --- Microsoft Outlook (MS Graph) --------------------------------------

    async fn sync_outlook_account(
        &self,
        account: &Account,
        allow_mass_delete: &[String],
    ) -> Result<Vec<BlockedDelete>> {
        use futures::stream::{self, StreamExt};

        // Re-list calendars each sync, like Google: new or renamed calendars
        // appear, and each one's Teams ability (teams_provider) stays current.
        if let Err(e) = self.refresh_calendars(account).await {
            log::warn!("engine: refresh_calendars failed for {}: {e}", account.email);
        }

        let client = GraphClient::new(self.ms_access_token(&account.id).await?);
        let calendars: Vec<Calendar> = self
            .store
            .calendars()?
            .into_iter()
            .filter(|c| c.account_id == account.id && c.selected)
            .collect();

        let blocked: Vec<Option<BlockedDelete>> = stream::iter(calendars)
            .map(|cal| {
                let client = &client;
                let allowed = allow_mass_delete.contains(&cal.id.0);
                async move {
                    match self.sync_outlook_calendar(client, &cal, allowed).await {
                        Ok(b) => b,
                        Err(e) => {
                            log::warn!("engine: outlook sync failed for {}: {e}", cal.name);
                            None
                        }
                    }
                }
            })
            .buffer_unordered(Self::SYNC_CONCURRENCY)
            .collect()
            .await;
        Ok(blocked.into_iter().flatten().collect())
    }

    /// Windowed replace, like iCloud: `calendarView` returns the expanded
    /// occurrences inside the window with no per-item tombstones, so deletions
    /// are inferred by replacement — with the same mass-delete guard.
    async fn sync_outlook_calendar(
        &self,
        client: &GraphClient,
        cal: &Calendar,
        allow_mass_delete: bool,
    ) -> Result<Option<BlockedDelete>> {
        let now = Utc::now();
        let from = now - Duration::days(WINDOW_DAYS);
        let to = now + Duration::days(WINDOW_DAYS);
        let (from_ms, to_ms) = (from.timestamp_millis(), to.timestamp_millis());
        let start = from.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let end = to.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);

        let records = client.calendar_view(&cal.id, &cal.remote_id, &start, &end).await?;

        let existing =
            self.store
                .events_in_range(std::slice::from_ref(&cal.id), from_ms, to_ms)?;
        let incoming: std::collections::HashSet<(String, String)> = records
            .iter()
            .map(|r| (r.uid.clone(), r.recurrence_id.clone().unwrap_or_default()))
            .collect();
        let stale = existing
            .iter()
            .filter(|r| !incoming.contains(&(r.uid.clone(), r.recurrence_id.clone().unwrap_or_default())))
            .count();
        if !allow_mass_delete && stale >= MASS_DELETE_THRESHOLD && stale * 2 > existing.len() {
            reconcile_events(&self.store, &records)?; // still take upserts
            return Ok(Some(BlockedDelete {
                calendar_slug: cal.id.0.clone(),
                calendar_name: cal.name.clone(),
                count: stale as u32,
            }));
        }

        self.store.delete_events_in_range(&cal.id, from_ms, to_ms)?;
        reconcile_events(&self.store, &records)?;
        advance_cursor(&self.store, &cal.id, None, None, now.timestamp_millis())?;
        Ok(None)
    }

    /// How many calendars to sync concurrently per account. Bounded so a
    /// 20-calendar account doesn't fire 20 simultaneous request chains at
    /// Google (rate limits) while still cutting the initial full sync from
    /// tens of seconds to a few.
    const SYNC_CONCURRENCY: usize = 12;

    async fn sync_google_account(
        &self,
        account: &Account,
        allow_mass_delete: &[String],
    ) -> Result<Vec<BlockedDelete>> {
        use futures::stream::{self, StreamExt};

        // Re-list calendars each sync so new/renamed calendars and, importantly,
        // their defaultReminders stay current (used to resolve useDefault events).
        if let Err(e) = self.refresh_calendars(account).await {
            log::warn!("engine: refresh_calendars failed for {}: {e}", account.email);
        }

        let client = GoogleClient::new(self.access_token(&account.id).await?);
        let calendars: Vec<Calendar> = self
            .store
            .calendars()?
            .into_iter()
            .filter(|c| c.account_id == account.id && c.selected)
            .collect();

        let blocked: Vec<Option<BlockedDelete>> = stream::iter(calendars)
            .map(|cal| {
                let client = &client;
                let allowed = allow_mass_delete.contains(&cal.id.0);
                async move {
                    match self.sync_calendar(client, &cal, allowed).await {
                        Ok(b) => b,
                        Err(e) => {
                            log::warn!("engine: sync failed for calendar {}: {e}", cal.name);
                            None
                        }
                    }
                }
            })
            .buffer_unordered(Self::SYNC_CONCURRENCY)
            .collect()
            .await;
        Ok(blocked.into_iter().flatten().collect())
    }

    async fn sync_calendar(
        &self,
        client: &GoogleClient,
        cal: &Calendar,
        allow_mass_delete: bool,
    ) -> Result<Option<BlockedDelete>> {
        let state = self.store.sync_state(&cal.id)?;
        // Periodic full walk: re-slides the ±1y window and prunes rows Google
        // no longer returns (deleted masters, split/shortened series) that
        // incremental passes never tombstone.
        let now_ms = Utc::now().timestamp_millis();
        let full_due = state
            .last_full_sync_ms
            .map(|t| now_ms - t >= FULL_RESYNC_INTERVAL_MS)
            .unwrap_or(true);
        if !full_due && self.tokens_unreliable(cal) {
            // Its tokens would only 410; the daily full walk keeps it current.
            return Ok(None);
        }
        let token = if full_due { None } else { state.sync_token };
        match self.sync_pass(client, cal, token.as_deref(), allow_mass_delete).await {
            Ok(b) => Ok(b),
            // A 410 means the stored syncToken expired — clear it and do one
            // full windowed pass to re-baseline.
            Err(e) if token.is_some() && super::http_status(&e) == Some(410) => {
                let fresh = state
                    .last_synced_ms
                    .is_some_and(|t| now_ms - t < FRESH_TOKEN_MS);
                if fresh {
                    log::info!(
                        "engine: {} rejected a fresh syncToken; full walk once a day from now on",
                        cal.name
                    );
                    self.tokenless_cals
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .insert(cal.id.clone());
                } else {
                    log::info!("engine: syncToken expired for {}, full resync", cal.name);
                }
                clear_cursor_for_full_resync(&self.store, &cal.id)?;
                self.sync_pass(client, cal, None, allow_mass_delete).await
            }
            Err(e) => Err(e),
        }
    }

    /// Whether `cal` can't be synced incrementally: a Google holiday calendar,
    /// or one that rejected a fresh syncToken earlier this session.
    fn tokens_unreliable(&self, cal: &Calendar) -> bool {
        is_google_holiday_calendar(&cal.remote_id)
            || self
                .tokenless_cals
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .contains(&cal.id)
    }

    /// One walk of a calendar: pages through `events.list` (incremental when a
    /// token is given, otherwise a full window), reconciles each page, and
    /// stores the new cursor when the walk completes.
    async fn sync_pass(
        &self,
        client: &GoogleClient,
        cal: &Calendar,
        sync_token: Option<&str>,
        allow_mass_delete: bool,
    ) -> Result<Option<BlockedDelete>> {
        let now = Utc::now();
        let (wmin, wmax);
        let window = if sync_token.is_none() {
            wmin = (now - Duration::days(WINDOW_DAYS)).to_rfc3339();
            wmax = (now + Duration::days(WINDOW_DAYS)).to_rfc3339();
            Some((wmin.as_str(), wmax.as_str()))
        } else {
            None
        };

        // On a full (windowed) resync, Google only returns *live* instances —
        // it doesn't tombstone occurrences that vanished while our syncToken was
        // expired (a cancelled or shortened series). So track everything the
        // walk returns and prune any in-window row Google no longer lists.
        // Incremental passes don't need this: they carry explicit cancellations.
        let full_resync = window.is_some();
        let mut seen: std::collections::HashSet<(String, String)> = std::collections::HashSet::new();

        let mut page_token: Option<String> = None;
        loop {
            let page = client
                .list_events(
                    &cal.id,
                    &cal.remote_id,
                    sync_token,
                    page_token.as_deref(),
                    window,
                    &cal.default_reminders,
                )
                .await?;
            if full_resync {
                for e in &page.events {
                    seen.insert((e.uid.clone(), e.recurrence_id.clone().unwrap_or_default()));
                }
            }
            reconcile_events(&self.store, &page.events)?;
            if let Some(tok) = page.next_sync_token {
                advance_cursor(&self.store, &cal.id, Some(tok), None, now.timestamp_millis())?;
            }
            match page.next_page_token {
                Some(pt) => page_token = Some(pt),
                None => break,
            }
        }

        // Prune stale rows the full walk didn't return (reached only after every
        // page succeeded, so `seen` is complete and we never over-delete).
        if full_resync {
            let from_ms = (now - Duration::days(WINDOW_DAYS)).timestamp_millis();
            let to_ms = (now + Duration::days(WINDOW_DAYS)).timestamp_millis();
            let existing =
                self.store
                    .events_in_range(std::slice::from_ref(&cal.id), from_ms, to_ms)?;
            let stale: Vec<(String, String)> = existing
                .iter()
                .filter_map(|rec| {
                    let rid = rec.recurrence_id.clone().unwrap_or_default();
                    (!seen.contains(&(rec.uid.clone(), rid.clone())))
                        .then(|| (rec.uid.clone(), rid))
                })
                .collect();
            // Mass-delete guard: an API hiccup returning empty/short pages
            // would read as "everything vanished". Keep the rows, drop the
            // cursor (so the next sync walks fully again), and surface it.
            if !allow_mass_delete
                && stale.len() >= MASS_DELETE_THRESHOLD
                && stale.len() * 2 > existing.len()
            {
                clear_cursor_for_full_resync(&self.store, &cal.id)?;
                return Ok(Some(BlockedDelete {
                    calendar_slug: cal.id.0.clone(),
                    calendar_name: cal.name.clone(),
                    count: stale.len() as u32,
                }));
            }
            for (uid, rid) in stale {
                self.store.delete_event(&cal.id, &uid, Some(&rid))?;
            }
            // Record the completed full walk so the daily re-slide is paced.
            let mut state = self.store.sync_state(&cal.id)?;
            state.last_full_sync_ms = Some(now.timestamp_millis());
            self.store.put_sync_state(&cal.id, &state)?;
        }
        Ok(None)
    }

    // --- create ----------------------------------------------------------

    /// Create an event on the calendar's provider, store it, and return it in
    /// the UI's shape. Google → events.insert (sends invites); iCloud → CalDAV
    /// PUT of a fresh VEVENT.
    pub async fn create_event(&self, input: CreateEventInput) -> Result<CalendarEvent> {
        let cal = self
            .store
            .calendars()?
            .into_iter()
            .find(|c| c.id.0 == input.calendar_slug)
            .ok_or_else(|| anyhow!("calendar not found: {}", input.calendar_slug))?;
        let account = self
            .store
            .accounts()?
            .into_iter()
            .find(|a| a.id == cal.account_id)
            .ok_or_else(|| anyhow!("account not found"))?;

        let record = match account.provider {
            Provider::Google => {
                let client = GoogleClient::new(self.access_token(&account.id).await?);
                let created = client
                    .insert_event(&cal.remote_id, &write::google_event_body(&input))
                    .await?;
                let mapped = super::google::api::map_event(&created, &cal.id, &cal.default_reminders)
                    .ok_or_else(|| anyhow!("could not map created event"))?;
                // A recurring event is stored by Google as a single master; our
                // sync re-fetches it expanded into per-occurrence instances
                // (singleEvents=true). Upserting the master row here would render
                // a duplicate on top of the first expanded occurrence, so skip
                // the store write and let a sync populate the occurrences.
                let is_recurring = created
                    .get("recurrence")
                    .and_then(|r| r.as_array())
                    .map(|a| {
                        a.iter().any(|x| {
                            x.as_str()
                                .map(|s| s.to_ascii_uppercase().starts_with("RRULE"))
                                .unwrap_or(false)
                        })
                    })
                    .unwrap_or(false);
                if is_recurring {
                    self.sync_google_account(&account, &[]).await?;
                    return Ok(to_rpc_event(&mapped, &cal.id.0));
                }
                mapped
            }
            Provider::Outlook => {
                let client = GraphClient::new(self.ms_access_token(&account.id).await?);
                // Ask for Teams the way this calendar's mailbox allows (see
                // Calendar::teams_provider), and not at all where it can't.
                let teams = cal.teams_provider.as_deref().filter(|_| input.create_teams_meeting);
                let body = ms::api::graph_event_body(&input, teams).ok_or_else(|| {
                    anyhow!("this recurrence isn't supported on Outlook calendars yet")
                })?;
                let created = client.insert_event(&cal.remote_id, &body).await?;
                if teams.is_some() && !created["onlineMeeting"]["joinUrl"].is_string() {
                    log::warn!("engine: Graph created the event without the Teams link asked for");
                }
                let mapped = ms::api::map_event(&created, &cal.id)
                    .ok_or_else(|| anyhow!("could not map created event"))?;
                // A recurring create returns the series master; sync expands it
                // into per-occurrence rows instead of upserting the master.
                if !created["recurrence"].is_null() {
                    self.sync_outlook_account(&account, &[]).await?;
                    return Ok(to_rpc_event(&mapped, &cal.id.0));
                }
                mapped
            }
            Provider::Local => {
                let uid = format!("{:016x}-local", rand::random::<u64>());
                let dtstamp = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
                let ics = write::build_ics(&uid, &input, &dtstamp, None);
                return self.store_local_event(&cal, &uid, &ics);
            }
            Provider::ICloud => {
                let password = self
                    .creds
                    .get(&account.id)?
                    .ok_or_else(|| anyhow!("no stored password for {}", account.email))?;
                let client = CalDavClient::icloud(icloud_login(&account), &password);
                let uid = format!("{:016x}-solstice", rand::random::<u64>());
                let dtstamp = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
                let ics = write::build_ics(&uid, &input, &dtstamp, Some(&account.email));
                let etag = client.put_ics(&cal.remote_id, &uid, &ics).await?;
                // Diagnostic: re-fetch and log iCloud's per-attendee
                // SCHEDULE-STATUS so we can see whether it attempted delivery
                // (1.x delivered / 5.x failed / absent = not attempted).
                if !input.attendees.is_empty()
                    && let Ok((raw, _)) = client.get_ics(&cal.remote_id, &uid).await
                {
                    let statuses: Vec<&str> = raw
                        .lines()
                        .filter(|l| l.to_ascii_uppercase().contains("SCHEDULE-STATUS"))
                        .collect();
                    // iCloud's implicit scheduling (on PUT) delivers invites
                    // to genuinely-external attendees; SCHEDULE-STATUS 1.x
                    // confirms delivery. (Self-alias attendees are correctly
                    // skipped — nothing to send.)
                    for s in &statuses {
                        log::info!("icloud schedule [{uid}]: {}", s.trim());
                    }
                }
                let mut rec = super::caldav::ical::parse_vevents(&ics)
                    .first()
                    .and_then(|v| super::caldav::ical::to_record(v, &cal.id))
                    .ok_or_else(|| anyhow!("could not build event record"))?;
                rec.etag = etag;
                rec
            }
        };

        self.store.upsert_event(&record)?;
        Ok(to_rpc_event(&record, &cal.id.0))
    }

    /// Update an event (Google patch / iCloud PUT-replace). A move to another
    /// calendar (new_calendar_slug) is done as delete-from-old + create-in-new,
    /// which works across providers.
    pub async fn update_event(&self, input: UpdateEventInput) -> Result<()> {
        // Move: recreate on the target, remove from the source.
        if let Some(dest) = input.new_calendar_slug.clone().filter(|d| *d != input.calendar_slug) {
            self.create_event(update_to_create(&input, &dest)).await?;
            return self.delete_event(&input.calendar_slug, &input.id).await;
        }

        let cal = self.calendar_by_slug(&input.calendar_slug)?;
        let account = self.account_of(&cal)?;
        let create_like = update_to_create(&input, &input.calendar_slug);

        let record = match account.provider {
            Provider::Google => {
                let client = GoogleClient::new(self.access_token(&account.id).await?);
                // patch, not insert: google_patch_body sends explicit clears so
                // removing guests/conference/description actually takes effect.
                let updated = client
                    .patch_event(
                        &cal.remote_id,
                        &input.id,
                        &write::google_patch_body(
                            &create_like,
                            write::PatchClears {
                                recurrence: input.clear_recurrence,
                                conference: input.clear_conference,
                            },
                        ),
                    )
                    .await?;
                let is_recurring = updated
                    .get("recurrence")
                    .and_then(|r| r.as_array())
                    .map(|a| {
                        a.iter().any(|x| {
                            x.as_str()
                                .map(|s| s.to_ascii_uppercase().starts_with("RRULE"))
                                .unwrap_or(false)
                        })
                    })
                    .unwrap_or(false);
                // Stored rows are keyed by iCalUID, not the event id.
                let uid = updated["iCalUID"]
                    .as_str()
                    .or_else(|| updated["id"].as_str())
                    .unwrap_or(&input.id);
                // Flattening a series leaves its expanded occurrence rows
                // behind, so they go — but the replacement is written from the
                // patch response we already hold, NOT fetched by a sync.
                // events.list with a syncToken doesn't reliably include a write
                // made a moment earlier, so syncing here dropped the event out
                // of the app entirely until some later sync brought it back.
                if input.clear_recurrence {
                    self.store.delete_event(&cal.id, uid, None)?;
                    let record =
                        super::google::api::map_event(&updated, &cal.id, &cal.default_reminders)
                            .ok_or_else(|| anyhow!("could not map flattened event"))?;
                    log::info!("update_event: flattened series uid={uid} to a single event");
                    self.store.upsert_event(&record)?;
                    return Ok(());
                }
                // If the patch turned this into (or kept it as) a recurring
                // master, don't upsert the master row — it would duplicate the
                // first expanded occurrence. Sync to (re)expand the instances.
                if is_recurring {
                    self.store.delete_event(&cal.id, uid, None)?;
                    self.sync_google_account(&account, &[]).await?;
                    return Ok(());
                }
                super::google::api::map_event(&updated, &cal.id, &cal.default_reminders)
                    .ok_or_else(|| anyhow!("could not map updated event"))?
            }
            Provider::Outlook => {
                let client = GraphClient::new(self.ms_access_token(&account.id).await?);
                // patch, not insert: graph_patch_body sends explicit clears so
                // removals (guests, Teams link, description) take effect.
                let body = ms::api::graph_patch_body(
                    &create_like,
                    cal.teams_provider.as_deref().filter(|_| create_like.create_teams_meeting),
                    input.clear_recurrence,
                )
                .ok_or_else(|| {
                        anyhow!("this recurrence isn't supported on Outlook calendars yet")
                    })?;
                // Patching an occurrence id turns the patch into a series
                // exception server-side; patching a master rewrites the series.
                let updated = client.patch_event(&input.id, &body).await?;
                let touched_series = !updated["recurrence"].is_null()
                    || updated["type"].as_str() == Some("seriesMaster");
                let uid = updated["iCalUId"]
                    .as_str()
                    .or_else(|| updated["id"].as_str())
                    .unwrap_or(&input.id);
                // Same as Google: write the flattened event from the response
                // rather than trusting a refetch to have caught up.
                if input.clear_recurrence {
                    self.store.delete_event(&cal.id, uid, None)?;
                    let record = ms::api::map_event(&updated, &cal.id)
                        .ok_or_else(|| anyhow!("could not map flattened event"))?;
                    self.store.upsert_event(&record)?;
                    return Ok(());
                }
                if touched_series {
                    self.store.delete_event(&cal.id, uid, None)?;
                    self.sync_outlook_account(&account, &[]).await?;
                    return Ok(());
                }
                ms::api::map_event(&updated, &cal.id)
                    .ok_or_else(|| anyhow!("could not map updated event"))?
            }
            Provider::Local => {
                let (uid, rid) = split_occurrence_id(&input.id);
                let dtstamp = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
                let ics = match (rid, self.store.local_master(&cal.id, uid)?) {
                    // "This event" on a local series: upsert an override into
                    // the stored master document.
                    (Some(rid), Some(master_ics)) => {
                        edit::upsert_override(&master_ics, uid, rid, &create_like, &dtstamp, None)
                    }
                    // "All events": rebuild the master, keeping overrides.
                    (None, Some(master_ics)) => {
                        edit::rebuild_master(&master_ics, uid, &create_like, &dtstamp, None)
                    }
                    // Plain non-recurring event (possibly gaining a recurrence).
                    (_, None) => write::build_ics(uid, &create_like, &dtstamp, None),
                };
                self.store_local_event(&cal, uid, &ics)?;
                return Ok(());
            }
            Provider::ICloud => {
                let password = self.icloud_password(&account)?;
                let client = CalDavClient::icloud(icloud_login(&account), &password);
                let dtstamp = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
                let (uid, rid) = split_occurrence_id(&input.id);

                // A recurring series needs a structural edit of the existing
                // resource, never a whole-document replace (which would erase
                // the RRULE and the other occurrences). Only a genuine 404/410
                // means "no existing resource": any other GET failure (timeout,
                // 5xx) must abort, or a series would be replaced by one event.
                let existing = match client.get_ics(&cal.remote_id, uid).await {
                    Ok(found) => Some(found),
                    Err(e) if super::is_not_found(&e) => None,
                    Err(e) => return Err(e),
                };
                let is_series = existing
                    .as_ref()
                    .map(|(raw, _)| ical::parse_vevents(raw).iter().any(|v| v.rrule.is_some()))
                    .unwrap_or(false);
                if is_series {
                    let (raw, etag) = existing.unwrap();
                    let updated_ics = match rid {
                        // "This event": override VEVENT with RECURRENCE-ID.
                        Some(rid) => edit::upsert_override(
                            &raw,
                            uid,
                            rid,
                            &create_like,
                            &dtstamp,
                            Some(&account.email),
                        ),
                        // "All events": rebuild the master, keep overrides.
                        None => edit::rebuild_master(
                            &raw,
                            uid,
                            &create_like,
                            &dtstamp,
                            Some(&account.email),
                        ),
                    };
                    client
                        .put_ics_if_match(&cal.remote_id, uid, &updated_ics, etag.as_deref())
                        .await?;
                    // Re-pull this calendar so stored occurrences match the
                    // edited series (expansion, overrides, exdates).
                    self.resync_icloud_calendar(&client, &cal).await?;
                    return Ok(());
                }

                // Non-recurring: whole-resource PUT. input.id is the UID for
                // iCloud events. If-Match the fetched ETag (when there was one)
                // so a concurrent server-side change is detected, not clobbered.
                let known_etag = existing.as_ref().and_then(|(_, etag)| etag.as_deref());
                let ics = write::build_ics(uid, &create_like, &dtstamp, Some(&account.email));
                let etag = client
                    .put_ics_if_match(&cal.remote_id, uid, &ics, known_etag)
                    .await?;
                let mut rec = super::caldav::ical::parse_vevents(&ics)
                    .first()
                    .and_then(|v| super::caldav::ical::to_record(v, &cal.id))
                    .ok_or_else(|| anyhow!("could not build event record"))?;
                rec.etag = etag;
                rec
            }
        };
        self.store.upsert_event(&record)?;
        Ok(())
    }

    /// Delete an event (Google delete / iCloud DELETE / local store removal)
    /// and drop it from the store. A composite occurrence id ("<uid>#<rid>")
    /// on iCloud/local deletes just that instance by EXDATE-ing the master.
    pub async fn delete_event(&self, calendar_slug: &str, event_id: &str) -> Result<()> {
        let cal = self.calendar_by_slug(calendar_slug)?;
        let account = self.account_of(&cal)?;
        let deleted = match account.provider {
            Provider::Google => {
                let client = GoogleClient::new(self.access_token(&account.id).await?);
                client.delete_event(&cal.remote_id, event_id).await
            }
            // Graph event ids address occurrences directly: deleting an
            // occurrence id cancels just that instance, a master id the series.
            Provider::Outlook => {
                let client = GraphClient::new(self.ms_access_token(&account.id).await?);
                client.delete_event(event_id).await
            }
            Provider::Local => {
                let (uid, rid) = split_occurrence_id(event_id);
                match (rid, self.store.local_master(&cal.id, uid)?) {
                    (Some(rid), Some(master_ics)) => {
                        // Delete one occurrence: EXDATE it on the stored master
                        // and re-expand.
                        let updated = edit::exdate_occurrence(&master_ics, rid);
                        self.store_local_event(&cal, uid, &updated)?;
                    }
                    _ => {
                        // Whole event / whole series.
                        self.store.delete_event(&cal.id, uid, None)?;
                        self.store.delete_local_master(&cal.id, uid)?;
                    }
                }
                return Ok(());
            }
            Provider::ICloud => {
                let password = self.icloud_password(&account)?;
                let client = CalDavClient::icloud(icloud_login(&account), &password);
                let (uid, rid) = split_occurrence_id(event_id);
                if let Some(rid) = rid {
                    // Delete one occurrence of a series: EXDATE it on the
                    // master (dropping any override), then PUT the resource.
                    let (raw, etag) = client.get_ics(&cal.remote_id, uid).await?;
                    let updated = edit::exdate_occurrence(&raw, rid);
                    client
                        .put_ics_if_match(&cal.remote_id, uid, &updated, etag.as_deref())
                        .await?;
                    self.store.delete_event(&cal.id, uid, Some(rid))?;
                    return Ok(());
                }
                client.delete_resource(&cal.remote_id, uid).await
            }
        };
        // A 404/410 (already gone) or 403 (a read-only room/resource calendar
        // you don't own — the booking was already cancelled when the organizer
        // deleted the event) still means the local copy is stale and should be
        // dropped. Genuine failures (network / 5xx) propagate so the delete can
        // be retried instead of silently diverging from the provider.
        if let Err(e) = deleted {
            if !matches!(super::http_status(&e), Some(403 | 404 | 410)) {
                return Err(e);
            }
            log::info!("delete_event: provider delete not applicable ({e}); removing local copy");
        }
        // Remove the event everywhere it's mirrored — the organizer's copy and
        // any room (resource-calendar) copies share the same id.
        self.store.delete_event_everywhere(event_id)?;
        Ok(())
    }

    /// Fetch a single event from the provider, with its recurrence (RRULE)
    /// populated — used by the UI to edit a whole recurring series ("all
    /// events") by reading the master. Read-only.
    /// Availability for a list of addresses, asked through the account that owns
    /// `calendar_slug` — availability is only ever visible *to somebody*, and the
    /// answer differs by who is asking.
    ///
    /// Google only. Graph's `getSchedule` needs no more than the scope we already
    /// request, so Outlook is a small addition once an account can connect; iCloud
    /// rejected the standard CalDAV free/busy request outright, so there is no
    /// path there. Everyone else comes back not-visible rather than pretending
    /// they're free.
    pub async fn availability(
        &self,
        calendar_slug: &str,
        emails: &[String],
        from_ms: i64,
        to_ms: i64,
    ) -> Result<Vec<super::google::api::PersonBusy>> {
        let cal = self.calendar_by_slug(calendar_slug)?;
        let account = self.account_of(&cal)?;
        if account.provider != Provider::Google {
            log::debug!(
                "availability: {calendar_slug} is {:?} — no free/busy source",
                account.provider
            );
            return Ok(emails
                .iter()
                .map(|email| super::google::api::PersonBusy {
                    email: email.clone(),
                    visible: false,
                    busy: Vec::new(),
                })
                .collect());
        }
        let token = self.access_token(&account.id).await?;
        let mut people =
            super::google::api::fetch_freebusy(&token, emails, from_ms, to_ms).await?;

        // Free/busy says *when*, never *what*. For anyone who shares event details
        // with you, events.list says what too — so ask, and keep the untitled
        // blocks for everyone who doesn't (the common case).
        //
        // All at once. One request per person after the free/busy call meant four
        // round trips in series for three people, and the panel sat empty for the
        // sum of them.
        let titled = futures::future::join_all(people.iter().map(|person| {
            let token = token.clone();
            let email = person.email.clone();
            let visible = person.visible;
            async move {
                if !visible {
                    return None;
                }
                super::google::api::fetch_titled_busy(&token, &email, from_ms, to_ms)
                    .await
                    // A failure here costs only the titles, so it must not lose
                    // the availability we already have.
                    .unwrap_or_else(|e| {
                        log::debug!("availability: titles for {email} failed: {e}");
                        None
                    })
            }
        }))
        .await;

        for (person, slots) in people.iter_mut().zip(titled) {
            if let Some(slots) = slots {
                log::debug!("availability: {} shares details", person.email);
                person.busy = slots;
            }
        }
        Ok(people)
    }

    /// What a meeting will do on its own once it starts: Gemini notes,
    /// recording, transcription. Google only — these live on the Meet space, and
    /// no other provider has an equivalent.
    ///
    /// `Ok(None)` covers every ordinary "nothing to say" case: a non-Google
    /// calendar, a link that isn't Meet, or a space this account can't see
    /// (somebody else's meeting). Only a real failure is an error.
    pub async fn meet_artifacts(
        &self,
        calendar_slug: &str,
        conference_url: &str,
    ) -> Result<Option<super::google::api::MeetArtifacts>> {
        let Some(code) = super::google::api::meet_code_from_url(conference_url) else {
            log::debug!("meet artifacts: not a Meet link, skipped");
            return Ok(None);
        };
        let cal = self.calendar_by_slug(calendar_slug)?;
        let account = self.account_of(&cal)?;
        if account.provider != Provider::Google {
            log::debug!(
                "meet artifacts: {calendar_slug} is {:?}, not Google — skipped",
                account.provider
            );
            return Ok(None);
        }
        let token = self.access_token(&account.id).await?;
        super::google::api::fetch_meet_artifacts(&token, &code).await
    }

    pub async fn get_event(
        &self,
        calendar_slug: &str,
        event_id: &str,
    ) -> Result<Option<CalendarEvent>> {
        let cal = self.calendar_by_slug(calendar_slug)?;
        let account = self.account_of(&cal)?;
        let mut ev = match account.provider {
            Provider::Google => {
                let client = GoogleClient::new(self.access_token(&account.id).await?);
                let v = client.get_event(&cal.remote_id, event_id).await?;
                let Some(rec) = super::google::api::map_event(&v, &cal.id, &cal.default_reminders)
                else {
                    return Ok(None);
                };
                let mut ev = to_rpc_event(&rec, &cal.id.0);
                ev.recurrence = google_recurrence(&v);
                ev.master_recurrence = ev.recurrence.clone();
                ev
            }
            Provider::Outlook => {
                let client = GraphClient::new(self.ms_access_token(&account.id).await?);
                let v = client.get_event(event_id).await?;
                let Some(rec) = ms::api::map_event(&v, &cal.id) else {
                    return Ok(None);
                };
                let mut ev = to_rpc_event(&rec, &cal.id.0);
                ev.recurrence = ms::api::graph_to_rrule(&v["recurrence"])
                    .map(|rrule| RpcRecurrence { rrule, exdates: vec![] });
                ev.master_recurrence = ev.recurrence.clone();
                ev
            }
            Provider::Local => {
                let (uid, _) = split_occurrence_id(event_id);
                if let Some(ics) = self.store.local_master(&cal.id, uid)? {
                    let vevents = super::caldav::ical::parse_vevents(&ics);
                    let Some(master) = vevents.iter().find(|v| v.recurrence_id.is_none()) else {
                        return Ok(None);
                    };
                    let Some(rec) = super::caldav::ical::to_record(master, &cal.id) else {
                        return Ok(None);
                    };
                    let mut ev = to_rpc_event(&rec, &cal.id.0);
                    ev.recurrence = vevent_recurrence(master);
                    ev.master_recurrence = ev.recurrence.clone();
                    ev
                } else if let Some(rec) = self.store.get_event(&cal.id, uid, None)? {
                    to_rpc_event(&rec, &cal.id.0)
                } else {
                    return Ok(None);
                }
            }
            Provider::ICloud => {
                let password = self.icloud_password(&account)?;
                let client = CalDavClient::icloud(icloud_login(&account), &password);
                let (uid, _) = split_occurrence_id(event_id);
                let (raw, _) = client.get_ics(&cal.remote_id, uid).await?;
                let vevents = super::caldav::ical::parse_vevents(&raw);
                // The master is the VEVENT without a RECURRENCE-ID override.
                let Some(master) = vevents.iter().find(|v| v.recurrence_id.is_none()) else {
                    return Ok(None);
                };
                let Some(rec) = super::caldav::ical::to_record(master, &cal.id) else {
                    return Ok(None);
                };
                let mut ev = to_rpc_event(&rec, &cal.id.0);
                // Include EXDATEs: an "all events" edit rewrites the series'
                // recurrence, and dropping the exclusions would resurrect
                // cancelled occurrences.
                ev.recurrence = vevent_recurrence(master);
                ev.master_recurrence = ev.recurrence.clone();
                ev
            }
        };
        ev.id = event_id.to_string();
        Ok(Some(ev))
    }

    /// "This and future events": truncate the original series to end before
    /// `split_start`, then create a new series starting there. Returns the new
    /// master (the caller applies the edited fields to it).
    pub async fn split_recurring_series_at(
        &self,
        input: SplitRecurringSeriesInput,
    ) -> Result<CalendarEvent> {
        let cal = self.calendar_by_slug(&input.calendar_slug)?;
        let account = self.account_of(&cal)?;
        match account.provider {
            Provider::Google => self.split_google_series(&cal, &account, input).await,
            Provider::Outlook => self.split_graph_series(&cal, &account, input).await,
            Provider::ICloud => self.split_ics_series(&cal, &account, input, false).await,
            Provider::Local => self.split_ics_series(&cal, &account, input, true).await,
        }
    }

    /// "This and future" on Outlook: end the original series the day before
    /// the split, then create the new going-forward series at the split.
    async fn split_graph_series(
        &self,
        cal: &Calendar,
        account: &Account,
        input: SplitRecurringSeriesInput,
    ) -> Result<CalendarEvent> {
        let client = GraphClient::new(self.ms_access_token(&account.id).await?);

        let master = client.get_event(&input.master_uid).await?;
        let mut recurrence = master["recurrence"].clone();
        if recurrence.is_null() {
            return Err(anyhow!("event is not recurring"));
        }

        // 1. Truncate: Graph ranges are date-based, so end the series on the
        // day before the split occurrence.
        let split_date = date_of(&input.split_start)?;
        let end_date = (chrono::NaiveDate::parse_from_str(&split_date, "%Y-%m-%d")?
            - Duration::days(1))
        .format("%Y-%m-%d")
        .to_string();
        recurrence["range"] = json!({
            "type": "endDate",
            "startDate": recurrence["range"]["startDate"],
            "endDate": end_date,
        });
        client
            .patch_event(&input.master_uid, &json!({ "recurrence": recurrence }))
            .await?;

        // 2. New series from the master's content at the split times.
        let new_input = CreateEventInput {
            calendar_slug: input.calendar_slug.clone(),
            summary: master["subject"].as_str().unwrap_or_default().to_string(),
            description: master["bodyPreview"].as_str().map(str::to_string),
            location: master["location"]["displayName"].as_str().map(str::to_string),
            start: input.split_start.clone(),
            end: input.split_end.clone(),
            recurrence: input.new_recurrence.clone(),
            reminders: vec![],
            attendees: master["attendees"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(|a| {
                            Some(EventAttendee {
                                name: a["emailAddress"]["name"].as_str().map(str::to_string),
                                email: a["emailAddress"]["address"].as_str()?.to_string(),
                                response_status: None,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default(),
            conference_url: None,
            // A split series starts from the master's content; these two aren't
            // read back from it, so they take the provider defaults.
            busy: true,
            visibility: crate::routes::types::EventVisibility::Default,
            create_google_meet: false,
            create_teams_meeting: master["isOnlineMeeting"].as_bool().unwrap_or(false),
        };
        let teams = cal.teams_provider.as_deref().filter(|_| new_input.create_teams_meeting);
        let body = ms::api::graph_event_body(&new_input, teams)
            .ok_or_else(|| anyhow!("this recurrence isn't supported on Outlook calendars yet"))?;
        let created = client.insert_event(&cal.remote_id, &body).await?;

        // Refresh so truncated + new occurrences replace the old expansion.
        self.sync_outlook_account(account, &[]).await?;

        let rec = ms::api::map_event(&created, &cal.id)
            .ok_or_else(|| anyhow!("could not map new series master"))?;
        let mut ev = to_rpc_event(&rec, &cal.id.0);
        ev.recurrence = ms::api::graph_to_rrule(&created["recurrence"])
            .map(|rrule| RpcRecurrence { rrule, exdates: vec![] });
        ev.master_recurrence = ev.recurrence.clone();
        Ok(ev)
    }

    async fn split_google_series(
        &self,
        cal: &Calendar,
        account: &Account,
        input: SplitRecurringSeriesInput,
    ) -> Result<CalendarEvent> {
        let client = GoogleClient::new(self.access_token(&account.id).await?);

        // Read the master for its content + current RRULE.
        let master = client.get_event(&cal.remote_id, &input.master_uid).await?;
        let orig_rrule = google_recurrence(&master).map(|r| r.rrule).unwrap_or_default();

        // 1. Truncate the original: stop it one second before the split.
        let until = until_stamp_before(&input.split_start);
        let truncated = rrule_with_until(&orig_rrule, &until);
        client
            .patch_event(
                &cal.remote_id,
                &input.master_uid,
                &json!({ "recurrence": [format!("RRULE:{truncated}")] }),
            )
            .await?;

        // 2. Create the new going-forward series at the split, copying content.
        let mut body = json!({
            "summary": master["summary"],
            "start": write::google_time(&input.split_start),
            "end": write::google_time(&input.split_end),
        });
        if let Some(d) = master["description"].as_str() {
            body["description"] = json!(d);
        }
        if let Some(l) = master["location"].as_str() {
            body["location"] = json!(l);
        }
        if let Some(att) = master["attendees"].as_array() {
            body["attendees"] = json!(att);
        }
        if let Some(rrule) = input.new_recurrence.as_ref().map(|r| r.rrule.as_str()) {
            body["recurrence"] = json!([format!("RRULE:{rrule}")]);
        }
        let created = client.insert_event(&cal.remote_id, &body).await?;

        let rec = super::google::api::map_event(&created, &cal.id, &cal.default_reminders)
            .ok_or_else(|| anyhow!("could not map new series master"))?;
        let mut ev = to_rpc_event(&rec, &cal.id.0);
        ev.recurrence = google_recurrence(&created);
        ev.master_recurrence = ev.recurrence.clone();
        Ok(ev)
    }

    /// Split an ICS-backed series (iCloud resource or local master): truncate
    /// the original master's RRULE with UNTIL just before the split, drop
    /// overrides the new series supersedes, and create the new going-forward
    /// series as its own resource/master.
    async fn split_ics_series(
        &self,
        cal: &Calendar,
        account: &Account,
        input: SplitRecurringSeriesInput,
        local: bool,
    ) -> Result<CalendarEvent> {
        let uid = input.master_uid.clone();
        let dtstamp = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();

        // Read the current resource: iCloud via GET, local from the store.
        let (raw, etag) = if local {
            let ics = self
                .store
                .local_master(&cal.id, &uid)?
                .ok_or_else(|| anyhow!("series not found: {uid}"))?;
            (ics, None)
        } else {
            let password = self.icloud_password(account)?;
            let client = CalDavClient::icloud(icloud_login(account), &password);
            let (raw, etag) = client.get_ics(&cal.remote_id, &uid).await?;
            (raw, etag)
        };

        let vevents = ical::parse_vevents(&raw);
        let master = vevents
            .iter()
            .find(|v| v.recurrence_id.is_none())
            .ok_or_else(|| anyhow!("series master not found"))?;
        let orig_rrule = master
            .rrule
            .clone()
            .ok_or_else(|| anyhow!("event is not recurring"))?;

        // 1. Truncate the original: stop it one second before the split.
        let until = until_stamp_before(&input.split_start);
        let truncated_rule = rrule_with_until(&orig_rrule, &until);
        let split_stamp = ical_stamp_of(&input.split_start);
        let truncated_ics = edit::truncate_series(&raw, &truncated_rule, &split_stamp);

        // 2. Build the new series from the master's content at the split times.
        let new_uid = format!("{:016x}-local", rand::random::<u64>());
        let new_input = CreateEventInput {
            calendar_slug: input.calendar_slug.clone(),
            summary: master.summary.clone().unwrap_or_default(),
            description: master.description.clone(),
            location: master.location.clone(),
            start: input.split_start.clone(),
            end: input.split_end.clone(),
            recurrence: input.new_recurrence.clone(),
            reminders: master.reminders.clone(),
            attendees: master
                .attendees
                .iter()
                .map(|a| EventAttendee {
                    name: a.cn.clone(),
                    email: a.email.clone(),
                    response_status: None,
                })
                .collect(),
            conference_url: None,
            // A split series starts from the master's content; these two aren't
            // read back from it, so they take the provider defaults.
            busy: true,
            visibility: crate::routes::types::EventVisibility::Default,
            create_google_meet: false,
            create_teams_meeting: false,
        };
        let organizer = (!local).then_some(account.email.as_str());
        let new_ics = write::build_ics(&new_uid, &new_input, &dtstamp, organizer);

        if local {
            self.store_local_event(cal, &uid, &truncated_ics)?;
            return self.store_local_event(cal, &new_uid, &new_ics);
        }

        let password = self.icloud_password(account)?;
        let client = CalDavClient::icloud(icloud_login(account), &password);
        client
            .put_ics_if_match(&cal.remote_id, &uid, &truncated_ics, etag.as_deref())
            .await?;
        client.put_ics(&cal.remote_id, &new_uid, &new_ics).await?;
        // Refresh stored occurrences to the post-split state (bypasses the
        // mass-delete guard — this change is the user's own).
        self.resync_icloud_calendar(&client, cal).await?;

        let rec = ical::parse_vevents(&new_ics)
            .first()
            .and_then(|v| ical::to_record(v, &cal.id))
            .ok_or_else(|| anyhow!("could not map new series master"))?;
        let mut ev = to_rpc_event(&rec, &cal.id.0);
        ev.recurrence = input.new_recurrence.clone();
        ev.master_recurrence = input.new_recurrence;
        Ok(ev)
    }

    /// Persist a local event/series from its authoritative ICS: wipes the uid's
    /// rows, re-expands a recurring master (applying overrides and EXDATEs),
    /// and stores/clears the master document. Returns the stored event (first
    /// occurrence for a series).
    fn store_local_event(&self, cal: &Calendar, uid: &str, ics: &str) -> Result<CalendarEvent> {
        let vevents = ical::parse_vevents(ics);
        let master = vevents
            .iter()
            .find(|v| v.recurrence_id.is_none())
            .ok_or_else(|| anyhow!("could not parse local event"))?;

        // Replace whatever rows the uid had (an edit re-expands from scratch).
        self.store.delete_event(&cal.id, uid, None)?;

        if master.rrule.is_some() {
            let now = Utc::now();
            let from_ms = (now - Duration::days(WINDOW_DAYS)).timestamp_millis();
            let to_ms = (now + Duration::days(WINDOW_DAYS)).timestamp_millis();
            let occurrences = recur::expand(master, &cal.id, from_ms, to_ms);
            for rec in &occurrences {
                self.store.upsert_event(rec)?;
            }
            // Overrides replace the plain expansion at their instant (same PK).
            for v in vevents.iter().filter(|v| v.recurrence_id.is_some()) {
                if let Some(rec) = ical::to_record(v, &cal.id) {
                    self.store.upsert_event(&rec)?;
                }
            }
            self.store.put_local_master(&cal.id, uid, ics)?;
            let first = occurrences
                .first()
                .cloned()
                .or_else(|| ical::to_record(master, &cal.id))
                .ok_or_else(|| anyhow!("series has no occurrences in the window"))?;
            return Ok(to_rpc_event(&first, &cal.id.0));
        }

        self.store.delete_local_master(&cal.id, uid)?;
        let rec = ical::to_record(master, &cal.id)
            .ok_or_else(|| anyhow!("could not build event record"))?;
        self.store.upsert_event(&rec)?;
        Ok(to_rpc_event(&rec, &cal.id.0))
    }

    // --- lookups ---------------------------------------------------------

    fn calendar_by_slug(&self, slug: &str) -> Result<Calendar> {
        self.store
            .calendars()?
            .into_iter()
            .find(|c| c.id.0 == slug)
            .ok_or_else(|| anyhow!("calendar not found: {slug}"))
    }

    fn account_of(&self, cal: &Calendar) -> Result<Account> {
        self.store
            .accounts()?
            .into_iter()
            .find(|a| a.id == cal.account_id)
            .ok_or_else(|| anyhow!("account not found"))
    }

    fn icloud_password(&self, account: &Account) -> Result<String> {
        self.creds
            .get(&account.id)?
            .ok_or_else(|| anyhow!("no stored password for {}", account.email))
    }

    // --- invitations -----------------------------------------------------

    /// RSVP to an event, on the account that actually owns the calendar — the
    /// multi-account fix. `event_id` is the provider event id; `self_email` the
    /// account's own address.
    pub async fn rsvp(
        &self,
        cal: &Calendar,
        event_id: &str,
        self_email: &str,
        response: &str,
    ) -> Result<()> {
        let account = self.account_of(cal)?;
        match account.provider {
            Provider::Google => {
                let client = GoogleClient::new(self.access_token(&account.id).await?);
                client
                    .respond(&cal.remote_id, event_id, self_email, response)
                    .await
            }
            // Graph has first-class RSVP endpoints; the response email to the
            // organizer is sent by the server.
            Provider::Outlook => {
                let client = GraphClient::new(self.ms_access_token(&account.id).await?);
                client.respond(event_id, response).await
            }
            // A local event has no organizer to answer.
            Provider::Local => Err(anyhow!("local events don't take RSVPs")),
            // iCloud (RFC 6638): fetch the event, flip our PARTSTAT, PUT it back;
            // iCloud's server emails the reply to the organizer.
            Provider::ICloud => {
                let password = self.icloud_password(&account)?;
                let client = CalDavClient::icloud(icloud_login(&account), &password);
                // RSVP applies to the whole resource; strip an occurrence part.
                let (uid, _) = split_occurrence_id(event_id);
                let (ics, etag) = client.get_ics(&cal.remote_id, uid).await?;
                let updated =
                    super::caldav::ical::set_attendee_partstat(&ics, self_email, partstat(response));
                client
                    .put_ics_if_match(&cal.remote_id, uid, &updated, etag.as_deref())
                    .await?;
                Ok(())
            }
        }
    }
}

/// Map a UI response token to an iCalendar PARTSTAT value.
fn partstat(response: &str) -> &'static str {
    match response.to_ascii_lowercase().replace(['-', '_'], "").as_str() {
        "accepted" => "ACCEPTED",
        "declined" => "DECLINED",
        "tentative" => "TENTATIVE",
        _ => "NEEDS-ACTION",
    }
}

/// The CalDAV auth username (Apple ID login) for an iCloud account. It's the
/// login encoded in the account id — distinct from `account.email`, which is
/// the iCloud scheduling identity (e.g. a @me.com that differs from the login).
fn icloud_login(account: &Account) -> &str {
    account.id.0.strip_prefix("icloud:").unwrap_or(&account.email)
}

/// Reuse the create builders for updates: an UpdateEventInput carries the same
/// event fields as a CreateEventInput (plus id/new_calendar_slug).
fn update_to_create(input: &UpdateEventInput, calendar_slug: &str) -> CreateEventInput {
    CreateEventInput {
        calendar_slug: calendar_slug.to_string(),
        summary: input.summary.clone(),
        description: input.description.clone(),
        location: input.location.clone(),
        start: input.start.clone(),
        end: input.end.clone(),
        recurrence: input.recurrence.clone(),
        reminders: input.reminders.clone(),
        attendees: input.attendees.clone(),
        conference_url: input.conference_url.clone(),
        // Carry the "add a meeting link" requests through to the provider body
        // builders. (A cross-calendar move recreates the event and preserves
        // these too.)
        create_google_meet: input.create_google_meet,
        create_teams_meeting: input.create_teams_meeting,
        busy: input.busy,
        visibility: input.visibility,
    }
}

/// The calendar date (YYYY-MM-DD) an RpcEventTime falls on, as authored.
fn date_of(t: &RpcEventTime) -> Result<String> {
    let s = match t {
        RpcEventTime::Date { date } => date.as_str(),
        RpcEventTime::DatetimeUtc { instant } => instant.as_str(),
        RpcEventTime::DatetimeFloating { wallclock } => wallclock.as_str(),
        RpcEventTime::DatetimeZoned { wallclock, .. } => wallclock.as_str(),
    };
    s.get(..10)
        .filter(|d| d.len() == 10)
        .map(str::to_string)
        .ok_or_else(|| anyhow!("unparseable event time"))
}

/// UTC iCal stamp for the instant one second before `t` — the `UNTIL` bound so
/// the truncated series ends just before the split occurrence.
fn until_stamp_before(t: &RpcEventTime) -> String {
    use chrono::{NaiveDate, NaiveDateTime, TimeZone};
    let one_sec = Duration::seconds(1);
    match t {
        RpcEventTime::DatetimeUtc { instant } => chrono::DateTime::parse_from_rfc3339(instant)
            .ok()
            .map(|dt| (dt.with_timezone(&Utc) - one_sec).format("%Y%m%dT%H%M%SZ").to_string())
            .unwrap_or_default(),
        RpcEventTime::DatetimeZoned { wallclock, tzid } => {
            NaiveDateTime::parse_from_str(wallclock, "%Y-%m-%dT%H:%M:%S")
                .ok()
                .and_then(|naive| {
                    tzid.parse::<chrono_tz::Tz>()
                        .ok()
                        .and_then(|tz| tz.from_local_datetime(&naive).single())
                })
                .map(|dt| (dt.with_timezone(&Utc) - one_sec).format("%Y%m%dT%H%M%SZ").to_string())
                .unwrap_or_default()
        }
        RpcEventTime::DatetimeFloating { wallclock } => {
            NaiveDateTime::parse_from_str(wallclock, "%Y-%m-%dT%H:%M:%S")
                .ok()
                .map(|naive| (Utc.from_utc_datetime(&naive) - one_sec).format("%Y%m%dT%H%M%SZ").to_string())
                .unwrap_or_default()
        }
        RpcEventTime::Date { date } => NaiveDate::parse_from_str(date, "%Y-%m-%d")
            .ok()
            .map(|d| (d - Duration::days(1)).format("%Y%m%d").to_string())
            .unwrap_or_default(),
    }
}

/// Replace any UNTIL/COUNT in an RRULE with a fresh `UNTIL=<stamp>`.
fn rrule_with_until(rrule: &str, until: &str) -> String {
    let mut parts: Vec<String> = rrule
        .split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .filter(|s| {
            let up = s.to_ascii_uppercase();
            !up.starts_with("UNTIL=") && !up.starts_with("COUNT=")
        })
        .map(str::to_string)
        .collect();
    parts.push(format!("UNTIL={until}"));
    parts.join(";")
}

/// Recurrence of a parsed VEVENT master (iCloud/local), with its EXDATEs
/// mapped into RPC times so an "all events" edit round-trips the exclusions.
fn vevent_recurrence(master: &ical::VEvent) -> Option<RpcRecurrence> {
    let rrule = master.rrule.clone()?;
    let exdates = master
        .exdates
        .iter()
        .filter_map(|raw| {
            let raw = raw.trim();
            if raw.len() == 8 && !raw.contains('T') {
                ical_date(raw).map(|date| RpcEventTime::Date { date })
            } else if let Some(body) = raw.strip_suffix('Z') {
                ical_datetime(body).map(|w| RpcEventTime::DatetimeUtc { instant: format!("{w}Z") })
            } else {
                ical_datetime(raw).map(|wallclock| RpcEventTime::DatetimeFloating { wallclock })
            }
        })
        .collect();
    Some(RpcRecurrence { rrule, exdates })
}

/// UTC iCal stamp of an event time — the RECURRENCE-ID form used to key an
/// occurrence at that instant.
fn ical_stamp_of(t: &RpcEventTime) -> String {
    use chrono::{NaiveDateTime, TimeZone};
    match t {
        RpcEventTime::Date { date } => date.replace('-', ""),
        RpcEventTime::DatetimeUtc { instant } => chrono::DateTime::parse_from_rfc3339(instant)
            .map(|dt| dt.with_timezone(&Utc).format("%Y%m%dT%H%M%SZ").to_string())
            .unwrap_or_default(),
        RpcEventTime::DatetimeZoned { wallclock, tzid } => {
            NaiveDateTime::parse_from_str(wallclock, "%Y-%m-%dT%H:%M:%S")
                .ok()
                .and_then(|naive| {
                    tzid.parse::<chrono_tz::Tz>()
                        .ok()
                        .and_then(|tz| tz.from_local_datetime(&naive).single())
                })
                .map(|dt| dt.with_timezone(&Utc).format("%Y%m%dT%H%M%SZ").to_string())
                .unwrap_or_default()
        }
        RpcEventTime::DatetimeFloating { wallclock } => {
            NaiveDateTime::parse_from_str(wallclock, "%Y-%m-%dT%H:%M:%S")
                .ok()
                .map(|naive| Utc.from_utc_datetime(&naive).format("%Y%m%dT%H%M%SZ").to_string())
                .unwrap_or_default()
        }
    }
}

/// Extract the RRULE from a Google event's `recurrence` array, without the
/// "RRULE:" prefix (the form the frontend's recurrence editor uses).
fn google_recurrence(v: &serde_json::Value) -> Option<RpcRecurrence> {
    let arr = v["recurrence"].as_array()?;
    let rrule = arr
        .iter()
        .filter_map(|x| x.as_str())
        .find(|s| s.get(..6).is_some_and(|p| p.eq_ignore_ascii_case("RRULE:")))?;
    Some(RpcRecurrence {
        rrule: rrule[6..].to_string(),
        exdates: google_exdates(v),
    })
}

/// Parse EXDATE lines from a Google event's `recurrence` array into event
/// times. Preserving these on read matters: an "all events" edit rewrites the
/// series' recurrence, and dropping the exclusions would resurrect cancelled
/// occurrences. Handles `EXDATE;TZID=<zone>:<vals>`, UTC (`…Z`), floating, and
/// `VALUE=DATE` forms, each of which may carry a comma-separated value list.
fn google_exdates(v: &serde_json::Value) -> Vec<RpcEventTime> {
    let Some(arr) = v["recurrence"].as_array() else {
        return vec![];
    };
    let mut out = Vec::new();
    for entry in arr.iter().filter_map(|x| x.as_str()) {
        if !entry.to_ascii_uppercase().starts_with("EXDATE") {
            continue;
        }
        let Some(colon) = entry.find(':') else { continue };
        let head = &entry[..colon];
        let values = &entry[colon + 1..];
        let is_date = head.to_ascii_uppercase().contains("VALUE=DATE");
        let tzid = head.split(';').find_map(|p| {
            p.get(..5)
                .filter(|k| k.eq_ignore_ascii_case("TZID="))
                .map(|_| p[5..].to_string())
        });
        for raw in values.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            if is_date || (raw.len() == 8 && !raw.contains('T')) {
                if let Some(date) = ical_date(raw) {
                    out.push(RpcEventTime::Date { date });
                }
            } else if let Some(body) = raw.strip_suffix('Z') {
                if let Some(w) = ical_datetime(body) {
                    out.push(RpcEventTime::DatetimeUtc { instant: format!("{w}Z") });
                }
            } else if let Some(tz) = &tzid {
                if let Some(wallclock) = ical_datetime(raw) {
                    out.push(RpcEventTime::DatetimeZoned { wallclock, tzid: tz.clone() });
                }
            } else if let Some(wallclock) = ical_datetime(raw) {
                out.push(RpcEventTime::DatetimeFloating { wallclock });
            }
        }
    }
    out
}

/// "20250115" → "2025-01-15".
fn ical_date(s: &str) -> Option<String> {
    if s.len() != 8 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(format!("{}-{}-{}", &s[0..4], &s[4..6], &s[6..8]))
}

/// "20250115T163000" → "2025-01-15T16:30:00".
fn ical_datetime(s: &str) -> Option<String> {
    let (d, t) = s.split_once('T')?;
    if d.len() != 8 || t.len() < 6 || !d.bytes().chain(t.bytes()).all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(format!(
        "{}-{}-{}T{}:{}:{}",
        &d[0..4],
        &d[4..6],
        &d[6..8],
        &t[0..2],
        &t[2..4],
        &t[4..6]
    ))
}
