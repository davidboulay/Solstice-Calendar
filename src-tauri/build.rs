fn main() {
    // Optional build-time overrides for the turnkey Google Meet OAuth (see
    // src/google_meet.rs). Both are non-secret and committable: CLIENT_ID is the
    // public "Desktop" OAuth client id, PROXY_URL is the n8n OAuth proxy webhook
    // that holds the confidential client_secret server-side. If unset, the
    // compiled-in defaults are used. No client secret is ever baked into the
    // binary — that lives only on the proxy.
    // SOLSTICE_MS_CLIENT_ID overrides the Microsoft (Outlook) app registration
    // id the same way (see src/engine/ms/mod.rs); also public, no secret.
    for key in [
        "SOLSTICE_GOOGLE_CLIENT_ID",
        "SOLSTICE_OAUTH_PROXY_URL",
        "SOLSTICE_MS_CLIENT_ID",
    ] {
        println!("cargo:rerun-if-env-changed={key}");
        if let Ok(val) = std::env::var(key)
            && !val.is_empty()
        {
            println!("cargo:rustc-env={key}={val}");
        }
    }
    tauri_build::build()
}
