//! Per-account secret storage (Google refresh tokens, iCloud app passwords).
//!
//! The old path kept a single global Google refresh token in the plaintext
//! config; here each account gets its own secret, keyed by `AccountId`. Secrets
//! live in a dedicated `0600` file under the app data dir — the same trust
//! level as the existing config, but isolated and never logged. A keyring
//! backend can slot in behind this same API later (see MODERNIZATION.md).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

use super::model::AccountId;

pub struct CredentialStore {
    path: PathBuf,
}

impl CredentialStore {
    /// Store secrets in `<dir>/credentials.json`, creating `dir` if needed.
    pub fn open(dir: impl AsRef<Path>) -> Result<Self> {
        let dir = dir.as_ref();
        std::fs::create_dir_all(dir).context("create credentials dir")?;
        Ok(Self {
            path: dir.join("credentials.json"),
        })
    }

    pub fn get(&self, account: &AccountId) -> Result<Option<String>> {
        Ok(self.load()?.remove(&account.0))
    }

    pub fn put(&self, account: &AccountId, secret: &str) -> Result<()> {
        let mut map = self.load()?;
        map.insert(account.0.clone(), secret.to_string());
        self.save(&map)
    }

    pub fn delete(&self, account: &AccountId) -> Result<()> {
        let mut map = self.load()?;
        map.remove(&account.0);
        self.save(&map)
    }

    fn load(&self) -> Result<BTreeMap<String, String>> {
        match std::fs::read(&self.path) {
            Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or_default()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(e).context("read credentials"),
        }
    }

    fn save(&self, map: &BTreeMap<String, String>) -> Result<()> {
        let json = serde_json::to_vec_pretty(map)?;
        // Write via a temp file then rename so a crash can't truncate secrets.
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, &json).context("write credentials")?;
        restrict_permissions(&tmp);
        std::fs::rename(&tmp, &self.path).context("commit credentials")?;
        Ok(())
    }
}

#[cfg(unix)]
fn restrict_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    // Owner read/write only — never group/other.
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn restrict_permissions(_path: &Path) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_isolation() {
        let dir = std::env::temp_dir().join(format!("cc-cred-{}", std::process::id()));
        let store = CredentialStore::open(&dir).unwrap();
        let a = AccountId("google:me@example.com".into());
        let b = AccountId("google:work@example.com".into());

        assert!(store.get(&a).unwrap().is_none());
        store.put(&a, "refresh-A").unwrap();
        store.put(&b, "refresh-B").unwrap();
        // Each account keeps its own secret — the multi-account bug's root cause.
        assert_eq!(store.get(&a).unwrap().as_deref(), Some("refresh-A"));
        assert_eq!(store.get(&b).unwrap().as_deref(), Some("refresh-B"));

        store.delete(&a).unwrap();
        assert!(store.get(&a).unwrap().is_none());
        assert_eq!(store.get(&b).unwrap().as_deref(), Some("refresh-B"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
