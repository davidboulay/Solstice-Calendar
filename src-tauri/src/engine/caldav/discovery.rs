//! CalDAV discovery for iCloud: principal → calendar-home-set → calendars.
//!
//! iCloud (like RFC 6764) doesn't hand you calendar URLs directly. We:
//! 1. PROPFIND the well-known root for `current-user-principal`,
//! 2. PROPFIND the principal for `calendar-home-set`,
//! 3. PROPFIND (Depth: 1) the home for each calendar collection —
//!    display name, color, whether it holds VEVENTs, and its CTag.
//!
//! The XML parsing lives here and is unit-tested against representative iCloud
//! payloads; the HTTP glue is thin and lives with the client.

use anyhow::{anyhow, Result};

/// A calendar collection discovered under the calendar-home-set.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscoveredCalendar {
    /// Collection URL (absolute path or full URL), used as the remote id.
    pub href: String,
    pub display_name: String,
    pub color: Option<String>,
    /// CTag — changes whenever anything in the collection changes (cheap poll).
    pub ctag: Option<String>,
    pub read_only: bool,
}

/// Extract the `current-user-principal` href from a PROPFIND response.
pub fn parse_current_user_principal(xml: &str) -> Result<String> {
    let doc = roxmltree::Document::parse(xml)?;
    doc.descendants()
        .find(|n| is_el(n, "current-user-principal"))
        .and_then(|n| first_href(&n))
        .ok_or_else(|| anyhow!("no current-user-principal in response"))
}

/// The principal's `schedule-outbox-URL` — where we POST iTIP REQUESTs to make
/// iCloud send invitations (RFC 6638 explicit scheduling).
pub fn parse_schedule_outbox(xml: &str) -> Option<String> {
    let doc = roxmltree::Document::parse(xml).ok()?;
    doc.descendants()
        .find(|n| is_el(n, "schedule-outbox-URL"))
        .and_then(|n| first_href(&n))
}

