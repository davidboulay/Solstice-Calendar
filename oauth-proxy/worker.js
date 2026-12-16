/**
 * Solstice's Google OAuth proxy, as a Cloudflare Worker.
 *
 * The app can't ship Google's client secret, so its two token requests come
 * here instead of going to Google directly:
 *   { grant_type: "authorization_code", code, code_verifier, redirect_uri }
 *   { grant_type: "refresh_token", refresh_token }
 * The Worker adds client_id and client_secret, forwards the request to
 * Google's token endpoint, and returns Google's JSON unchanged.
 *
 * It stores nothing and logs nothing: no KV, no D1, observability off, and no
 * console.log of request or response. Tokens only pass through memory.
 *
 * Google's own errors come back with HTTP 200 and Google's JSON body
 * ({ error, error_description }), as the earlier n8n proxy did; the app reads
 * `error` from the body (src-tauri/src/google_meet.rs, post_proxy).
 *
 * Bindings: GOOGLE_CLIENT_ID (plain text), GOOGLE_CLIENT_SECRET (secret).
 */

const TOKEN_URL = "https://oauth2.googleapis.com/token"
const MAX_BODY = 8 * 1024

// Only the fields each grant needs travel on; anything else is dropped.
const FIELDS = {
  authorization_code: ["code", "code_verifier", "redirect_uri"],
  refresh_token: ["refresh_token"],
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  })

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405)
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      return json({ error: "proxy_not_configured" }, 503)
    }

    const raw = await request.text()
    if (raw.length > MAX_BODY) return json({ error: "request_too_large" }, 413)
    let input
    try {
      input = JSON.parse(raw)
    } catch {
      return json({ error: "invalid_json" }, 400)
    }

    const fields = FIELDS[input?.grant_type]
    if (!fields) return json({ error: "unsupported_grant_type" }, 400)

    const form = new URLSearchParams({
      grant_type: input.grant_type,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
    })
    for (const f of fields) {
      if (typeof input[f] !== "string" || !input[f]) {
        return json({ error: "invalid_request", error_description: `missing ${f}` }, 400)
      }
      form.set(f, input[f])
    }

    const res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form,
    })
    let body
    try {
      body = await res.json()
    } catch {
      return json(
        { error: "upstream_error", error_description: `Google answered ${res.status}` },
        502,
      )
    }
    // Google's errors (invalid_grant…) go back as 200 + body, like before.
    return json(body, res.ok || body?.error ? 200 : 502)
  },
}
