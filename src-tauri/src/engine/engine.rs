//! Engine facade: the object the RPC layer will call once we cut over.
//!
//! Owns the local store and credential store, drives per-account Google sync
//! (incremental with 410 full-resync fallback), and exposes the operations the
//! UI needs. iCloud/CalDAV lands in Phase 2; the outbox drain and richer
//! read/query surface fill in as cutover approaches.

use std::path::Path;

use anyhow::{anyhow, Result};
use chrono::{Duration, Utc};
use serde_json::json;

use super::caldav::client::CalDavClient;
use super::caldav::{ical, recur};
use super::credentials::CredentialStore;
use super::google::api::GoogleClient;
use super::google::oauth;
use super::model::{Account, AccountId, Calendar, CalendarId, EventRecord, Provider};
use super::normalize::to_rpc_event;
use super::store::Store;
use super::sync::{advance_cursor, clear_cursor_for_full_resync, reconcile_events};
use super::write;
use crate::google_meet;
use crate::routes::caldir::types::{
    CalendarEvent, CreateEventInput, RpcEventTime, RpcRecurrence, SplitRecurringSeriesInput,
    UpdateEventInput,
};

/// How far back/forward the initial (tokenless) sync window reaches. Subsequent
/// syncs are incremental via the stored syncToken, so this cost is paid once.
const WINDOW_DAYS: i64 = 365;

pub struct Engine {
    store: Store,
    creds: CredentialStore,
}

