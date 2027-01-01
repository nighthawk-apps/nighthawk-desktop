//! Local encrypted address book (desktop-only; not part of UniFFI).
//!
//! Stored in `address_book.db` with authenticated encryption (AES-256-GCM)
//! using an OS keychain-backed key (fails closed if the OS keychain is unavailable).

use crate::keychain::{self, KeychainError};
use crate::paths::address_book_path;
use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit},
};
use anyhow::{Context, Result, anyhow};
use parking_lot::Mutex;
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::Path;

static ADDR_BOOK_LOCK: Mutex<()> = Mutex::new(());

const ADDR_BOOK_MAGIC: &[u8; 12] = b"DRK_ADDR_DB1";
const KEYRING_SERVICE: &str = "com.nighthawkapps.desktop.addressbook";
pub const MAX_ENTRIES: usize = 50;
/// Label length already enforced by [`apply_upsert`].
pub const MAX_LABEL_CHARS: usize = 64;
/// Matches the frontend payment-address cap.
pub const MAX_ADDRESS_CHARS: usize = 256;
/// Notes are optional; keep a stored row from growing without bound.
pub const MAX_NOTES_CHARS: usize = 512;
/// Ids from the UI are `c` plus a timestamp.
pub const MAX_ID_CHARS: usize = 64;
/// Ciphertext larger than this cannot be a well-formed book of [`MAX_ENTRIES`].
/// Pretty-printed JSON escapes a control character as `\u00XX` (6 bytes). Fifty
/// max-length rows of those characters exceed 256 KiB, so the cap is 512 KiB.
const MAX_DB_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressBookEntry {
    pub id: String,
    pub label: String,
    pub address: String,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AddressBookFile {
    entries: Vec<AddressBookEntry>,
}

pub(crate) fn keyring_account_for_root(data_root: &Path) -> String {
    format!(
        "addr_{}",
        hex::encode(&Sha256::digest(data_root.to_string_lossy().as_bytes())[..8])
    )
}

fn decode_key_hex(raw: &str) -> Option<[u8; 32]> {
    let bytes = hex::decode(raw.trim()).ok()?;
    if bytes.len() != 32 {
        return None;
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&bytes);
    Some(key)
}

/// Delete the address book encryption key from the OS keychain for a specific profile root.
pub fn delete_key_for_root(data_root: &Path) {
    keychain::delete(KEYRING_SERVICE, &keyring_account_for_root(data_root));
}

/// Without its key the file can never be read again, and it would block every
/// new entry. Move it to `address_book.db.lost-key`. An entry that the keychain
/// refuses to show is lost too, and is deleted so that a new key can be saved.
/// In a locked keychain the entry may be fine, so nothing changes.
pub fn set_aside_if_key_is_lost() {
    let _guard = ADDR_BOOK_LOCK.lock();
    let path = address_book_path();
    let account = keyring_account_for_root(&crate::paths::wallet_data_root());
    let refused = match keychain::get(KEYRING_SERVICE, &account) {
        Err(KeychainError::Missing) => false,
        Err(KeychainError::Unavailable) if keychain::works(KEYRING_SERVICE, &account) => true,
        _ => return,
    };
    let mut aside = path.clone().into_os_string();
    aside.push(".lost-key");
    let moved = match fs::rename(&path, aside) {
        Ok(()) => true,
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    };
    if refused && moved {
        keychain::delete(KEYRING_SERVICE, &account);
    }
}

/// Read-only key lookup helper: NEVER creates or overwrites a keyring entry.
fn read_key_with<G>(mut get: G) -> Result<[u8; 32]>
where
    G: FnMut() -> std::result::Result<String, KeychainError>,
{
    match get() {
        Ok(pw) => decode_key_hex(&pw)
            .ok_or_else(|| anyhow!("Address book key in OS keychain is malformed")),
        Err(KeychainError::Missing) => Err(anyhow!(
            "Address book key missing from OS keychain — refusing to overwrite"
        )),
        Err(KeychainError::Unavailable) => Err(anyhow!(
            "OS keychain unavailable or locked for address book key — refusing to overwrite"
        )),
    }
}

/// Write-path key lookup/creation helper: creates a new random key ONLY on
/// `KeychainError::Missing` and verifies read-back persistence. Never overwrites
/// on locked keychain, transient errors, or existing entries.
fn ensure_key_with<G, S, D>(mut get: G, mut set: S, mut delete: D) -> Result<[u8; 32]>
where
    G: FnMut() -> std::result::Result<String, KeychainError>,
    S: FnMut(&str) -> std::result::Result<(), KeychainError>,
    D: FnMut(),
{
    match get() {
        Ok(pw) => decode_key_hex(&pw).ok_or_else(|| {
            anyhow!("Address book key in OS keychain is malformed — refusing to overwrite")
        }),
        Err(KeychainError::Missing) => {
            let mut key = [0u8; 32];
            rand::rng().fill_bytes(&mut key);
            let encoded = hex::encode(key);
            set(&encoded).map_err(|_| {
                anyhow!("OS keychain rejected saving the address book encryption key")
            })?;
            // Round-trip read-back verification so silent keyring failures cannot
            // leave ciphertext that will never decrypt after restart.
            match get().ok().and_then(|s| decode_key_hex(&s)) {
                Some(stored) if stored == key => Ok(key),
                _ => {
                    delete();
                    anyhow::bail!("OS keychain failed read-back verification for address book key");
                }
            }
        }
        Err(KeychainError::Unavailable) => anyhow::bail!(
            "OS keychain unavailable or locked for address book encryption key; \
             refusing to overwrite or fall back to plaintext"
        ),
    }
}

fn read_entry(account: &str) -> std::result::Result<String, KeychainError> {
    keychain::get(KEYRING_SERVICE, account).map(|s| s.value.to_string())
}

/// Read an existing 32-byte AES-256 key for the active wallet data root.
/// Never creates or overwrites a keyring entry.
fn read_address_book_key() -> Result<[u8; 32]> {
    let data_root = crate::paths::wallet_data_root();
    #[cfg(test)]
    if data_root.to_string_lossy().contains("nh_test_") {
        return Ok([0x42u8; 32]);
    }
    let account = keyring_account_for_root(&data_root);
    read_key_with(|| read_entry(&account))
}

/// Load or create (ONLY on `NoEntry` + read-back verification) the 32-byte
/// AES-256 key for the active wallet data root.
fn ensure_address_book_key() -> Result<[u8; 32]> {
    let data_root = crate::paths::wallet_data_root();
    #[cfg(test)]
    if data_root.to_string_lossy().contains("nh_test_") {
        return Ok([0x42u8; 32]);
    }
    let account = keyring_account_for_root(&data_root);
    ensure_key_with(
        || read_entry(&account),
        |v| keychain::set(KEYRING_SERVICE, &account, v),
        || keychain::delete(KEYRING_SERVICE, &account),
    )
}

/// Reject a stored row whose id, label, address, or notes exceed the bounds.
fn validate_entry_fields(entry: &AddressBookEntry) -> Result<()> {
    if entry.id.chars().count() > MAX_ID_CHARS {
        return Err(anyhow!("address book entry id is too long"));
    }
    if entry.label.chars().count() > MAX_LABEL_CHARS {
        return Err(anyhow!("address book label is too long"));
    }
    if entry.address.chars().count() > MAX_ADDRESS_CHARS {
        return Err(anyhow!("address book address is too long"));
    }
    if entry.notes.chars().count() > MAX_NOTES_CHARS {
        return Err(anyhow!("address book notes are too long"));
    }
    Ok(())
}

/// Fail closed when a decrypted book is oversized or any field is out of bounds.
fn validate_loaded_book(file: &AddressBookFile) -> Result<()> {
    if file.entries.len() > MAX_ENTRIES {
        return Err(anyhow!(
            "address book has {} entries; maximum is {MAX_ENTRIES}",
            file.entries.len()
        ));
    }
    for entry in &file.entries {
        validate_entry_fields(entry)?;
    }
    Ok(())
}

/// Reject an upsert whose trimmed label or address is empty, or whose fields
/// exceed the stored-book bounds.
fn validate_upsert_entry(entry: &AddressBookEntry) -> Result<()> {
    if entry.label.trim().is_empty() || entry.address.trim().is_empty() {
        return Err(anyhow!("address book label and address are required"));
    }
    validate_entry_fields(entry)
}

/// Read `address_book.db` only after its length is within [`MAX_DB_BYTES`].
/// The read itself is capped so a file that grows after the stat still cannot
/// allocate more than one byte past the bound.
fn read_address_book_bytes(db_path: &Path) -> Result<Vec<u8>> {
    let meta = fs::metadata(db_path).context("stat address book db")?;
    if meta.len() > MAX_DB_BYTES as u64 {
        return Err(anyhow!("address book db is too large"));
    }
    let file = fs::File::open(db_path).context("read address book db")?;
    let mut bytes = Vec::new();
    file.take((MAX_DB_BYTES as u64).saturating_add(1))
        .read_to_end(&mut bytes)
        .context("read address book db")?;
    if bytes.len() > MAX_DB_BYTES {
        return Err(anyhow!("address book db is too large"));
    }
    Ok(bytes)
}

fn load() -> Result<AddressBookFile> {
    let db_path = address_book_path();

    if db_path.exists() {
        let bytes = read_address_book_bytes(&db_path)?;
        if bytes.len() < ADDR_BOOK_MAGIC.len() + 12 {
            return Err(anyhow!("address book db is corrupted or truncated"));
        }
        if &bytes[..ADDR_BOOK_MAGIC.len()] != ADDR_BOOK_MAGIC {
            return Err(anyhow!("invalid address book db magic header"));
        }
        let nonce_slice = &bytes[ADDR_BOOK_MAGIC.len()..ADDR_BOOK_MAGIC.len() + 12];
        let ciphertext = &bytes[ADDR_BOOK_MAGIC.len() + 12..];

        let key = read_address_book_key()?;
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| anyhow!("{e}"))?;
        let nonce = Nonce::try_from(nonce_slice).map_err(|e| anyhow!("{e}"))?;
        let decrypted = cipher
            .decrypt(&nonce, ciphertext)
            .map_err(|e| anyhow!("failed to decrypt address book db: {e}"))?;

        let file: AddressBookFile =
            serde_json::from_slice(&decrypted).context("parse address book")?;
        validate_loaded_book(&file)?;
        return Ok(file);
    }

    Ok(AddressBookFile::default())
}

