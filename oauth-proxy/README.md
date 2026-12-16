# Google OAuth proxy (Cloudflare Worker)

`worker.js` adds Google's client secret to Solstice's two token requests, so
the secret never ships in the app. It stores and logs nothing.

- **Worker name:** `solstice-oauth-proxy` (Cloudflare account of davidboulay.com)
- **Route:** `n8n.davidboulay.com/webhook/cosmical/google/oauth/token*`, the
  address every Solstice build calls (`google_meet::PROXY_URL`). The route
  answers before the request reaches the homelab tunnel, so it doesn't depend
  on the homelab. It replaced the n8n workflow on 2026-12-16.
- **Bindings:** `GOOGLE_CLIENT_ID` (plain text) and `GOOGLE_CLIENT_SECRET`
  (secret, set in the dashboard: Workers & Pages → solstice-oauth-proxy →
  Settings → Variables and Secrets). Never commit the secret.
- **Observability is off** on purpose: requests carry users' tokens.

## Test from outside

```sh
ip=$(dig +short n8n.davidboulay.com @1.1.1.1 | tail -1)
curl -s --resolve n8n.davidboulay.com:443:$ip \
  -H 'Content-Type: application/json' \
  -d '{"grant_type":"refresh_token","refresh_token":"dummy"}' \
  https://n8n.davidboulay.com/webhook/cosmical/google/oauth/token
# → {"error":"invalid_grant",...}: the Worker reached Google with valid client
#   credentials. {"error":"invalid_client"} means the secret is wrong or missing.
```

## Redeploy

Upload `worker.js` as an ES module named `worker.js` to the script, keeping
the bindings (`keep_bindings: ["secret_text"]` in the upload metadata keeps
the secret).
