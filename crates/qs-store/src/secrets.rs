//! Saved passwords, encrypted in `passwords.json` in the data directory.
//!
//! Each password is sealed with AES-256-GCM under a random key made once
//! per install and kept in `passwords.key` beside it. Both files are
//! readable only by the user (mode 0600 on Unix). Like DBeaver's saved
//! credentials, this keeps passwords out of plain sight, out of the
//! profiles file and out of backups of it, without the OS asking to allow
//! each read. It does not stop a program running as the same user, which
//! can read the key as well.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use qs_core::{Error, Result};
use serde::{Deserialize, Serialize};

use crate::dirs::DataDir;
use crate::files::write_atomic;
use crate::{Notice, Recovered};

/// Somewhere passwords can be kept, one per profile id.
pub trait Secrets: Send + Sync {
    /// The saved password for `account`, or `None` when there is none.
    fn get(&self, account: &str) -> Result<Option<String>>;
    /// Saves `password` for `account`, replacing any saved one.
    fn set(&self, account: &str, password: &str) -> Result<()>;
    /// Forgets the password for `account`. Forgetting one that was never
    /// saved is not an error.
    fn delete(&self, account: &str) -> Result<()>;
}

const KEY_LEN: usize = 32;
const NONCE_LEN: usize = 12;
const FORMAT: u32 = 1;

/// The passwords file: each entry is hex of nonce then ciphertext, sealed
/// with the profile id as associated data so an entry cannot be moved to
/// another profile.
#[derive(Default, Serialize, Deserialize)]
struct File {
    version: u32,
    entries: BTreeMap<String, String>,
}

/// Passwords encrypted in a file, with the key in another.
pub struct EncryptedFile {
    path: PathBuf,
    cipher: Aes256Gcm,
    entries: Mutex<BTreeMap<String, String>>,
}

impl EncryptedFile {
    /// Opens the passwords in `dir`, making the key on first use.
    ///
    /// Nothing here stops the app from starting. A passwords file that
    /// cannot be read is moved aside and the store starts empty. A key that
    /// cannot be read is moved aside with the passwords encrypted under it
    /// (both kept, in case the key can be restored), and a new key is made.
    /// Either way the passwords are asked for again, and the returned
    /// notices say why.
    pub fn open(dir: &DataDir) -> Result<(EncryptedFile, Vec<Notice>)> {
        let mut notices = Vec::new();
        let path = dir.passwords();
        let key = match load_or_make_key(&dir.password_key()) {
            Ok(key) => key,
            Err(KeyProblem::Unreadable(reason)) => {
                notices.push(set_aside(&dir.password_key(), &reason)?);
                if path.exists() {
                    notices.push(set_aside(
                        &path,
                        "its key could not be read, so its passwords cannot be decrypted",
                    )?);
                }
                load_or_make_key(&dir.password_key()).map_err(KeyProblem::into_error)?
            }
            Err(KeyProblem::Other(err)) => return Err(err),
        };
        let entries = match std::fs::read(&path) {
            Ok(bytes) => match serde_json::from_slice::<File>(&bytes) {
                Ok(file) => file.entries,
                Err(err) => {
                    notices.push(set_aside(&path, &err.to_string())?);
                    BTreeMap::new()
                }
            },
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
            Err(err) => {
                return Err(Error::storage(format!(
                    "could not read {}: {err}",
                    path.display()
                )));
            }
        };
        let cipher =
            Aes256Gcm::new_from_slice(&key).map_err(|_| Error::internal("bad key length"))?;
        Ok((
            EncryptedFile {
                path,
                cipher,
                entries: Mutex::new(entries),
            },
            notices,
        ))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, String>> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn save(&self, entries: &BTreeMap<String, String>) -> Result<()> {
        let file = File {
            version: FORMAT,
            entries: entries.clone(),
        };
        let json = serde_json::to_vec_pretty(&file).map_err(|e| Error::internal(e.to_string()))?;
        write_atomic(&self.path, &json)?;
        private(&self.path)
    }

    fn seal(&self, account: &str, password: &str) -> Result<String> {
        let mut nonce = [0u8; NONCE_LEN];
        getrandom::fill(&mut nonce).map_err(|e| Error::internal(format!("no randomness: {e}")))?;
        let sealed = self
            .cipher
            .encrypt(
                &Nonce::from(nonce),
                Payload {
                    msg: password.as_bytes(),
                    aad: account.as_bytes(),
                },
            )
            .map_err(|_| Error::internal("the password could not be encrypted"))?;
        let mut out = nonce.to_vec();
        out.extend_from_slice(&sealed);
        Ok(hex::encode(out))
    }

    fn open_entry(&self, account: &str, entry: &str) -> Option<String> {
        let bytes = hex::decode(entry).ok()?;
        if bytes.len() < NONCE_LEN {
            return None;
        }
        let (nonce, sealed) = bytes.split_at(NONCE_LEN);
        let nonce = Nonce::try_from(nonce).ok()?;
        let plain = self
            .cipher
            .decrypt(
                &nonce,
                Payload {
                    msg: sealed,
                    aad: account.as_bytes(),
                },
            )
            .ok()?;
        String::from_utf8(plain).ok()
    }
}

impl Secrets for EncryptedFile {
    fn get(&self, account: &str) -> Result<Option<String>> {
        let Some(entry) = self.lock().get(account).cloned() else {
            return Ok(None);
        };
        let password = self.open_entry(account, &entry);
        if password.is_none() {
            // Sealed under another key (the key file was lost or replaced):
            // treated as not saved, so the password is asked for again.
            tracing::warn!("a saved password could not be decrypted and will be asked for again");
        }
        Ok(password)
    }

