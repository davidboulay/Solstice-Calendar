//! iCloud CalDAV HTTP client: Basic auth (Apple ID + app-specific password),
//! the PROPFIND/REPORT verbs, discovery, and the calendar-query /
//! sync-collection / multiget calls. XML bodies are built here; response
//! parsing lives in `discovery` and `report` (both unit-tested).

use anyhow::{anyhow, Result};
use reqwest::Method;

use super::discovery::{self, DiscoveredCalendar};
use super::report::{self, EventResource};

/// Result of discovery: the calendars plus the account's own scheduling
/// address (from calendar-user-address-set), which may differ from the login.
pub struct Discovery {
    pub calendars: Vec<DiscoveredCalendar>,
    pub identity_email: Option<String>,
    /// Every address iCloud recognizes as this account (for diagnostics — an
    /// attendee in this set is treated by iCloud as "self").
    pub addresses: Vec<String>,
}

/// iCloud's CalDAV entry point; PROPFIND here redirects to the user's partition.
const ICLOUD_ROOT: &str = "https://caldav.icloud.com";

pub struct CalDavClient {
    root: String,
    user: String,
    password: String,
    http: reqwest::Client,
}

impl CalDavClient {
    pub fn icloud(user: impl Into<String>, app_password: impl Into<String>) -> Self {
        Self {
            root: ICLOUD_ROOT.to_string(),
            user: user.into(),
            password: app_password.into(),
            http: crate::http::client(),
        }
    }

    /// principal → (calendar-user-address-set, calendar-home-set) → calendars.
    pub async fn discover(&self) -> Result<Discovery> {
        let principal_body = r#"<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>"#;
        let xml = self.propfind(&self.root, "0", principal_body).await?;
        let principal = discovery::parse_current_user_principal(&xml)?;
        let principal_url = self.resolve(&self.root, &principal)?;

        // The address(es) iCloud recognizes as us — the ORGANIZER identity for
        // scheduling. Best-effort: don't fail discovery if it's unavailable.
        let cua_body = r#"<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-user-address-set/></d:prop></d:propfind>"#;
        let addresses = match self.propfind(&principal_url, "0", cua_body).await {
            Ok(xml) => discovery::parse_calendar_user_addresses(&xml),
            Err(_) => Vec::new(),
        };
        let identity_email = discovery::pick_identity(&addresses);

        let home_body = r#"<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>"#;
        let xml = self.propfind(&principal_url, "0", home_body).await?;
        let home = discovery::parse_calendar_home(&xml)?;
        let home_url = self.resolve(&principal_url, &home)?;

        let cals_body = r#"<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/" xmlns:ic="http://apple.com/ns/ical/"><d:prop><d:resourcetype/><d:displayname/><d:current-user-privilege-set/><cs:getctag/><ic:calendar-color/><c:supported-calendar-component-set/></d:prop></d:propfind>"#;
        let xml = self.propfind(&home_url, "1", cals_body).await?;
        let mut calendars = discovery::parse_calendars(&xml)?;
        // Make each calendar href absolute so later requests can target it.
        for c in &mut calendars {
            c.href = self.resolve(&home_url, &c.href)?;
        }
        Ok(Discovery {
            calendars,
            identity_email,
            addresses,
        })
    }

    /// Resolve the principal's schedule-outbox URL (principal PROPFIND).
    pub async fn schedule_outbox_url(&self) -> Result<String> {
        let pbody = r#"<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>"#;
        let xml = self.propfind(&self.root, "0", pbody).await?;
        let principal = discovery::parse_current_user_principal(&xml)?;
        let principal_url = self.resolve(&self.root, &principal)?;
        let obody = r#"<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:schedule-outbox-URL/></d:prop></d:propfind>"#;
        let xml = self.propfind(&principal_url, "0", obody).await?;
        let outbox = discovery::parse_schedule_outbox(&xml)
            .ok_or_else(|| anyhow!("no schedule-outbox-URL for this account"))?;
        self.resolve(&principal_url, &outbox)
    }

