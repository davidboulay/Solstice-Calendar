//! Per-account secret storage (Google refresh tokens, iCloud app passwords).
//!
//! The old path kept a single global Google refresh token in the plaintext
//! config; here each account gets its own secret, keyed by `AccountId`. Secrets
//! live in a dedicated `0600` file under the app data dir — the same trust
//! level as the existing config, but isolated and never logged. A keyring
//! backend can slot in behind this same API later.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use anyhow::{anyhow, Context, Result};

/// Serializes every read-modify-write of the credentials file in this
/// process, so two concurrent `put`s can't each drop the other's secret.
static WRITE_LOCK: Mutex<()> = Mutex::new(());
/// Makes each temp file name unique within the process.
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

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
        let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let mut map = self.load()?;
        map.insert(account.0.clone(), secret.to_string());
        self.save(&map)
    }

    pub fn delete(&self, account: &AccountId) -> Result<()> {
        let _guard = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let mut map = self.load()?;
        map.remove(&account.0);
        self.save(&map)
    }

    fn load(&self) -> Result<BTreeMap<String, String>> {
        match std::fs::read(&self.path) {
            // A file that doesn't parse must never read as "no secrets": the
            // next save would then keep one account and erase every other.
            // Keep a copy for recovery and refuse to go on.
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| {
                let backup = self.path.with_extension("json.corrupt");
                let saved = std::fs::copy(&self.path, &backup).is_ok();
                if saved {
                    restrict_permissions(&backup);
                }
                log::error!(
                    "credentials file {} is corrupt ({e}); {}",
                    self.path.display(),
                    if saved { "copied to .corrupt" } else { "backup failed" }
                );
                anyhow!("credentials file is corrupt ({e}); not reading or overwriting it")
            }),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(e).context("read credentials"),
        }
    }

    fn save(&self, map: &BTreeMap<String, String>) -> Result<()> {
        let json = serde_json::to_vec_pretty(map)?;
        // Write a uniquely named temp file (created 0600 before any secret is
        // written) then rename, so a crash can't truncate secrets and two
        // writers never share a temp file.
        let tmp = self.path.with_extension(format!(
            "json.{}.{}.tmp",
            std::process::id(),
            TMP_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let written = (|| -> Result<()> {
            let mut f = create_private(&tmp).context("create credentials temp file")?;
            f.write_all(&json).context("write credentials")?;
            f.sync_all().context("flush credentials")?;
            Ok(())
        })();
        if let Err(e) = written {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
        if let Err(e) = std::fs::rename(&tmp, &self.path) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e).context("commit credentials");
        }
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

/// Create a new file (failing if it exists) readable by the owner only.
fn create_private(path: &Path) -> std::io::Result<std::fs::File> {
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    opts.open(path)
}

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

    #[test]
    fn corrupt_file_errors_and_is_preserved() {
        let dir = std::env::temp_dir().join(format!("cc-cred-corrupt-{}", std::process::id()));
        let store = CredentialStore::open(&dir).unwrap();
        let path = dir.join("credentials.json");
        std::fs::write(&path, b"{\"google:a\": \"secret-A\", oops").unwrap();

        let a = AccountId("google:a".into());
        let b = AccountId("google:b".into());
        assert!(store.get(&a).is_err());
        // A put must not replace the unreadable file with a one-account map.
        assert!(store.put(&b, "secret-B").is_err());
        let after = std::fs::read(&path).unwrap();
        assert_eq!(after, b"{\"google:a\": \"secret-A\", oops");
        assert!(dir.join("credentials.json.corrupt").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_puts_keep_every_secret() {
        let dir = std::env::temp_dir().join(format!("cc-cred-conc-{}", std::process::id()));
        let path = dir.clone();
        let handles: Vec<_> = (0..8)
            .map(|i| {
                let path = path.clone();
                std::thread::spawn(move || {
                    let store = CredentialStore::open(&path).unwrap();
                    store
                        .put(&AccountId(format!("acct:{i}")), &format!("s{i}"))
                        .unwrap();
                })
            })
            .collect();
        for h in handles {
            h.join().unwrap();
        }
        let store = CredentialStore::open(&dir).unwrap();
        for i in 0..8 {
            assert_eq!(
                store.get(&AccountId(format!("acct:{i}"))).unwrap(),
                Some(format!("s{i}"))
            );
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join("credentials.json"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
