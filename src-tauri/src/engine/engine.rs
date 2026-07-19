//! Engine facade: the object the RPC layer will call once we cut over.
//!
//! Owns the local store and credential store, drives per-account Google sync
//! (incremental with 410 full-resync fallback), and exposes the operations the
//! UI needs. iCloud/CalDAV lands in Phase 2; the outbox drain and richer
//! read/query surface fill in as cutover approaches.

use std::path::Path;

use anyhow::{anyhow, Result};
use chrono::{Duration, Utc};

use super::credentials::CredentialStore;
use super::google::api::GoogleClient;
use super::google::oauth;
use super::model::{Account, AccountId, Calendar, CalendarId, Provider};
use super::store::Store;
use super::sync::{advance_cursor, clear_cursor_for_full_resync, reconcile_events};
use crate::google_meet;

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
        for rc in client.list_calendars().await? {
            self.store.upsert_calendar(&Calendar {
                id: CalendarId(format!("{}::{}", account.id.0, rc.remote_id)),
                account_id: account.id.clone(),
                remote_id: rc.remote_id,
                name: rc.name,
                color: rc.color,
                read_only: rc.read_only,
                selected: true,
            })?;
        }
        Ok(())
    }

    // --- sync ------------------------------------------------------------

    /// Incrementally sync every connected Google account's selected calendars.
    pub async fn sync_all(&self) -> Result<()> {
        for account in self.store.accounts()? {
            if account.provider != Provider::Google {
                continue; // iCloud handled by the CalDAV backend (Phase 2)
            }
            if let Err(e) = self.sync_google_account(&account).await {
                // One account's failure never blocks the others.
                log::warn!("engine: sync failed for {}: {e}", account.email);
            }
        }
        Ok(())
    }

    /// How many calendars to sync concurrently per account. Bounded so a
    /// 20-calendar account doesn't fire 20 simultaneous request chains at
    /// Google (rate limits) while still cutting the initial full sync from
    /// tens of seconds to a few.
    const SYNC_CONCURRENCY: usize = 12;

    async fn sync_google_account(&self, account: &Account) -> Result<()> {
        use futures::stream::{self, StreamExt};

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

        let mut page_token: Option<String> = None;
        loop {
            let page = client
                .list_events(
                    &cal.id,
                    &cal.remote_id,
                    sync_token,
                    page_token.as_deref(),
                    window,
                )
                .await?;
            reconcile_events(&self.store, &page.events)?;
            if let Some(tok) = page.next_sync_token {
                advance_cursor(&self.store, &cal.id, Some(tok), None, now.timestamp_millis())?;
            }
            match page.next_page_token {
                Some(pt) => page_token = Some(pt),
                None => break,
            }
        }
        Ok(())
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
        response_status: &str,
    ) -> Result<()> {
        let client = GoogleClient::new(self.access_token(&cal.account_id).await?);
        client
            .respond(&cal.remote_id, event_id, self_email, response_status)
            .await
    }
}