    /// POST an iTIP message (METHOD:REQUEST/REPLY/CANCEL) to the schedule outbox;
    /// iCloud extracts ORGANIZER/ATTENDEEs from the body and delivers the
    /// invitations. Returns the raw schedule-response for status inspection.
    pub async fn post_schedule(&self, outbox_url: &str, itip: &str) -> Result<String> {
        let res = self
            .http
            .post(outbox_url)
            .basic_auth(&self.user, Some(&self.password))
            .header("Content-Type", "text/calendar; charset=utf-8")
            .body(itip.to_string())
            .send()
            .await?;
        let status = res.status();
        let text = res.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(crate::engine::http_error(status, format!("schedule POST {status}: {}", truncate(&text, 400))));
        }
        Ok(text)
    }

    /// Cheap change gate: the collection CTag changes iff something inside did.
    pub async fn get_ctag(&self, cal_url: &str) -> Result<Option<String>> {
        let body = r#"<d:propfind xmlns:d="DAV:" xmlns:cs="http://calendarserver.org/ns/"><d:prop><cs:getctag/></d:prop></d:propfind>"#;
        let xml = self.propfind(cal_url, "0", body).await?;
        // parse_calendars needs resourcetype; reuse a tiny scan for getctag.
        let doc = roxmltree::Document::parse(&xml)?;
        Ok(doc
            .descendants()
            .find(|n| n.tag_name().name() == "getctag")
            .and_then(|n| n.text())
            .map(|t| t.trim().to_string()))
    }

    /// Full events in [start, end) (RFC-3339-ish UTC stamps like 20260101T000000Z).
    /// Returns each resource's href, etag, and VCALENDAR text.
    pub async fn calendar_query(
        &self,
        cal_url: &str,
        start: &str,
        end: &str,
    ) -> Result<Vec<EventResource>> {
        let body = format!(
            r#"<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="{start}" end="{end}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>"#
        );
        let xml = self.report(cal_url, "1", &body).await?;
        Ok(report::parse_multistatus(&xml).0)
    }

    /// Incremental delta since `sync_token` (None = initial). Returns changed
    /// resources (deletions flagged) plus the next token. iCloud returns only
    /// hrefs+etags here, so callers `multiget` the changed hrefs for data.
    pub async fn sync_collection(
        &self,
        cal_url: &str,
        sync_token: Option<&str>,
    ) -> Result<(Vec<EventResource>, Option<String>)> {
        let token = sync_token.unwrap_or("");
        let body = format!(
            r#"<d:sync-collection xmlns:d="DAV:"><d:sync-token>{token}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>"#
        );
        let xml = self.report(cal_url, "0", &body).await?;
        Ok(report::parse_multistatus(&xml))
    }

    /// Fetch VCALENDAR data for specific resource hrefs.
    pub async fn multiget(&self, cal_url: &str, hrefs: &[String]) -> Result<Vec<EventResource>> {
        if hrefs.is_empty() {
            return Ok(Vec::new());
        }
        let hrefs_xml: String = hrefs
            .iter()
            .map(|h| format!("<d:href>{}</d:href>", xml_escape(h)))
            .collect();
        let body = format!(
            r#"<c:calendar-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop>{hrefs_xml}</c:calendar-multiget>"#
        );
        let xml = self.report(cal_url, "1", &body).await?;
        Ok(report::parse_multistatus(&xml).0)
    }

    /// Fetch an event resource's raw ICS + ETag (for a read-modify-write RSVP).
    pub async fn get_ics(&self, collection_url: &str, uid: &str) -> Result<(String, Option<String>)> {
        let url = self.resolve(collection_url, &format!("{uid}.ics"))?;
        let res = self
            .http
            .get(&url)
            .basic_auth(&self.user, Some(&self.password))
            .send()
            .await?;
        let status = res.status();
        let etag = res
            .headers()
            .get("ETag")
            .and_then(|v| v.to_str().ok())
            .map(String::from);
        let body = res.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(crate::engine::http_error(status, format!("CalDAV GET {url} {status}: {}", truncate(&body, 200))));
        }
        Ok((body, etag))
    }

    /// PUT with `If-Match` so a concurrent change is detected rather than
    /// clobbered — used for the RSVP read-modify-write.
    pub async fn put_ics_if_match(
        &self,
        collection_url: &str,
        uid: &str,
        ics: &str,
        etag: Option<&str>,
    ) -> Result<Option<String>> {
        let url = self.resolve(collection_url, &format!("{uid}.ics"))?;
        let mut req = self
            .http
            .put(&url)
            .basic_auth(&self.user, Some(&self.password))
            .header("Content-Type", "text/calendar; charset=utf-8");
        if let Some(tag) = etag {
            req = req.header("If-Match", tag);
        }
        let res = req.body(ics.to_string()).send().await?;
        let status = res.status();
        if !status.is_success() {
            let t = res.text().await.unwrap_or_default();
            return Err(crate::engine::http_error(status, format!("CalDAV PUT {url} {status}: {}", truncate(&t, 300))));
        }
        Ok(res
            .headers()
            .get("ETag")
            .and_then(|v| v.to_str().ok())
            .map(String::from))
    }

    /// Create/replace an event resource `<uid>.ics` under a collection. Returns
    /// the new ETag if the server sends one.
    pub async fn put_ics(&self, collection_url: &str, uid: &str, ics: &str) -> Result<Option<String>> {
        let url = self.resolve(collection_url, &format!("{uid}.ics"))?;
        let res = self
            .http
            .put(&url)
            .basic_auth(&self.user, Some(&self.password))
            .header("Content-Type", "text/calendar; charset=utf-8")
            .body(ics.to_string())
            .send()
            .await?;
        let status = res.status();
        if !status.is_success() {
            let t = res.text().await.unwrap_or_default();
            return Err(crate::engine::http_error(status, format!("CalDAV PUT {url} {status}: {}", truncate(&t, 300))));
        }
        Ok(res
            .headers()
            .get("ETag")
            .and_then(|v| v.to_str().ok())
            .map(String::from))
    }

    /// Delete an event resource `<uid>.ics` under a collection.
    pub async fn delete_resource(&self, collection_url: &str, uid: &str) -> Result<()> {
        let url = self.resolve(collection_url, &format!("{uid}.ics"))?;
        let res = self
            .http
            .delete(&url)
            .basic_auth(&self.user, Some(&self.password))
            .send()
            .await?;
        let status = res.status();
        // 404 = already gone; treat as success.
        if !status.is_success() && status.as_u16() != 404 {
            let t = res.text().await.unwrap_or_default();
            return Err(crate::engine::http_error(status, format!("CalDAV DELETE {url} {status}: {}", truncate(&t, 300))));
        }
        Ok(())
    }

    // --- verbs -----------------------------------------------------------

    async fn propfind(&self, url: &str, depth: &str, body: &str) -> Result<String> {
        self.dav(Method::from_bytes(b"PROPFIND")?, url, depth, body.to_string())
            .await
    }

    async fn report(&self, url: &str, depth: &str, body: &str) -> Result<String> {
        self.dav(Method::from_bytes(b"REPORT")?, url, depth, body.to_string())
            .await
    }

    async fn dav(&self, method: Method, url: &str, depth: &str, body: String) -> Result<String> {
        let res = self
            .http
            .request(method, url)
            .basic_auth(&self.user, Some(&self.password))
            .header("Depth", depth)
            .header("Content-Type", "application/xml; charset=utf-8")
            .body(body)
            .send()
            .await?;
        let status = res.status();
        let text = res.text().await.unwrap_or_default();
        // 207 Multi-Status is the success case; 2xx also fine.
        if !(status.is_success() || status.as_u16() == 207) {
            return Err(crate::engine::http_error(status, format!("CalDAV {url} {status}: {}", truncate(&text, 300))));
        }
        Ok(text)
    }

    /// Resolve a possibly-relative href against a base URL.
    fn resolve(&self, base: &str, href: &str) -> Result<String> {
        let base = url::Url::parse(base)?;
        Ok(base.join(href)?.to_string())
    }
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

/// Cut `s` to at most `n` bytes for an error message, backing off to a char
/// boundary so a multibyte character in a server's error body can't panic.
fn truncate(s: &str, n: usize) -> String {
    if s.len() <= n {
        return s.to_string();
    }
    let mut end = n;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &s[..end])
}

#[cfg(test)]
mod tests {
    use super::truncate;

    #[test]
    fn truncate_is_char_boundary_safe() {
        assert_eq!(truncate("short", 300), "short");
        // "é" is two bytes; byte 3 falls inside the second one.
        assert_eq!(truncate("aéé", 4), "aé…");
        let body = "Fehler: Kalender nicht gefunden — ".repeat(20) + "日本語のエラー";
        for n in 0..body.len() {
            let t = truncate(&body, n);
            assert!(t.len() <= n + "…".len());
        }
    }
}
