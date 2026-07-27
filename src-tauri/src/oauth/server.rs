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

/// The OAuth return page (design: OAUTH_PAGE.md / redesign §5a-5b). A flat
/// Solstice-voiced card — square corners, no shadow, no celebration red (red
/// appears only in the logo mark), no buttons and no auto-close: the tab is
/// disposable. Follows the OS scheme via prefers-color-scheme with the app
/// themes' primitives.
///
/// The page renders at redirect time, before the token exchange resolves the
/// account's address, so the footer identity is the provider display name
/// rather than the email the spec shows.
fn landing_html(success: bool, provider: &str, error_detail: Option<&str>) -> String {
    let (headline, dek, dot_color, footer) = if success {
        (
            "Your calendar is connected.",
            "Close this tab and return to Solstice. Your events are already syncing.",
            "#4C8055",
            format!("{provider} · connected"),
        )
    } else {
        (
            "We couldn\u{2019}t connect that account.",
            "The sign-in didn\u{2019}t finish. Return to Solstice and try again.",
            "#B0392A",
            format!("{provider} · not connected"),
        )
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
<title>Solstice Calendar</title>
<style>
  :root {{
    --background: #F6F4F1;
    --card: #FBFAF8;
    --border: #DED7CE;
    --rule: #E9E4DD;
    --foreground: #2B2318;
    --muted: #6E5F49;
  }}
  @media (prefers-color-scheme: dark) {{
    :root {{
      --background: #201B14;
      --card: #262019;
      --border: #372F25;
      --rule: #302921;
      --foreground: #F2EEE8;
      --muted: #968C7F;
    }}
  }}
  * {{ box-sizing: border-box; }}
  html, body {{ height: 100%; margin: 0; }}
  body {{
    font-family: "Inter Tight", system-ui, -apple-system, "Segoe UI", sans-serif;
    background: var(--background);
    color: var(--foreground);
    display: flex; align-items: center; justify-content: center;
    padding: 56px 24px;
  }}
  .card {{
    width: min(420px, 100%);
    background: var(--card);
    border: 1px solid var(--border);
  }}
  .top {{ padding: 36px 40px 32px; }}
  .lockup {{ display: flex; align-items: center; gap: 10px; }}
  .lockup svg {{ width: 22px; height: 22px; display: block; }}
  .wordmark {{
    font-size: 12px; font-weight: 600; letter-spacing: 0.10em;
    color: var(--foreground);
  }}
  h1 {{
    margin: 28px 0 0;
    font-size: 28px; font-weight: 600;
    letter-spacing: -0.02em; line-height: 1.15;
  }}
  .dek {{
    margin: 12px 0 0;
    font-size: 14px; font-weight: 400; line-height: 1.55;
    color: var(--muted);
    max-width: 31ch;
  }}
  .footer {{
    border-top: 1px solid var(--rule);
    padding: 20px 40px;
    display: flex; align-items: center; gap: 12px;
    font-size: 12px; font-weight: 400; color: var(--muted);
  }}
  .dot {{ width: 7px; height: 7px; border-radius: 50%; background: {dot_color}; flex: none; }}
</style>
</head>
<body>
{support_comment}
<main class="card">
  <div class="top">
    <div class="lockup">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="42" r="15" fill="#B0392A"/>
        <rect x="16" y="62" width="68" height="5" fill="var(--foreground)"/>
      </svg>
      <span class="wordmark">SOLSTICE CALENDAR</span>
    </div>
    <h1>{headline}</h1>
    <p class="dek">{dek}</p>
  </div>
  <div class="footer"><span class="dot"></span>{footer}</div>
</main>
</body>
</html>
"##
    )
}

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
