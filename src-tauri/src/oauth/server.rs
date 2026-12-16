use anyhow::{Context, Result, anyhow};
use socket2::{Domain, Socket, Type};
use std::net::SocketAddr;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use url::Url;

pub struct OAuthCallbackParams {
    pub code: String,
    pub state: String,
}

/// The OAuth return page, in the app's look: the Apex mark and "Solstice"
/// lockup from the sidebar, a soft 8px card on the Solstice Day or Night
/// surfaces (the OS scheme picks one), the provider's logo in the footer.
/// Copy is shared by Google and Microsoft; the provider shows only in the
/// footer.
///
/// No auto-close: browsers only let a script close a tab that a script opened,
/// and the system opened this one. The app brings its own window back to the
/// front once the sign-in finishes (`refocus_app`), so the tab is left behind
/// and the copy says it can go.
fn landing_html(success: bool, provider: &str, error_detail: Option<&str>) -> String {
    let (headline, dek, status, status_color) = if success {
        (
            "You\u{2019}re connected.",
            "Solstice is syncing your calendars. You can close this tab.",
            "Connected",
            "#4c8055",
        )
    } else {
        (
            "That sign-in didn\u{2019}t finish.",
            "Nothing was connected. Go back to Solstice and try again.",
            "Not connected",
            "#b0392a",
        )
    };
    let provider_logo = if provider.contains("Microsoft") {
        MICROSOFT_LOGO
    } else if provider.contains("Google") {
        GOOGLE_LOGO
    } else {
        ""
    };
    // Provider error strings stay out of the body; keep them for support.
    let support_comment = error_detail
        .map(|e| format!("<!-- provider error: {} -->", e.replace("--", "‑‑")))
        .unwrap_or_default();

    format!(
        r##"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Solstice · {status}</title>
<style>
  /* Solstice Day / Night (src/themes/solstice-*.css). */
  :root {{
    --page: #f1ede8;
    --card: #fbfaf8;
    --border: #ded7ce;
    --divider: #e9e4dd;
    --foreground: #2b2318;
    --muted: #6e6457;
  }}
  @media (prefers-color-scheme: dark) {{
    :root {{
      --page: #201d19;
      --card: #27231f;
      --border: #3d3730;
      --divider: #36312b;
      --foreground: #eeeae5;
      --muted: #a39b91;
    }}
  }}
  * {{ box-sizing: border-box; }}
  html, body {{ height: 100%; margin: 0; }}
  body {{
    font-family: "Inter Tight", "Inter", system-ui, -apple-system, "Segoe UI", sans-serif;
    background: var(--page);
    color: var(--foreground);
    display: flex; align-items: center; justify-content: center;
    padding: 48px 20px;
    -webkit-font-smoothing: antialiased;
  }}
  .card {{
    width: min(400px, 100%);
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
  }}
  .top {{ padding: 28px 32px 30px; }}
  .lockup {{ display: flex; align-items: center; gap: 10px; }}
  .lockup svg {{ width: 24px; height: 24px; display: block; flex: none; }}
  .wordmark {{ font-size: 15px; font-weight: 600; }}
  h1 {{
    margin: 32px 0 0;
    font-size: 24px; font-weight: 600;
    letter-spacing: -0.015em; line-height: 1.2;
  }}
  .dek {{
    margin: 8px 0 0;
    font-size: 14px; line-height: 1.5;
    color: var(--muted);
  }}
  .footer {{
    border-top: 1px solid var(--divider);
    padding: 14px 32px;
    display: flex; align-items: center; gap: 10px;
    font-size: 13px; color: var(--muted);
  }}
  .footer svg {{ width: 16px; height: 16px; display: block; flex: none; }}
  .grow {{ flex: 1; }}
  .status {{ display: flex; align-items: center; gap: 6px; color: var(--foreground); }}
  .dot {{ width: 7px; height: 7px; border-radius: 50%; background: {status_color}; }}
</style>
</head>
<body>
{support_comment}
<main class="card">
  <div class="top">
    <div class="lockup">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <rect width="100" height="100" rx="22" fill="#b0392a"/>
        <path d="M20 74 Q50 6 80 74" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-opacity="0.55"/>
        <circle cx="50" cy="40" r="11" fill="#fff"/>
      </svg>
      <span class="wordmark">Solstice</span>
    </div>
    <h1>{headline}</h1>
    <p class="dek">{dek}</p>
  </div>
  <div class="footer">
    {provider_logo}<span>{provider}</span>
    <span class="grow"></span>
    <span class="status"><span class="dot"></span>{status}</span>
  </div>
</main>
</body>
</html>
"##
    )
}

