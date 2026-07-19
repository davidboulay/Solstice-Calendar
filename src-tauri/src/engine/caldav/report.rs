//! Parsers for CalDAV REPORT responses (calendar-query, calendar-multiget,
//! sync-collection). Pure and unit-tested; the HTTP client feeds it the raw
//! 207 Multi-Status body.

/// One resource row from a Multi-Status response.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EventResource {
    /// Resource URL (relative or absolute).
    pub href: String,
    pub etag: Option<String>,
    /// The VCALENDAR text, when the report asked for calendar-data.
    pub calendar_data: Option<String>,
    /// True when this row is a tombstone (sync-collection reports deletions as
    /// a 404 status on the href).
    pub deleted: bool,
}

/// Parse a Multi-Status body into resources plus the sync-collection token
/// (present only in sync-collection responses).
pub fn parse_multistatus(xml: &str) -> (Vec<EventResource>, Option<String>) {
    let doc = match roxmltree::Document::parse(xml) {
        Ok(d) => d,
        Err(_) => return (Vec::new(), None),
    };
    let mut out = Vec::new();
    for resp in doc.descendants().filter(|n| is_el(n, "response")) {
        let href = resp
            .children()
            .find(|n| is_el(n, "href"))
            .and_then(|n| n.text())
            .map(|t| t.trim().to_string());
        let Some(href) = href else { continue };

        // A 404 status anywhere in the response marks a deletion.
        let deleted = resp
            .descendants()
            .filter(|n| is_el(n, "status"))
            .any(|n| n.text().map(|t| t.contains("404")).unwrap_or(false));

        let etag = resp
            .descendants()
            .find(|n| is_el(n, "getetag"))
            .and_then(|n| n.text())
            .map(|t| t.trim().to_string());
        let calendar_data = resp
            .descendants()
            .find(|n| is_el(n, "calendar-data"))
            .and_then(|n| n.text())
            .map(|t| t.to_string());

        out.push(EventResource {
            href,
            etag,
            calendar_data,
            deleted,
        });
    }

    let token = doc
        .descendants()
        .find(|n| is_el(n, "sync-token"))
        .and_then(|n| n.text())
        .map(|t| t.trim().to_string());

    (out, token)
}

fn is_el(n: &roxmltree::Node, name: &str) -> bool {
    n.tag_name().name() == name
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_calendar_query_rows() {
        let xml = r#"<?xml version="1.0"?>
        <multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
          <response>
            <href>/cal/e1.ics</href>
            <propstat>
              <prop>
                <getetag>"aaa"</getetag>
                <C:calendar-data>BEGIN:VCALENDAR
BEGIN:VEVENT
UID:e1
END:VEVENT
END:VCALENDAR</C:calendar-data>
              </prop>
              <status>HTTP/1.1 200 OK</status>
            </propstat>
          </response>
        </multistatus>"#;
        let (rows, token) = parse_multistatus(xml);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].href, "/cal/e1.ics");
        assert_eq!(rows[0].etag.as_deref(), Some("\"aaa\""));
        assert!(rows[0].calendar_data.as_ref().unwrap().contains("UID:e1"));
        assert!(!rows[0].deleted);
        assert!(token.is_none());
    }

    #[test]
    fn parses_sync_collection_with_deletion_and_token() {
        let xml = r#"<?xml version="1.0"?>
        <multistatus xmlns="DAV:">
          <response>
            <href>/cal/e2.ics</href>
            <propstat><prop><getetag>"bbb"</getetag></prop><status>HTTP/1.1 200 OK</status></propstat>
          </response>
          <response>
            <href>/cal/gone.ics</href>
            <status>HTTP/1.1 404 Not Found</status>
          </response>
          <sync-token>https://icloud/token/99</sync-token>
        </multistatus>"#;
        let (rows, token) = parse_multistatus(xml);
        assert_eq!(rows.len(), 2);
        assert!(!rows[0].deleted);
        assert!(rows[1].deleted);
        assert_eq!(rows[1].href, "/cal/gone.ics");
        assert_eq!(token.as_deref(), Some("https://icloud/token/99"));
    }
}