/// Extract the account's email addresses from a `calendar-user-address-set`
/// PROPFIND — the addresses iCloud recognizes as "you" (RFC 6638). Only mailto:
/// entries are returned (principal URLs are dropped). The primary one is what
/// must appear as ORGANIZER for iCloud to auto-send invitations, and it's often
/// different from the Apple ID login (e.g. a @me.com address).
pub fn parse_calendar_user_addresses(xml: &str) -> Vec<String> {
    let Ok(doc) = roxmltree::Document::parse(xml) else {
        return Vec::new();
    };
    doc.descendants()
        .find(|n| is_el(n, "calendar-user-address-set"))
        .map(|set| {
            set.descendants()
                .filter(|n| is_el(n, "href"))
                .filter_map(|h| h.text())
                .filter_map(|t| t.trim().strip_prefix("mailto:").map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// Choose the address to act as. Prefer Apple's own domains (the identity iCloud
/// uses for scheduling); otherwise the first address, or None.
pub fn pick_identity(addresses: &[String]) -> Option<String> {
    addresses
        .iter()
        .find(|a| {
            let a = a.to_ascii_lowercase();
            a.ends_with("@icloud.com") || a.ends_with("@me.com") || a.ends_with("@mac.com")
        })
        .or_else(|| addresses.first())
        .cloned()
}

/// Extract the `calendar-home-set` href from a principal PROPFIND response.
pub fn parse_calendar_home(xml: &str) -> Result<String> {
    let doc = roxmltree::Document::parse(xml)?;
    doc.descendants()
        .find(|n| is_el(n, "calendar-home-set"))
        .and_then(|n| first_href(&n))
        .ok_or_else(|| anyhow!("no calendar-home-set in response"))
}

/// Parse the Depth:1 PROPFIND of the calendar home into calendar collections.
/// Non-calendar resources (the home itself, address books, inbox/outbox) are
/// skipped: we only keep responses whose resourcetype includes `calendar` and
/// whose supported components include VEVENT.
pub fn parse_calendars(xml: &str) -> Result<Vec<DiscoveredCalendar>> {
    let doc = roxmltree::Document::parse(xml)?;
    let mut out = Vec::new();
    for resp in doc.descendants().filter(|n| is_el(n, "response")) {
        let href = match resp
            .children()
            .find(|n| is_el(n, "href"))
            .and_then(|n| n.text())
        {
            Some(h) => h.trim().to_string(),
            None => continue,
        };

        let is_calendar = resp.descendants().any(|n| is_el(&n, "resourcetype"))
            && resp.descendants().any(|n| is_el(&n, "calendar"));
        if !is_calendar {
            continue;
        }
        // Must support VEVENT (skip reminder/task-only collections).
        let supports_vevent = {
            let comps: Vec<_> = resp
                .descendants()
                .filter(|n| is_el(n, "comp"))
                .filter_map(|n| n.attribute("name"))
                .collect();
            comps.is_empty() || comps.iter().any(|c| c.eq_ignore_ascii_case("VEVENT"))
        };
        if !supports_vevent {
            continue;
        }

        let display_name = resp
            .descendants()
            .find(|n| is_el(n, "displayname"))
            .and_then(|n| n.text())
            .unwrap_or("Calendar")
            .trim()
            .to_string();
        let color = resp
            .descendants()
            .find(|n| is_el(n, "calendar-color"))
            .and_then(|n| n.text())
            .map(|c| normalize_color(c.trim()));
        let ctag = resp
            .descendants()
            .find(|n| is_el(n, "getctag"))
            .and_then(|n| n.text())
            .map(|c| c.trim().to_string());
        // read-only if the current-user-privilege-set lacks write.
        let has_privs = resp
            .descendants()
            .any(|n| is_el(&n, "current-user-privilege-set"));
        let can_write = resp.descendants().any(|n| is_el(&n, "write"))
            || resp.descendants().any(|n| is_el(&n, "write-content"));
        let read_only = has_privs && !can_write;

        out.push(DiscoveredCalendar {
            href,
            display_name,
            color,
            ctag,
            read_only,
        });
    }
    Ok(out)
}

/// Local-name match, ignoring XML namespace prefixes (iCloud mixes DAV:,
/// caldav, calendarserver and apple namespaces).
fn is_el(n: &roxmltree::Node, name: &str) -> bool {
    n.tag_name().name() == name
}

/// The first `<href>` descendant's text, trimmed.
fn first_href(n: &roxmltree::Node) -> Option<String> {
    n.descendants()
        .find(|c| is_el(c, "href"))
        .and_then(|h| h.text())
        .map(|t| t.trim().to_string())
}

/// iCloud returns colors like `#RRGGBBAA`; trim the alpha to `#RRGGBB`.
fn normalize_color(c: &str) -> String {
    if c.starts_with('#') && c.len() == 9 && c.is_ascii() {
        c[..7].to_string()
    } else {
        c.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_color_ignores_multibyte() {
        assert_eq!(normalize_color("#FF2968FF"), "#FF2968");
        // 9 bytes, byte 7 inside "é": must not panic.
        assert_eq!(normalize_color("#abcdeé1"), "#abcdeé1");
    }

    #[test]
    fn parses_principal_and_home() {
        let principal = r#"<?xml version="1.0"?>
        <multistatus xmlns="DAV:">
          <response><href>/</href><propstat><prop>
            <current-user-principal><href>/123456/principal/</href></current-user-principal>
          </prop></propstat></response>
        </multistatus>"#;
        assert_eq!(parse_current_user_principal(principal).unwrap(), "/123456/principal/");

        let home = r#"<?xml version="1.0"?>
        <multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
          <response><href>/123456/principal/</href><propstat><prop>
            <C:calendar-home-set><href>https://p01-caldav.icloud.com/123456/calendars/</href></C:calendar-home-set>
          </prop></propstat></response>
        </multistatus>"#;
        assert_eq!(
            parse_calendar_home(home).unwrap(),
            "https://p01-caldav.icloud.com/123456/calendars/"
        );
    }

    #[test]
    fn picks_icloud_identity_from_address_set() {
        let xml = r#"<?xml version="1.0"?>
        <multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
          <response><href>/123/principal/</href><propstat><prop>
            <C:calendar-user-address-set>
              <href>/123/principal/</href>
              <href>mailto:dbdavidboulay@gmail.com</href>
              <href>mailto:boulaydavid@me.com</href>
            </C:calendar-user-address-set>
          </prop></propstat></response>
        </multistatus>"#;
        let addrs = parse_calendar_user_addresses(xml);
        assert_eq!(addrs, vec!["dbdavidboulay@gmail.com", "boulaydavid@me.com"]);
        // Prefers the Apple-domain address for scheduling.
        assert_eq!(pick_identity(&addrs).as_deref(), Some("boulaydavid@me.com"));
    }

    #[test]
    fn parses_calendars_and_skips_non_calendars() {
        let xml = r#"<?xml version="1.0"?>
        <multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/" xmlns:IC="http://apple.com/ns/ical/">
          <response>
            <href>/123456/calendars/</href>
            <propstat><prop><resourcetype><collection/></resourcetype></prop></propstat>
          </response>
          <response>
            <href>/123456/calendars/home/</href>
            <propstat><prop>
              <resourcetype><collection/><C:calendar/></resourcetype>
              <displayname>Perso</displayname>
              <IC:calendar-color>#FF2968FF</IC:calendar-color>
              <CS:getctag>ctag-42</CS:getctag>
              <C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>
              <current-user-privilege-set><privilege><write/></privilege></current-user-privilege-set>
            </prop></propstat>
          </response>
          <response>
            <href>/123456/calendars/tasks/</href>
            <propstat><prop>
              <resourcetype><collection/><C:calendar/></resourcetype>
              <displayname>Reminders</displayname>
              <C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>
            </prop></propstat>
          </response>
        </multistatus>"#;

        let cals = parse_calendars(xml).unwrap();
        assert_eq!(cals.len(), 1, "only the VEVENT calendar is kept");
        let c = &cals[0];
        assert_eq!(c.href, "/123456/calendars/home/");
        assert_eq!(c.display_name, "Perso");
        assert_eq!(c.color.as_deref(), Some("#FF2968")); // alpha trimmed
        assert_eq!(c.ctag.as_deref(), Some("ctag-42"));
        assert!(!c.read_only); // has write privilege
    }
}