/// On-disk length of an encrypted book whose JSON plaintext is `plaintext_len`.
fn encoded_address_book_len(plaintext_len: usize) -> usize {
    ADDR_BOOK_MAGIC
        .len()
        .saturating_add(12)
        .saturating_add(plaintext_len)
        .saturating_add(16)
}

/// Refuse a book whose encrypted file would exceed [`MAX_DB_BYTES`], so a
/// successful write cannot leave a store that the next load rejects.
fn ensure_encoded_book_fits(plaintext_len: usize) -> Result<()> {
    if encoded_address_book_len(plaintext_len) > MAX_DB_BYTES {
        return Err(anyhow!("address book db is too large"));
    }
    Ok(())
}

fn save(book: &AddressBookFile) -> Result<()> {
    let db_path = address_book_path();
    let plaintext = serde_json::to_vec_pretty(book)?;
    ensure_encoded_book_fits(plaintext.len())?;
    let key = ensure_address_book_key()?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| anyhow!("{e}"))?;

    let mut nonce_bytes = [0u8; 12];
    rand::rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from(nonce_bytes);

    let ciphertext = cipher
        .encrypt(&nonce, plaintext.as_slice())
        .map_err(|e| anyhow!("failed to encrypt address book: {e}"))?;

    let mut out = Vec::with_capacity(ADDR_BOOK_MAGIC.len() + 12 + ciphertext.len());
    out.extend_from_slice(ADDR_BOOK_MAGIC);
    out.extend_from_slice(&nonce_bytes);
    out.extend_from_slice(&ciphertext);
    if out.len() > MAX_DB_BYTES {
        return Err(anyhow!("address book db is too large"));
    }

    crate::paths::write_atomic(&db_path, &out, true).context("write address book db")?;
    Ok(())
}

