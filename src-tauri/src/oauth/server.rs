use anyhow::{Context, Result, anyhow};
use socket2::{Domain, Socket, Type};
use std::collections::HashMap;
use std::net::SocketAddr;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use url::Url;

pub struct OAuthCallbackParams {
    pub code: String,
    pub state: String,
}

const SUCCESS_RESPONSE: &str = r##"HTTP/1.1 200 OK
Content-Type: text/html; charset=utf-8
Connection: close

<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Connected to CosmiCal</title>
  <style>
    :root {
      --accent: #d33a30;
      --bg: #f5f5f4;
      --card: #ffffff;
      --fg: #1c1917;
      --muted: #78716c;
      --border: rgba(0,0,0,.06);
      --shadow: 0 20px 60px -20px rgba(0,0,0,.25);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0c0a09; --card: #1c1917; --fg: #fafaf9; --muted: #a8a29e;
        --border: rgba(255,255,255,.08);
        --shadow: 0 24px 70px -20px rgba(0,0,0,.7);
      }
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Inter", sans-serif;
      background:
        radial-gradient(1200px 600px at 50% -10%, color-mix(in srgb, var(--accent) 14%, transparent), transparent 60%),
        var(--bg);
      color: var(--fg);
      display: flex; align-items: center; justify-content: center; padding: 24px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 20px;
      box-shadow: var(--shadow);
      padding: 40px 40px 32px;
      max-width: 400px; width: 100%;
      text-align: center;
      animation: rise .5s cubic-bezier(.16,1,.3,1) both;
    }
    @keyframes rise { from { opacity: 0; transform: translateY(12px) scale(.98); } to { opacity: 1; transform: none; } }
    .badge {
      width: 72px; height: 72px; margin: 0 auto 22px;
      border-radius: 50%;
      background: var(--accent);
      display: flex; align-items: center; justify-content: center;
      box-shadow: 0 10px 30px -8px color-mix(in srgb, var(--accent) 70%, transparent);
      animation: pop .45s cubic-bezier(.16,1,.3,1) .12s both;
    }
    @keyframes pop { from { transform: scale(.6); opacity: 0; } to { transform: scale(1); opacity: 1; } }
    .badge svg { width: 38px; height: 38px; }
    .badge path { stroke-dasharray: 30; stroke-dashoffset: 30; animation: draw .5s ease .4s forwards; }
    @keyframes draw { to { stroke-dashoffset: 0; } }
    h1 { font-size: 22px; margin: 0 0 8px; letter-spacing: -.01em; }
    p { color: var(--muted); font-size: 15px; line-height: 1.5; margin: 0; }
    .brand {
      margin-top: 26px; font-size: 12px; font-weight: 600; letter-spacing: .12em;
      text-transform: uppercase; color: var(--muted);
      display: inline-flex; align-items: center; gap: 8px;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--accent); }
  </style>
</head>
<body>
  <main class="card">
    <div class="badge" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none">
        <path d="M5 13l4 4L19 7" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    </div>
    <h1>You're connected</h1>
    <p>Your calendar is linked. You can close this tab and head back to CosmiCal &mdash; it's already syncing.</p>
    <div class="brand"><span class="dot"></span> CosmiCal</div>
  </main>
  <script>
    // Best-effort auto-close once the account is linked (browsers may block it
    // for tabs they didn't open via script; the copy covers that case).
    setTimeout(function () { try { window.close(); } catch (e) {} }, 2500);
  </script>
</body>
</html>
"##;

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
/// 3. Sends a success HTML response to the browser
/// 4. Extracts and returns the authorization code from the URL
pub async fn handle_oauth_callback(
    listener: TcpListener,
    port: u16,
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

    // Send success response to browser
    stream
        .write_all(SUCCESS_RESPONSE.as_bytes())
        .await
        .context("Failed to write HTTP response")?;
    stream
        .flush()
        .await
        .context("Failed to flush HTTP response")?;

    // Extract the authorization code from the callback URL
    let path = http_request
        .split_whitespace()
        .nth(1)
        .ok_or_else(|| anyhow!("Invalid HTTP request format"))?;

    let callback_url = format!("http://localhost:{}{}", port, path);
    let url = Url::parse(&callback_url).context("Failed to parse callback URL")?;

    let code = url
        .query_pairs()
        .find(|(key, _)| key == "code")
        .map(|(_, value)| value.to_string())
        .ok_or_else(|| anyhow!("Authorization code not found in callback URL"))?;

    let state = url
        .query_pairs()
        .find(|(key, _)| key == "state")
        .map(|(_, value)| value.to_string())
        .ok_or_else(|| anyhow!("State not found in callback URL"))?;

    Ok(OAuthCallbackParams { code, state })
}

/// Waits for a callback and returns all query parameters as a HashMap.
/// Used for HostedOAuth which returns access_token, refresh_token, etc.
pub async fn handle_generic_callback(
    listener: TcpListener,
    port: u16,
) -> Result<HashMap<String, String>> {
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

    stream
        .write_all(SUCCESS_RESPONSE.as_bytes())
        .await
        .context("Failed to write HTTP response")?;
    stream
        .flush()
        .await
        .context("Failed to flush HTTP response")?;

    let path = http_request
        .split_whitespace()
        .nth(1)
        .ok_or_else(|| anyhow!("Invalid HTTP request format"))?;

    let callback_url = format!("http://localhost:{}{}", port, path);
    let url = Url::parse(&callback_url).context("Failed to parse callback URL")?;

    let params: HashMap<String, String> = url
        .query_pairs()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();

    Ok(params)
}