    fn set(&self, account: &str, password: &str) -> Result<()> {
        let sealed = self.seal(account, password)?;
        let mut entries = self.lock();
        let mut next = entries.clone();
        next.insert(account.to_owned(), sealed);
        self.save(&next)?;
        *entries = next;
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<()> {
        let mut entries = self.lock();
        if !entries.contains_key(account) {
            return Ok(());
        }
        let mut next = entries.clone();
        next.remove(account);
        self.save(&next)?;
        *entries = next;
        Ok(())
    }
}

/// Why the key could not be had.
enum KeyProblem {
    /// The file is there but is not a key; it can be set aside.
    Unreadable(String),
    /// Anything else (no permission, a full disk): reported as it is.
    Other(Error),
}

impl KeyProblem {
    fn into_error(self) -> Error {
        match self {
            KeyProblem::Unreadable(reason) => Error::storage(reason),
            KeyProblem::Other(err) => err,
        }
    }
}

/// Moves `path` aside and says so, for the UI.
fn set_aside(path: &Path, reason: &str) -> Result<Notice> {
    let kept_as = crate::files::move_aside(path, crate::now_ms())?;
    tracing::warn!(
        "{} could not be read ({reason}); kept as {}",
        path.display(),
        kept_as.display()
    );
    Ok(Notice::Recovered(Recovered {
        file: path.to_path_buf(),
        kept_as,
        reason: reason.to_owned(),
    }))
}

/// The key at `path`, made and saved (readable only by the user) if there
/// is none yet.
fn load_or_make_key(path: &Path) -> std::result::Result<[u8; KEY_LEN], KeyProblem> {
    match std::fs::read_to_string(path) {
        Ok(text) => hex::decode(text.trim())
            .ok()
            .and_then(|bytes| <[u8; KEY_LEN]>::try_from(bytes).ok())
            .ok_or_else(|| KeyProblem::Unreadable("it is not a key".into())),
        Err(err) if err.kind() == std::io::ErrorKind::InvalidData => {
            Err(KeyProblem::Unreadable("it is not text".into()))
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let mut key = [0u8; KEY_LEN];
            getrandom::fill(&mut key)
                .map_err(|e| KeyProblem::Other(Error::internal(format!("no randomness: {e}"))))?;
            write_atomic(path, format!("{}\n", hex::encode(key)).as_bytes())
                .map_err(KeyProblem::Other)?;
            private(path).map_err(KeyProblem::Other)?;
            Ok(key)
        }
        Err(err) => Err(KeyProblem::Other(Error::storage(format!(
            "could not read {}: {err}",
            path.display()
        )))),
    }
}

/// Makes `path` readable and writable only by its owner.
fn private(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .map_err(|e| Error::storage(format!("could not protect {}: {e}", path.display())))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// Passwords held in memory, for tests.
#[derive(Default)]
pub struct MemorySecrets {
    entries: Mutex<HashMap<String, String>>,
}

impl MemorySecrets {
    /// An empty store.
    pub fn new() -> MemorySecrets {
        MemorySecrets::default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, String>> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Secrets for MemorySecrets {
    fn get(&self, account: &str) -> Result<Option<String>> {
        Ok(self.lock().get(account).cloned())
    }

    fn set(&self, account: &str, password: &str) -> Result<()> {
        self.lock().insert(account.to_owned(), password.to_owned());
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<()> {
        self.lock().remove(account);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round_trip(secrets: &dyn Secrets, account: &str) -> Result<()> {
        secrets.delete(account)?;
        assert_eq!(secrets.get(account)?, None);
        secrets.set(account, "")?;
        assert_eq!(secrets.get(account)?, Some(String::new()));
        secrets.set(account, "p@ss wörd")?;
        assert_eq!(secrets.get(account)?.as_deref(), Some("p@ss wörd"));
        secrets.delete(account)?;
        secrets.delete(account)?;
        assert_eq!(secrets.get(account)?, None);
        Ok(())
    }

    #[test]
    fn memory_secrets_behave_like_any_secret_store() -> Result<()> {
        round_trip(&MemorySecrets::new(), "profile")
    }

    fn dir() -> Result<(tempfile::TempDir, DataDir)> {
        let tmp = tempfile::tempdir().map_err(|e| Error::internal(e.to_string()))?;
        let dir = DataDir::at(tmp.path());
        Ok((tmp, dir))
    }

    #[test]
    fn the_encrypted_file_behaves_like_any_secret_store() -> Result<()> {
        let (_tmp, dir) = dir()?;
        round_trip(&EncryptedFile::open(&dir)?.0, "profile")
    }

    #[test]
    fn passwords_survive_a_restart_and_never_appear_in_the_file() -> Result<()> {
        let (_tmp, dir) = dir()?;
        EncryptedFile::open(&dir)?
            .0
            .set("prod", "hunter2-long-enough")?;
        let text =
            std::fs::read_to_string(dir.passwords()).map_err(|e| Error::internal(e.to_string()))?;
        assert!(!text.contains("hunter2"), "{text}");
        assert_eq!(
            EncryptedFile::open(&dir)?.0.get("prod")?.as_deref(),
            Some("hunter2-long-enough")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for path in [dir.passwords(), dir.password_key()] {
                let mode = std::fs::metadata(&path)
                    .map_err(|e| Error::internal(e.to_string()))?
                    .permissions()
                    .mode();
                assert_eq!(mode & 0o777, 0o600, "{}", path.display());
            }
        }
        Ok(())
    }

    #[test]
    fn an_entry_cannot_be_moved_to_another_profile_or_read_with_another_key() -> Result<()> {
        let (_tmp, dir) = dir()?;
        let store = EncryptedFile::open(&dir)?.0;
        store.set("a", "secret")?;
        let sealed = store.lock().get("a").cloned().unwrap_or_default();
        store.lock().insert("b".into(), sealed);
        assert_eq!(store.get("b")?, None);

        // A lost key makes saved passwords unreadable, not an error.
        std::fs::remove_file(dir.password_key()).map_err(|e| Error::internal(e.to_string()))?;
        assert_eq!(EncryptedFile::open(&dir)?.0.get("a")?, None);
        Ok(())
    }

    #[test]
    fn an_unreadable_file_is_kept_aside_and_the_store_starts_empty() -> Result<()> {
        let (_tmp, dir) = dir()?;
        std::fs::create_dir_all(dir.root()).map_err(|e| Error::internal(e.to_string()))?;
        std::fs::write(dir.passwords(), "not json").map_err(|e| Error::internal(e.to_string()))?;
        let (store, notices) = EncryptedFile::open(&dir)?;
        assert!(
            matches!(notices.as_slice(), [Notice::Recovered(r)] if r.file == dir.passwords()),
            "{notices:?}"
        );
        assert_eq!(store.get("a")?, None);
        store.set("a", "x")?;
        let kept = std::fs::read_dir(dir.root())
            .map_err(|e| Error::internal(e.to_string()))?
            .filter_map(|e| e.ok())
            .any(|e| e.file_name().to_string_lossy().contains("corrupt"));
        assert!(kept);
        Ok(())
    }

    #[test]
    fn a_damaged_key_is_kept_aside_with_its_passwords_and_a_new_one_made() -> Result<()> {
        let (_tmp, dir) = dir()?;
        EncryptedFile::open(&dir)?.0.set("prod", "hunter2")?;
        std::fs::write(dir.password_key(), "not a key at all")
            .map_err(|e| Error::internal(e.to_string()))?;

        let (store, notices) = EncryptedFile::open(&dir)?;
        let files: Vec<_> = notices
            .iter()
            .map(|n| match n {
                Notice::Recovered(r) => r.file.clone(),
                Notice::NewerFormat { file, .. } => file.clone(),
            })
            .collect();
        assert_eq!(files, [dir.password_key(), dir.passwords()]);
        // The app starts; the password is asked for again, and saving works.
        assert_eq!(store.get("prod")?, None);
        store.set("prod", "again")?;
        assert_eq!(
            EncryptedFile::open(&dir)?.0.get("prod")?.as_deref(),
            Some("again")
        );
        // Both damaged files are kept, in case the key can be restored.
        let kept = std::fs::read_dir(dir.root())
            .map_err(|e| Error::internal(e.to_string()))?
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains("corrupt"))
            .count();
        assert_eq!(kept, 2);
        Ok(())
    }
}