pub fn list_entries() -> Result<Vec<AddressBookEntry>> {
    let _guard = ADDR_BOOK_LOCK.lock();
    Ok(load()?.entries)
}

/// Newest first. The same address (exact-case Base58) replaces the older row.
pub fn apply_upsert(entries: &mut Vec<AddressBookEntry>, entry: AddressBookEntry) {
    let label = entry.label.trim();
    let address = entry.address.trim();
    if label.is_empty() || address.is_empty() {
        return;
    }
    entries.retain(|e| e.address.trim() != address);
    entries.insert(
        0,
        AddressBookEntry {
            id: entry.id,
            label: label.chars().take(MAX_LABEL_CHARS).collect(),
            address: address.to_string(),
            notes: entry.notes,
        },
    );
    entries.truncate(MAX_ENTRIES);
}

pub fn upsert_entry(entry: AddressBookEntry) -> Result<Vec<AddressBookEntry>> {
    validate_upsert_entry(&entry)?;
    let _guard = ADDR_BOOK_LOCK.lock();
    let mut book = load()?;
    apply_upsert(&mut book.entries, entry);
    save(&book)?;
    Ok(book.entries)
}

pub fn remove_entry(id: &str) -> Result<Vec<AddressBookEntry>> {
    let _guard = ADDR_BOOK_LOCK.lock();
    let mut book = load()?;
    book.entries.retain(|e| e.id != id);
    save(&book)?;
    Ok(book.entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(label: &str, address: &str) -> AddressBookEntry {
        AddressBookEntry {
            id: format!("id-{label}"),
            label: label.into(),
            address: address.into(),
            notes: String::new(),
        }
    }

    #[test]
    fn upsert_preserves_case_distinct_base58_and_replaces_exact_match() {
        let mut rows = vec![entry("old", "Drk1abc")];
        apply_upsert(&mut rows, entry("Ada", "drk1abc"));
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].label, "Ada");
        assert_eq!(rows[0].address, "drk1abc");
        assert_eq!(rows[1].label, "old");
        assert_eq!(rows[1].address, "Drk1abc");

        apply_upsert(&mut rows, entry("AdaUpdated", "drk1abc"));
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].label, "AdaUpdated");
        assert_eq!(rows[1].label, "old");

        apply_upsert(&mut rows, entry("Bea", "drk1other"));
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].label, "Bea");
        assert_eq!(rows[1].label, "AdaUpdated");
        assert_eq!(rows[2].label, "old");
    }

    #[test]
    fn upsert_caps_at_fifty() {
        let mut rows = Vec::new();
        for i in 0..60 {
            apply_upsert(&mut rows, entry(&format!("n{i}"), &format!("addr{i}")));
        }
        assert_eq!(rows.len(), MAX_ENTRIES);
        assert_eq!(rows[0].label, "n59");
    }

    #[test]
    fn encryption_roundtrip_and_no_plaintext_leak() {
        let _guard = crate::paths::test_wallet_root_guard();
        let tmp_dir = std::env::temp_dir().join(format!("nh_test_{}", rand::random::<u64>()));
        let _ = fs::create_dir_all(&tmp_dir);
        crate::paths::set_wallet_data_root(Some(tmp_dir.clone()));

        let entry1 = entry("Alice", "drk1secretaddress123");
        upsert_entry(entry1.clone()).unwrap();

        let entries = list_entries().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].label, "Alice");
        assert_eq!(entries[0].address, "drk1secretaddress123");

        // Verify file is not plaintext json
        let db_bytes = fs::read(address_book_path()).unwrap();
        assert!(db_bytes.starts_with(ADDR_BOOK_MAGIC));
        let content_str = String::from_utf8_lossy(&db_bytes);
        assert!(!content_str.contains("drk1secretaddress123"));
        assert!(!content_str.contains("Alice"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(address_book_path())
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }

        crate::paths::set_wallet_data_root(None);
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn read_key_fails_closed_on_missing_or_locked_without_overwriting() {
        assert!(read_key_with(|| Err(KeychainError::Missing)).is_err());
        assert!(read_key_with(|| Err(KeychainError::Unavailable)).is_err());
        assert!(read_key_with(|| Ok("not-hex".into())).is_err());

        let expected = [0xab_u8; 32];
        let hex_key = hex::encode(expected);
        assert_eq!(read_key_with(|| Ok(hex_key.clone())).unwrap(), expected);
    }

    #[test]
    fn ensure_key_creates_only_on_no_entry_and_verifies_readback() {
        use std::cell::RefCell;

        let stored = RefCell::new(None::<String>);
        let mut set_calls = 0usize;
        let mut delete_calls = 0usize;

        let created = ensure_key_with(
            || stored.borrow().clone().ok_or(KeychainError::Missing),
            |val| {
                set_calls += 1;
                *stored.borrow_mut() = Some(val.to_string());
                Ok(())
            },
            || {
                delete_calls += 1;
                *stored.borrow_mut() = None;
            },
        )
        .unwrap();
        assert_eq!(set_calls, 1);
        assert_eq!(delete_calls, 0);
        assert_eq!(
            stored.borrow().as_deref(),
            Some(hex::encode(created).as_str())
        );

        // Second call returns the existing key without writing again.
        let again = ensure_key_with(
            || stored.borrow().clone().ok_or(KeychainError::Missing),
            |_| {
                set_calls += 1;
                Ok(())
            },
            || delete_calls += 1,
        )
        .unwrap();
        assert_eq!(again, created);
        assert_eq!(set_calls, 1);
    }

    #[test]
    fn ensure_key_refuses_overwrite_on_locked_or_corrupt_and_cleans_bad_readback() {
        let mut set_calls = 0usize;
        let locked = ensure_key_with(
            || Err(KeychainError::Unavailable),
            |_| {
                set_calls += 1;
                Ok(())
            },
            || {},
        );
        assert!(locked.is_err());
        assert_eq!(
            set_calls, 0,
            "locked keychain must never trigger set_password"
        );

        let corrupt = ensure_key_with(
            || Ok("deadbeef".into()),
            |_| {
                set_calls += 1;
                Ok(())
            },
            || {},
        );
        assert!(corrupt.is_err());
        assert_eq!(
            set_calls, 0,
            "corrupt entry must never be blindly overwritten"
        );

        // Silent drop / read-back mismatch must delete and fail.
        let mut deleted = false;
        let bad_readback = ensure_key_with(
            || Err(KeychainError::Missing),
            |_| Ok(()),
            || deleted = true,
        );
        assert!(bad_readback.is_err());
        assert!(deleted);
    }

    /// Point the address book at a throwaway `nh_test_` root for one test.
    fn with_test_book(f: impl FnOnce()) {
        /// Restore the process wallet root and delete the throwaway directory.
        struct ResetRoot(std::path::PathBuf);
        impl Drop for ResetRoot {
            /// Clear the test wallet-root override and remove the temp directory.
            fn drop(&mut self) {
                crate::paths::set_wallet_data_root(None);
                let _ = fs::remove_dir_all(&self.0);
            }
        }

        let _guard = crate::paths::test_wallet_root_guard();
        let tmp_dir = std::env::temp_dir().join(format!("nh_test_{}", rand::random::<u64>()));
        let _ = fs::create_dir_all(&tmp_dir);
        crate::paths::set_wallet_data_root(Some(tmp_dir.clone()));
        let _reset = ResetRoot(tmp_dir);
        f();
    }

    /// Upsert must refuse oversized labels, addresses, notes, and ids.
    #[test]
    fn upsert_rejects_oversized_fields() {
        with_test_book(|| {
            let mut too_long_label = entry(&"a".repeat(MAX_LABEL_CHARS + 1), "drk1ok");
            too_long_label.id = "id-label".into();
            assert!(upsert_entry(too_long_label).is_err());

            let mut too_long_address = entry("Ada", &"d".repeat(MAX_ADDRESS_CHARS + 1));
            too_long_address.id = "id-addr".into();
            assert!(upsert_entry(too_long_address).is_err());

            let mut too_long_notes = entry("Ada", "drk1ok");
            too_long_notes.notes = "n".repeat(MAX_NOTES_CHARS + 1);
            assert!(upsert_entry(too_long_notes).is_err());

            let mut too_long_id = entry("Ada", "drk1ok");
            too_long_id.id = "i".repeat(MAX_ID_CHARS + 1);
            assert!(upsert_entry(too_long_id).is_err());

            assert!(list_entries().unwrap().is_empty());
        });
    }

    /// A decrypted book with more than [`MAX_ENTRIES`] rows, or an oversized
    /// field, must fail closed instead of being listed or replaced.
    #[test]
    fn load_rejects_oversized_store_and_corrupt_bytes_are_not_overwritten() {
        with_test_book(|| {
            let oversized = AddressBookFile {
                entries: (0..=MAX_ENTRIES)
                    .map(|i| entry(&format!("n{i}"), &format!("addr{i}")))
                    .collect(),
            };
            save(&oversized).unwrap();
            assert!(list_entries().is_err());
            assert!(upsert_entry(entry("Ada", "drk1ok")).is_err());

            let mut fat = entry("Ada", "drk1ok");
            fat.notes = "n".repeat(MAX_NOTES_CHARS + 1);
            save(&AddressBookFile { entries: vec![fat] }).unwrap();
            assert!(list_entries().is_err());

            let path = address_book_path();
            fs::write(&path, b"not-a-valid-address-book").unwrap();
            let before = fs::read(&path).unwrap();
            assert!(list_entries().is_err());
            assert!(upsert_entry(entry("Ada", "drk1ok")).is_err());
            assert_eq!(fs::read(&path).unwrap(), before);
        });
    }

    /// An oversized `address_book.db` must be refused from its length before
    /// the process allocates the whole file.
    #[test]
    fn load_rejects_oversized_db_from_metadata_before_full_read() {
        with_test_book(|| {
            let path = address_book_path();
            let file = fs::File::create(&path).unwrap();
            file.set_len(512 * 1024 * 1024).unwrap();
            drop(file);
            let err = list_entries().unwrap_err();
            assert!(err.to_string().contains("too large"), "{err}");
            assert!(upsert_entry(entry("Ada", "drk1ok")).is_err());
            assert_eq!(fs::metadata(&path).unwrap().len(), 512 * 1024 * 1024);
        });
    }

    /// Control characters pretty-print as `\u00XX`. A max-sized book of those
    /// characters must still save, list, and delete instead of becoming unloadable.
    #[test]
    fn max_escaped_book_stays_loadable_after_write() {
        with_test_book(|| {
            let ctrl = "\u{0001}";
            let worst = AddressBookFile {
                entries: (0..MAX_ENTRIES)
                    .map(|i| AddressBookEntry {
                        id: ctrl.repeat(MAX_ID_CHARS),
                        label: ctrl.repeat(MAX_LABEL_CHARS),
                        address: format!("{}{i:02}", ctrl.repeat(MAX_ADDRESS_CHARS - 2)),
                        notes: ctrl.repeat(MAX_NOTES_CHARS),
                    })
                    .collect(),
            };
            let plaintext = serde_json::to_vec_pretty(&worst).unwrap();
            assert!(
                encoded_address_book_len(plaintext.len()) <= MAX_DB_BYTES,
                "worst-case book is {} bytes encoded",
                encoded_address_book_len(plaintext.len())
            );

            for i in 0..MAX_ENTRIES {
                let entry = AddressBookEntry {
                    id: format!("{}{i:02}", ctrl.repeat(MAX_ID_CHARS - 2)),
                    label: ctrl.repeat(MAX_LABEL_CHARS),
                    address: format!("{}{i:02}", ctrl.repeat(MAX_ADDRESS_CHARS - 2)),
                    notes: ctrl.repeat(MAX_NOTES_CHARS),
                };
                upsert_entry(entry).unwrap_or_else(|e| panic!("upsert {i} failed: {e}"));
            }

            let listed = list_entries().expect("escaped max book must remain loadable");
            assert_eq!(listed.len(), MAX_ENTRIES);
            let db_len = fs::metadata(address_book_path()).unwrap().len();
            assert!(
                db_len <= MAX_DB_BYTES as u64,
                "address_book.db is {db_len} bytes"
            );

            let removed = remove_entry(&listed[0].id).expect("remove must load the saved book");
            assert_eq!(removed.len(), MAX_ENTRIES - 1);
            assert_eq!(list_entries().unwrap().len(), MAX_ENTRIES - 1);
        });
    }
}