/// Same drawings as `src/icons/google.tsx` and `src/icons/microsoft.tsx`.
const GOOGLE_LOGO: &str = r##"<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23 12.245c0-.905-.075-1.565-.236-2.25h-10.54v4.083h6.186c-.124 1.014-.797 2.542-2.294 3.569l-.021.136 3.332 2.53.23.022C21.779 18.417 23 15.593 23 12.245z"/><path fill="#34A853" d="M12.225 23c3.03 0 5.574-.978 7.433-2.665l-3.542-2.688c-.948.648-2.22 1.1-3.891 1.1a6.745 6.745 0 01-6.386-4.572l-.132.011-3.465 2.628-.045.124C4.043 20.531 7.835 23 12.225 23z"/><path fill="#FBBC05" d="M5.84 14.175A6.650 6.650 0 015.463 12c0-.758.138-1.491.361-2.175l-.006-.147-3.508-2.670-.115.054A10.831 10.831 0 001 12c0 1.772.436 3.447 1.197 4.938l3.642-2.763z"/><path fill="#EB4335" d="M12.225 5.253c2.108 0 3.529.892 4.34 1.638l3.167-3.031C17.787 2.088 15.255 1 12.225 1 7.834 1 4.043 3.469 2.197 7.062l3.63 2.763a6.77 6.77 0 016.398-4.572z"/></svg>"##;
const MICROSOFT_LOGO: &str = r##"<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#F25022" d="M11.49 2H2v9.492h9.492V2z"/><path fill="#7FBA00" d="M22 2h-9.492v9.492H22V2z"/><path fill="#00A4EF" d="M11.49 12.508H2V22h9.492v-9.492z"/><path fill="#FFB900" d="M22 12.508h-9.492V22H22v-9.492z"/></svg>"##;

fn http_response(html: &str) -> String {
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\n\r\n{html}"
    )
}

/// Creates a localhost TCP listener on the specified port with SO_REUSEADDR enabled
///
/// SO_REUSEADDR allows immediate port rebinding, which is important for OAuth flows
/// where the user might cancel and retry quickly.
pub fn create_localhost_listener(port: u16) -> Result<TcpListener> {
    let bind_addr: SocketAddr = format!("127.0.0.1:{}", port)
        .parse()
        .context("Failed to parse bind address")?;

    // Create socket with SO_REUSEADDR to allow immediate rebinding
    let socket =
        Socket::new(Domain::IPV4, Type::STREAM, None).context("Failed to create socket")?;
    socket
        .set_reuse_address(true)
        .context("Failed to set SO_REUSEADDR")?;
    socket
        .set_nonblocking(true)
        .context("Failed to set non-blocking mode")?;
    socket
        .bind(&bind_addr.into())
        .with_context(|| format!("Failed to bind to {}", bind_addr))?;
    socket.listen(1).context("Failed to listen on socket")?;

    // Convert to async listener
    let std_listener: std::net::TcpListener = socket.into();
    let listener =
        TcpListener::from_std(std_listener).context("Failed to create async listener")?;

    Ok(listener)
}

/// Waits for OAuth callback, parses authorization code from HTTP request
/// 1. Accepts a single HTTP connection
/// 2. Reads the HTTP request line (e.g., "GET /callback?code=... HTTP/1.1")
/// 3. Serves the Solstice return page (success or failure card)
/// 4. Extracts and returns the authorization code from the URL
///
/// `provider` is the display name shown in the page footer, e.g.
/// "Google Calendar" or "Microsoft Outlook".
pub async fn handle_oauth_callback(
    listener: TcpListener,
    port: u16,
    provider: &str,
) -> Result<OAuthCallbackParams> {
    // Wait for the OAuth callback
    let (mut stream, _) = listener
        .accept()
        .await
        .context("Failed to accept connection")?;

    let mut reader = BufReader::new(&mut stream);
    let mut http_request = String::new();
    reader
        .read_line(&mut http_request)
        .await
        .context("Failed to read HTTP request")?;

    // Parse the callback URL first so the page can reflect the outcome.
    let path = http_request
        .split_whitespace()
        .nth(1)
        .ok_or_else(|| anyhow!("Invalid HTTP request format"))?;
    let callback_url = format!("http://localhost:{}{}", port, path);
    let url = Url::parse(&callback_url).context("Failed to parse callback URL")?;

    let param = |key: &str| {
        url.query_pairs()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.to_string())
    };
    let code = param("code");
    let state = param("state");
    // The provider reports denial/failure via `error` (e.g. access_denied).
    let error = param("error");

    let success = code.is_some() && error.is_none();
    let page = landing_html(success, provider, error.as_deref());
    stream
        .write_all(http_response(&page).as_bytes())
        .await
        .context("Failed to write HTTP response")?;
    stream
        .flush()
        .await
        .context("Failed to flush HTTP response")?;

    if let Some(e) = error {
        return Err(anyhow!("provider returned an error: {e}"));
    }
    Ok(OAuthCallbackParams {
        code: code.ok_or_else(|| anyhow!("Authorization code not found in callback URL"))?,
        state: state.ok_or_else(|| anyhow!("State not found in callback URL"))?,
    })
}