impl Engine {
    /// Open the engine's store + credential store under `data_dir`.
    pub fn open(data_dir: impl AsRef<Path>) -> Result<Self> {
        let dir = data_dir.as_ref();
        std::fs::create_dir_all(dir)?;
        Ok(Self {
            store: Store::open(dir.join("engine.db"))?,
            creds: CredentialStore::open(dir.join("secrets"))?,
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
        self.store.upsert_account(account, Utc::now().timestamp_millis())?;
        self.refresh_calendars(account).await?;
        Ok(())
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
        };
        self.creds.put(&account.id, app_password)?;
        self.store.upsert_account(&account, Utc::now().timestamp_millis())?;
        for c in discovered.calendars {
            self.store.upsert_calendar(&Calendar {
                id: CalendarId(format!("{}::{}", account.id.0, c.href)),
                account_id: account.id.clone(),
                remote_id: c.href,
                name: c.display_name,
                color: c.color,
                read_only: c.read_only,
                selected: true,
                default_reminders: vec![],
            })?;
        }
        Ok(account)
    }

    pub fn remove_account(&self, id: &AccountId) -> Result<()> {
        self.creds.delete(id)?;
        self.store.remove_account(id) // cascades calendars/events/state/outbox
    }

    /// Mint a fresh access token for an account from its stored refresh token.
    async fn access_token(&self, id: &AccountId) -> Result<String> {
        let refresh = self
            .creds
            .get(id)?
            .ok_or_else(|| anyhow!("no stored credential for {}", id.0))?;
        Ok(google_meet::access_token(&refresh).await?)
    }

    /// Refresh the account's calendar list into the store.
    async fn refresh_calendars(&self, account: &Account) -> Result<()> {
        if account.provider != Provider::Google {
            return Ok(());
        }
        let client = GoogleClient::new(self.access_token(&account.id).await?);
        let mut kept: Vec<CalendarId> = Vec::new();
        for rc in client.list_calendars().await? {
            let id = CalendarId(format!("{}::{}", account.id.0, rc.remote_id));
            self.store.upsert_calendar(&Calendar {
                id: id.clone(),
                account_id: account.id.clone(),
                remote_id: rc.remote_id,
                name: rc.name,
                color: rc.color,
                read_only: rc.read_only,
                selected: true,
                default_reminders: rc.default_reminders,
            })?;
            kept.push(id);
        }
        // Drop calendars the account no longer has (deleted/unsubscribed on
        // Google); their events cascade away.
        self.store.remove_calendars_not_in(&account.id, &kept)?;
        Ok(())
    }

    // --- sync ------------------------------------------------------------

    /// Sync every connected account's selected calendars (Google incrementally,
    /// iCloud via CTag-gated windowed CalDAV).
    pub async fn sync_all(&self) -> Result<()> {
        for account in self.store.accounts()? {
            let result = match account.provider {
                Provider::Google => self.sync_google_account(&account).await,
                Provider::ICloud => self.sync_icloud_account(&account).await,
            };
            if let Err(e) = result {
                // One account's failure never blocks the others.
                log::warn!("engine: sync failed for {}: {e}", account.email);
            }
        }
        Ok(())
    }

    // --- iCloud (CalDAV) -------------------------------------------------

    async fn sync_icloud_account(&self, account: &Account) -> Result<()> {
        use futures::stream::{self, StreamExt};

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

        stream::iter(calendars)
            .for_each_concurrent(Self::SYNC_CONCURRENCY, |cal| {
                let client = &client;
                async move {
                    if let Err(e) = self.sync_icloud_calendar(client, &cal).await {
                        log::warn!("engine: icloud sync failed for {}: {e}", cal.name);
                    }
                }
            })
            .await;
        Ok(())
    }

    async fn sync_icloud_calendar(&self, client: &CalDavClient, cal: &Calendar) -> Result<()> {
        // CTag gate: skip entirely when nothing in the collection changed.
        let state = self.store.sync_state(&cal.id)?;
        let ctag = client.get_ctag(&cal.remote_id).await?;
        if ctag.is_some() && ctag == state.ctag {
            return Ok(());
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

        // Windowed replace: clear the window, then insert the current set — a
        // calendar-query has no per-item tombstones, so this drops deletions.
        self.store.delete_events_in_range(&cal.id, from_ms, to_ms)?;
        reconcile_events(&self.store, &records)?;
        advance_cursor(&self.store, &cal.id, None, ctag, now.timestamp_millis())?;
        Ok(())
    }

    /// How many calendars to sync concurrently per account. Bounded so a
    /// 20-calendar account doesn't fire 20 simultaneous request chains at
    /// Google (rate limits) while still cutting the initial full sync from
    /// tens of seconds to a few.
    const SYNC_CONCURRENCY: usize = 12;

    async fn sync_google_account(&self, account: &Account) -> Result<()> {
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

        stream::iter(calendars)
            .for_each_concurrent(Self::SYNC_CONCURRENCY, |cal| {
                let client = &client;
                async move {
                    if let Err(e) = self.sync_calendar(client, &cal).await {
                        log::warn!("engine: sync failed for calendar {}: {e}", cal.name);
                    }
                }
            })
            .await;
        Ok(())
    }

    async fn sync_calendar(&self, client: &GoogleClient, cal: &Calendar) -> Result<()> {
        let token = self.store.sync_state(&cal.id)?.sync_token;
        match self.sync_pass(client, cal, token.as_deref()).await {
            Ok(()) => Ok(()),
            // A 410 means the stored syncToken expired — clear it and do one
            // full windowed pass to re-baseline.
            Err(e) if token.is_some() && e.to_string().contains("410") => {
                log::info!("engine: syncToken expired for {}, full resync", cal.name);
                clear_cursor_for_full_resync(&self.store, &cal.id)?;
                self.sync_pass(client, cal, None).await
            }
            Err(e) => Err(e),
        }
    }

    /// One walk of a calendar: pages through `events.list` (incremental when a
    /// token is given, otherwise a full window), reconciles each page, and
    /// stores the new cursor when the walk completes.
    async fn sync_pass(
        &self,
        client: &GoogleClient,
        cal: &Calendar,
        sync_token: Option<&str>,
    ) -> Result<()> {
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
            let existing = self.store.events_in_range(&[cal.id.clone()], from_ms, to_ms)?;
            for rec in existing {
                let rid = rec.recurrence_id.clone().unwrap_or_default();
                if !seen.contains(&(rec.uid.clone(), rid.clone())) {
                    self.store.delete_event(&cal.id, &rec.uid, Some(&rid))?;
                }
            }
        }
        Ok(())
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
                    self.sync_google_account(&account).await?;
                    return Ok(to_rpc_event(&mapped, &cal.id.0));
                }
                mapped
            }
            Provider::ICloud => {
                let password = self
                    .creds
                    .get(&account.id)?
                    .ok_or_else(|| anyhow!("no stored password for {}", account.email))?;
                let client = CalDavClient::icloud(icloud_login(&account), &password);
                let uid = format!("{:016x}-cosmical", rand::random::<u64>());
                let dtstamp = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
                let ics = write::build_ics(&uid, &input, &dtstamp, Some(&account.email));
                let etag = client.put_ics(&cal.remote_id, &uid, &ics).await?;
                // Diagnostic: re-fetch and log iCloud's per-attendee
                // SCHEDULE-STATUS so we can see whether it attempted delivery
                // (1.x delivered / 5.x failed / absent = not attempted).
                if !input.attendees.is_empty() {
                    if let Ok((raw, _)) = client.get_ics(&cal.remote_id, &uid).await {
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
                let updated = client
                    .patch_event(&cal.remote_id, &input.id, &write::google_event_body(&create_like))
                    .await?;
                // If the patch turned this into (or kept it as) a recurring
                // master, don't upsert the master row — it would duplicate the
                // first expanded occurrence. Sync to (re)expand the instances.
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
                if is_recurring {
                    // Stored rows are keyed by iCalUID, not the event id, so
                    // remove the old (single) row by the uid the mapper uses,
                    // then let the sync insert the expanded occurrences.
                    let uid = updated["iCalUID"]
                        .as_str()
                        .or_else(|| updated["id"].as_str())
                        .unwrap_or(&input.id);
                    self.store.delete_event(&cal.id, uid, None)?;
                    self.sync_google_account(&account).await?;
                    return Ok(());
                }
                super::google::api::map_event(&updated, &cal.id, &cal.default_reminders)
                    .ok_or_else(|| anyhow!("could not map updated event"))?
            }
            Provider::ICloud => {
                let password = self.icloud_password(&account)?;
                let client = CalDavClient::icloud(icloud_login(&account), &password);
                let dtstamp = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
                // iCloud resources we can address are named "<uid>.ics"; input.id
                // is the UID for iCloud events.
                let ics = write::build_ics(&input.id, &create_like, &dtstamp, Some(&account.email));
                let etag = client.put_ics(&cal.remote_id, &input.id, &ics).await?;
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

    /// Delete an event (Google delete / iCloud DELETE) and drop it from the store.
    pub async fn delete_event(&self, calendar_slug: &str, event_id: &str) -> Result<()> {
        let cal = self.calendar_by_slug(calendar_slug)?;
        let account = self.account_of(&cal)?;
        let deleted = match account.provider {
            Provider::Google => {
                let client = GoogleClient::new(self.access_token(&account.id).await?);
                client.delete_event(&cal.remote_id, event_id).await
            }
            Provider::ICloud => {
                let password = self.icloud_password(&account)?;
                let client = CalDavClient::icloud(icloud_login(&account), &password);
                client.delete_resource(&cal.remote_id, event_id).await
            }
        };
        // A 404/410 (already gone) or 403 (a read-only room/resource calendar
        // you don't own — the booking was already cancelled when the organizer
        // deleted the event) still means the local copy is stale and should be
        // dropped. Genuine failures (network / 5xx) propagate so the delete can
        // be retried instead of silently diverging from the provider.
        if let Err(e) = deleted {
            let s = e.to_string();
            if !(s.contains("404") || s.contains("410") || s.contains("403")) {
                return Err(e);
            }
            log::info!("delete_event: provider delete not applicable ({s}); removing local copy");
        }
        // Remove the event everywhere it's mirrored — the organizer's copy and
        // any room (resource-calendar) copies share the same id.
        self.store.delete_event_everywhere(event_id)?;
        Ok(())
    }

    /// Fetch a single event from the provider, with its recurrence (RRULE)
    /// populated — used by the UI to edit a whole recurring series ("all
    /// events") by reading the master. Read-only.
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
            Provider::ICloud => {
                let password = self.icloud_password(&account)?;
                let client = CalDavClient::icloud(icloud_login(&account), &password);
                let (raw, _) = client.get_ics(&cal.remote_id, event_id).await?;
                let vevents = super::caldav::ical::parse_vevents(&raw);
                // The master is the VEVENT without a RECURRENCE-ID override.
                let Some(master) = vevents.iter().find(|v| v.recurrence_id.is_none()) else {
                    return Ok(None);
                };
                let Some(rec) = super::caldav::ical::to_record(master, &cal.id) else {
                    return Ok(None);
                };
                let mut ev = to_rpc_event(&rec, &cal.id.0);
                if let Some(rrule) = &master.rrule {
                    let r = RpcRecurrence {
                        rrule: rrule.clone(),
                        exdates: vec![],
                    };
                    ev.recurrence = Some(r.clone());
                    ev.master_recurrence = Some(r);
                }
                ev
            }
        };
        ev.id = event_id.to_string();
        Ok(Some(ev))
    }

    /// "This and future events": truncate the original series to end before
    /// `split_start`, then create a new series starting there. Returns the new
    /// master (the caller applies the edited fields to it). Google only for now.
    pub async fn split_recurring_series_at(
        &self,
        input: SplitRecurringSeriesInput,
    ) -> Result<CalendarEvent> {
        let cal = self.calendar_by_slug(&input.calendar_slug)?;
        let account = self.account_of(&cal)?;
        let Provider::Google = account.provider else {
            return Err(anyhow!("series split isn't supported for this provider yet"));
        };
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
            // iCloud (RFC 6638): fetch the event, flip our PARTSTAT, PUT it back;
            // iCloud's server emails the reply to the organizer.
            Provider::ICloud => {
                let password = self.icloud_password(&account)?;
                let client = CalDavClient::icloud(icloud_login(&account), &password);
                let (ics, etag) = client.get_ics(&cal.remote_id, event_id).await?;
                let updated =
                    super::caldav::ical::set_attendee_partstat(&ics, self_email, partstat(response));
                client
                    .put_ics_if_match(&cal.remote_id, event_id, &updated, etag.as_deref())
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
        // Carry the "add a Meet link" request through to the Google body builder.
        // (A cross-calendar move recreates the event and preserves this too.)
        create_google_meet: input.create_google_meet,
    }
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

/// Extract the RRULE from a Google event's `recurrence` array (the frontend
/// stores rrule without the "RRULE:" prefix, matching caldir).
fn google_recurrence(v: &serde_json::Value) -> Option<RpcRecurrence> {
    let arr = v["recurrence"].as_array()?;
    let rrule = arr
        .iter()
        .filter_map(|x| x.as_str())
        .find(|s| s.len() >= 6 && s[..6].eq_ignore_ascii_case("RRULE:"))?;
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
