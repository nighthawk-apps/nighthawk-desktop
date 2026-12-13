//! ChaChaBox DM keypair sealed at rest (not webview localStorage).
//!
//! Ciphertext is AES-256-GCM under a key derived from the unlocked SQLCipher
//! `wallet_pass`. File lives under the active wallet profile root.

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit},
};
use anyhow::{Context, Result, anyhow};
use parking_lot::Mutex;
use rand::RngCore;
use rand::rngs::OsRng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
use zeroize::{Zeroize, Zeroizing};

/// Persona index shared with Android and iOS contact cards.
pub const DM_PERSONA_INDEX: u32 = 0;

/// ML-KEM-768 encapsulation key size (`blackhawk_pq::dm::PUBLIC_KEY_LEN`).
pub const ML_KEM_768_PUBLIC_KEY_LEN: usize = blackhawk_pq::dm::PUBLIC_KEY_LEN;

pub const MAX_DM_CONTACTS: usize = 200;

static DM_STORE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DmKeypairStored {
    pub secret_b58: String,
    pub public_b58: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DmContactStored {
    pub id: String,
    pub label: String,
    pub public_b58: String,
    #[serde(default)]
    pub last_seen_at: u64,
    #[serde(default)]
    pub unread: u32,
    /// ML-KEM-768 key (base64url) from the contact's signed card: post-quantum Double
    /// Ratchet DMs. None for a stock DarkIRC contact (plain saltbox DMs).
    #[serde(default)]
    pub pq_public_b64: Option<String>,
}

impl DmContactStored {
    /// The ML-KEM key as the bytes `register_dm_contact` expects.
    /// `Err` when a key is present but not a valid ML-KEM-768 encapsulation key.
    pub fn pq_public_key(&self) -> std::result::Result<Option<Vec<u8>>, String> {
        let Some(b64) = self.pq_public_b64.as_deref() else {
            return Ok(None);
        };
        decode_pq_public_b64(b64)
            .map(Some)
            .map_err(|e| e.to_string())
    }
}

/// Base64url (no pad) ML-KEM-768 key. Wrong encoding or length is an error.
fn decode_pq_public_b64(b64: &str) -> Result<Vec<u8>> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(b64.trim())
        .map_err(|_| anyhow!("ML-KEM-768 public key is not valid base64url"))?;
    if bytes.len() != ML_KEM_768_PUBLIC_KEY_LEN {
        return Err(anyhow!(
            "ML-KEM-768 public key must be {ML_KEM_768_PUBLIC_KEY_LEN} bytes, got {}",
            bytes.len()
        ));
    }
    if !blackhawk_pq::dm::is_valid_public_key(&bytes) {
        return Err(anyhow!(
            "ML-KEM-768 public key is not a valid encapsulation key"
        ));
    }
    Ok(bytes)
}

fn normalize_pq_public_b64(pq: Option<&str>) -> Result<Option<String>> {
    let Some(raw) = pq.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    decode_pq_public_b64(raw)?;
    Ok(Some(raw.to_string()))
}

fn path() -> PathBuf {
    crate::paths::wallet_data_root().join("dm_keypair.sealed")
}

fn contacts_path() -> PathBuf {
    crate::paths::wallet_data_root().join("dm_contacts.sealed")
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn derive_key(wallet_pass: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"nighthawk-desktop-dm-v1");
    h.update(wallet_pass.as_bytes());
    let dig = h.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&dig);
    out
}

fn derive_contacts_key(wallet_pass: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"nighthawk-desktop-dm-contacts-v1");
    h.update(wallet_pass.as_bytes());
    let dig = h.finalize();
    let mut out = [0u8; 32];
    out.copy_from_slice(&dig);
    out
}

fn seal(key: &[u8; 32], plaintext: &[u8]) -> Result<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| anyhow!("{e}"))?;
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let mut out = nonce_bytes.to_vec();
    out.extend(
        cipher
            .encrypt(nonce, plaintext)
            .map_err(|e| anyhow!("encrypt dm keys: {e}"))?,
    );
    Ok(out)
}

fn open_seal(key: &[u8; 32], blob: &[u8]) -> Result<Vec<u8>> {
    if blob.len() < 13 {
        return Err(anyhow!("corrupt dm keystore"));
    }
    let (nonce_bytes, ct) = blob.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| anyhow!("{e}"))?;
    let nonce = Nonce::from_slice(nonce_bytes);
    cipher
        .decrypt(nonce, ct)
        .map_err(|_| anyhow!("Failed to decrypt DM keys (wrong wallet session?)"))
}

fn save_keypair_unlocked(wallet_pass: &str, keys: &DmKeypairStored) -> Result<()> {
    let plain = serde_json::to_vec(keys)?;
    let key = derive_key(wallet_pass);
    let sealed = seal(&key, &plain)?;
    crate::paths::write_atomic(&path(), &sealed, true).context("write dm_keypair.sealed")?;
    Ok(())
}

fn load_keypair_unlocked(wallet_pass: &str) -> Result<Option<DmKeypairStored>> {
    let p = path();
    if !p.exists() {
        return Ok(None);
    }
    let blob = fs::read(&p).context("read dm_keypair.sealed")?;
    let key = derive_key(wallet_pass);
    let plain = open_seal(&key, &blob)?;
    let keys: DmKeypairStored = serde_json::from_slice(&plain).context("parse dm keys")?;
    Ok(Some(keys))
}

pub fn load(wallet_pass: &str) -> Result<Option<DmKeypairStored>> {
    let _guard = DM_STORE_LOCK.lock();
    load_keypair_unlocked(wallet_pass)
}

fn nhid_path() -> PathBuf {
    crate::paths::wallet_data_root().join("nhid.sealed")
}

fn derive_nhid_key(wallet_pass: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"nighthawk-desktop-nhid-v1");
    h.update(wallet_pass.as_bytes());
    h.finalize().into()
}

#[derive(Serialize, Deserialize)]
struct NhidStored {
    root: Vec<u8>,
    epoch: u64,
    wallet_backed: bool,
}

struct ResolvedNhid {
    root: Zeroizing<[u8; 32]>,
    epoch: u64,
    wallet_backed: bool,
}

/// DM public key plus the nhid root that produced it. The root is zeroized on drop.
pub struct DmIdentity {
    pub public_b58: String,
    pub root: Zeroizing<Vec<u8>>,
    pub epoch: u64,
}

fn load_nhid_unlocked(wallet_pass: &str) -> Result<Option<NhidStored>> {
    let p = nhid_path();
    if !p.exists() {
        return Ok(None);
    }
    let blob = fs::read(&p).context("read nhid.sealed")?;
    let key = derive_nhid_key(wallet_pass);
    let mut plain = open_seal(&key, &blob)?;
    let stored: std::result::Result<NhidStored, _> = serde_json::from_slice(&plain);
    plain.zeroize();
    stored.context("parse nhid").map(Some)
}

fn save_nhid_unlocked(wallet_pass: &str, resolved: &ResolvedNhid) -> Result<()> {
    let mut stored = NhidStored {
        root: resolved.root.to_vec(),
        epoch: resolved.epoch,
        wallet_backed: resolved.wallet_backed,
    };
    let mut plain = serde_json::to_vec(&stored)?;
    stored.root.zeroize();
    let key = derive_nhid_key(wallet_pass);
    let sealed = seal(&key, &plain)?;
    plain.zeroize();
    crate::paths::write_atomic(&nhid_path(), &sealed, true).context("write nhid.sealed")?;
    Ok(())
}

/// Wallet mnemonic wins when it is 22 words. Otherwise keep a sealed root, or mint one.
fn resolve_nhid_root(
    mnemonic: Option<Vec<String>>,
    sealed: Option<&NhidStored>,
) -> Result<ResolvedNhid> {
    if let Some(mut words) = mnemonic {
        if words.len() == 22 {
            let mut derived = blackhawk::nhid_root_from_wallet_mnemonic(words)
                .map_err(|e| anyhow!("nhid root: {e}"))?;
            if derived.len() != 32 {
                derived.zeroize();
                return Err(anyhow!("nhid root must be 32 bytes"));
            }
            let mut root = Zeroizing::new([0u8; 32]);
            root.copy_from_slice(&derived);
            derived.zeroize();
            let epoch = sealed
                .filter(|s| s.wallet_backed && s.root.as_slice() == &root[..])
                .map(|s| s.epoch)
                .unwrap_or(0);
            return Ok(ResolvedNhid {
                root,
                epoch,
                wallet_backed: true,
            });
        }
        for word in &mut words {
            word.zeroize();
        }
    }
    if let Some(s) = sealed
        && s.root.len() == 32
    {
        let mut root = Zeroizing::new([0u8; 32]);
        root.copy_from_slice(&s.root);
        return Ok(ResolvedNhid {
            root,
            epoch: s.epoch,
            wallet_backed: s.wallet_backed,
        });
    }
    let mut root = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(&mut root[..]);
    Ok(ResolvedNhid {
        root,
        epoch: 0,
        wallet_backed: false,
    })
}

fn install_identity_unlocked(wallet_pass: &str, resolved: &ResolvedNhid) -> Result<DmIdentity> {
    let sealed = load_nhid_unlocked(wallet_pass)?;
    let nhid_changed = sealed
        .as_ref()
        .map(|s| {
            s.root.as_slice() != &resolved.root[..]
                || s.epoch != resolved.epoch
                || s.wallet_backed != resolved.wallet_backed
        })
        .unwrap_or(true);
    if nhid_changed {
        save_nhid_unlocked(wallet_pass, resolved)?;
    }
    if let Some(mut sealed) = sealed {
        sealed.root.zeroize();
    }
    let derived =
        blackhawk::derive_nh_identity(resolved.root.to_vec(), DM_PERSONA_INDEX, resolved.epoch)
            .map_err(|e| anyhow!("nhid identity: {e}"))?;
    let keys = DmKeypairStored {
        secret_b58: derived.dm_secret_b58,
        public_b58: derived.dm_public_b58.clone(),
    };
    let existing = load_keypair_unlocked(wallet_pass)?;
    let keys_match = existing
        .as_ref()
        .is_some_and(|k| k.public_b58 == keys.public_b58 && k.secret_b58 == keys.secret_b58);
    if !keys_match {
        save_keypair_unlocked(wallet_pass, &keys)?;
    }
    Ok(DmIdentity {
        public_b58: derived.dm_public_b58,
        root: Zeroizing::new(resolved.root.to_vec()),
        epoch: resolved.epoch,
    })
}

fn ensure_identity_locked(wallet_pass: &str, mnemonic: Option<Vec<String>>) -> Result<DmIdentity> {
    let mut sealed = load_nhid_unlocked(wallet_pass)?;
    let resolved = resolve_nhid_root(mnemonic, sealed.as_ref())?;
    if let Some(stored) = sealed.as_mut() {
        stored.root.zeroize();
    }
    install_identity_unlocked(wallet_pass, &resolved)
}

/// Wallet-derived nhid when the session has a 22-word phrase, otherwise the sealed root.
pub fn ensure_identity(wallet_pass: &str) -> Result<DmIdentity> {
    let mnemonic = crate::secure_store::load_mnemonic().ok();
    let _guard = DM_STORE_LOCK.lock();
    ensure_identity_locked(wallet_pass, mnemonic)
}

/// Same as [`ensure_identity`] with an explicit phrase. Tests use this so they
/// do not touch the process-wide wallet session.
#[cfg(test)]
pub fn ensure_identity_with_mnemonic(
    wallet_pass: &str,
    mnemonic: Option<Vec<String>>,
) -> Result<DmIdentity> {
    let _guard = DM_STORE_LOCK.lock();
    ensure_identity_locked(wallet_pass, mnemonic)
}

/// Advance the DM epoch. The new secret is the PQ seed the ratchet and the contact card share.
pub fn rotate_dm_epoch(wallet_pass: &str) -> Result<DmIdentity> {
    let mnemonic = crate::secure_store::load_mnemonic().ok();
    rotate_dm_epoch_with_mnemonic(wallet_pass, mnemonic)
}

pub fn rotate_dm_epoch_with_mnemonic(
    wallet_pass: &str,
    mnemonic: Option<Vec<String>>,
) -> Result<DmIdentity> {
    let _guard = DM_STORE_LOCK.lock();
    let mut sealed = load_nhid_unlocked(wallet_pass)?;
    let mut resolved = resolve_nhid_root(mnemonic, sealed.as_ref())?;
    if let Some(stored) = sealed.as_mut() {
        stored.root.zeroize();
    }
    resolved.epoch = resolved
        .epoch
        .checked_add(1)
        .ok_or_else(|| anyhow!("DM epoch exhausted"))?;
    install_identity_unlocked(wallet_pass, &resolved)
}

fn save_contacts_unlocked(wallet_pass: &str, contacts: &[DmContactStored]) -> Result<()> {
    let capped: Vec<&DmContactStored> = contacts.iter().take(MAX_DM_CONTACTS).collect();
    let plain = serde_json::to_vec(&capped)?;
    let key = derive_contacts_key(wallet_pass);
    let sealed = seal(&key, &plain)?;
    crate::paths::write_atomic(&contacts_path(), &sealed, true)
        .context("write dm_contacts.sealed")?;
    Ok(())
}

fn load_contacts_unlocked(wallet_pass: &str) -> Result<Vec<DmContactStored>> {
    let p = contacts_path();
    if !p.exists() {
        return Ok(Vec::new());
    }
    let blob = fs::read(&p).context("read dm_contacts.sealed")?;
    let key = derive_contacts_key(wallet_pass);
    let plain = open_seal(&key, &blob)?;
    let contacts: Vec<DmContactStored> =
        serde_json::from_slice(&plain).context("parse dm contacts")?;
    Ok(contacts)
}

pub fn load_contacts(wallet_pass: &str) -> Result<Vec<DmContactStored>> {
    let _guard = DM_STORE_LOCK.lock();
    load_contacts_unlocked(wallet_pass)
}

pub fn upsert_contact(
    wallet_pass: &str,
    label: &str,
    public_b58: &str,
    pq_public_b64: Option<&str>,
) -> Result<Vec<DmContactStored>> {
    let _guard = DM_STORE_LOCK.lock();
    let pk = public_b58.trim();
    if pk.is_empty() {
        return Err(anyhow!("Peer public key cannot be empty"));
    }
    let decoded = bs58::decode(pk)
        .into_vec()
        .map_err(|e| anyhow!("invalid peer public key base58: {e}"))?;
    if decoded.len() != 32 {
        return Err(anyhow!(
            "invalid peer public key length: expected 32 bytes, got {}",
            decoded.len()
        ));
    }
    let clean_label: String = {
        let t = label.trim();
        if t.starts_with('#') {
            return Err(anyhow!("DM contact label cannot start with '#'"));
        }
        if t.is_empty() {
            pk.chars().take(12).collect()
        } else {
            t.chars().take(64).collect()
        }
    };
    let mut contacts = load_contacts_unlocked(wallet_pass)?;
    if contacts
        .iter()
        .any(|c| c.public_b58 != pk && c.label.eq_ignore_ascii_case(&clean_label))
    {
        return Err(anyhow!(
            "A DM contact named '{clean_label}' already exists — choose a unique label"
        ));
    }
    let pq_normalized = normalize_pq_public_b64(pq_public_b64)?;
    let now = now_millis();
    if let Some(existing) = contacts.iter_mut().find(|c| c.public_b58 == pk) {
        existing.label = clean_label;
        existing.last_seen_at = now;
        // A write that is not a verified card drops any previously stored PQ key.
        existing.pq_public_b64 = pq_normalized;
    } else {
        contacts.insert(
            0,
            DmContactStored {
                id: format!("dm-{now}-{:08x}", rand::random::<u32>()),
                label: clean_label,
                public_b58: pk.to_string(),
                last_seen_at: now,
                unread: 0,
                pq_public_b64: pq_normalized,
            },
        );
        contacts.truncate(MAX_DM_CONTACTS);
    }
    save_contacts_unlocked(wallet_pass, &contacts)?;
    Ok(contacts)
}

pub fn remove_contact(
    wallet_pass: &str,
    id: &str,
) -> Result<(Vec<DmContactStored>, Option<DmContactStored>)> {
    let _guard = DM_STORE_LOCK.lock();
    let mut contacts = load_contacts_unlocked(wallet_pass)?;
    let removed = contacts.iter().find(|c| c.id == id).cloned();
    contacts.retain(|c| c.id != id);
    save_contacts_unlocked(wallet_pass, &contacts)?;
    Ok((contacts, removed))
}

pub fn clear_unread(wallet_pass: &str, public_b58: &str) -> Result<Vec<DmContactStored>> {
    let _guard = DM_STORE_LOCK.lock();
    let mut contacts = load_contacts_unlocked(wallet_pass)?;
    let pk = public_b58.trim();
    let mut changed = false;
    for c in &mut contacts {
        if c.public_b58 == pk && c.unread > 0 {
            c.unread = 0;
            changed = true;
        }
    }
    if changed {
        save_contacts_unlocked(wallet_pass, &contacts)?;
    }
    Ok(contacts)
}

pub fn bump_unread(wallet_pass: &str, public_b58: &str) -> Result<Vec<DmContactStored>> {
    let _guard = DM_STORE_LOCK.lock();
    let mut contacts = load_contacts_unlocked(wallet_pass)?;
    let pk = public_b58.trim();
    let mut changed = false;
    let now = now_millis();
    for c in &mut contacts {
        if c.public_b58 == pk {
            c.unread = c.unread.saturating_add(1);
            c.last_seen_at = now;
            changed = true;
        }
    }
    if changed {
        save_contacts_unlocked(wallet_pass, &contacts)?;
    }
    Ok(contacts)
}

pub fn clear() {
    let _guard = DM_STORE_LOCK.lock();
    let _ = fs::remove_file(path());
    let _ = fs::remove_file(contacts_path());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contacts_encryption_roundtrip_and_no_plaintext_leak() {
        let _guard = crate::paths::test_wallet_root_guard();
        let tmp_dir = std::env::temp_dir().join(format!("nh_dm_test_{}", rand::random::<u64>()));
        let _ = fs::create_dir_all(&tmp_dir);
        crate::paths::set_wallet_data_root(Some(tmp_dir.clone()));

        let pk1 = bs58::encode([0x11u8; 32]).into_string();
        let pk2 = bs58::encode([0x22u8; 32]).into_string();
        let pass = "test-wallet-pass";
        let pq = blackhawk::derive_nh_identity(vec![4u8; 32], 0, 0)
            .unwrap()
            .pq_public_b64;
        assert_eq!(
            decode_pq_public_b64(&pq).unwrap().len(),
            ML_KEM_768_PUBLIC_KEY_LEN
        );

        let list = upsert_contact(pass, "AliceSecretLabel", &pk1, None).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].label, "AliceSecretLabel");
        assert_eq!(list[0].public_b58, pk1);

        let list = upsert_contact(pass, "Bob", &pk2, Some(&pq)).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].pq_public_b64.as_deref(), Some(pq.as_str()));
        let stored = list[0].pq_public_key().unwrap().unwrap();
        assert_eq!(stored.len(), ML_KEM_768_PUBLIC_KEY_LEN);

        assert!(upsert_contact(pass, "Bob", &pk2, Some("pq-key")).is_err());
        let cleared = upsert_contact(pass, "Bob", &pk2, None).unwrap();
        assert_eq!(
            cleared
                .iter()
                .find(|c| c.public_b58 == pk2)
                .unwrap()
                .pq_public_b64,
            None
        );

        let loaded = load_contacts(pass).unwrap();
        assert_eq!(loaded, cleared);

        let bumped = bump_unread(pass, &pk1).unwrap();
        assert_eq!(
            bumped.iter().find(|c| c.public_b58 == pk1).unwrap().unread,
            1
        );
        let cleared = clear_unread(pass, &pk1).unwrap();
        assert_eq!(
            cleared.iter().find(|c| c.public_b58 == pk1).unwrap().unread,
            0
        );

        let raw = fs::read(contacts_path()).unwrap();
        let raw_lossy = String::from_utf8_lossy(&raw);
        assert!(!raw_lossy.contains("AliceSecretLabel"));
        assert!(!raw_lossy.contains(&pk1));

        let (after_rm, removed) = remove_contact(pass, &loaded[0].id).unwrap();
        assert_eq!(after_rm.len(), 1);
        assert!(removed.is_some());

        clear();
        assert!(!contacts_path().exists());
        crate::paths::set_wallet_data_root(None);
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn wallet_nhid_signs_the_dm_key_the_ratchet_uses() {
        let _guard = crate::paths::test_wallet_root_guard();
        let tmp_dir = std::env::temp_dir().join(format!("nh_id_test_{}", rand::random::<u64>()));
        let _ = fs::create_dir_all(&tmp_dir);
        crate::paths::set_wallet_data_root(Some(tmp_dir.clone()));
        let pass = "identity-pass";
        let words: Vec<String> = (0..22).map(|i| format!("word{i:02}")).collect();

        let id = ensure_identity_with_mnemonic(pass, Some(words.clone())).unwrap();
        let card = blackhawk::format_contact_card(
            id.root.to_vec(),
            DM_PERSONA_INDEX,
            id.epoch,
            Some("Ada".into()),
            Vec::new(),
            1_700_000_000,
        )
        .unwrap();
        assert!(card.uri.starts_with("nighthawk://card?"));
        assert!(!card.uri.contains("nighthawk://contact?"));
        assert_eq!(card.dm_public_b58, id.public_b58);
        let parsed = blackhawk::parse_contact_card(card.uri).unwrap();
        assert!(parsed.signature_verified);
        assert_eq!(
            parsed.pq_public_b64.as_deref(),
            Some(card.pq_public_b64.as_str())
        );
        let derived =
            blackhawk::derive_nh_identity(id.root.to_vec(), DM_PERSONA_INDEX, id.epoch).unwrap();
        assert_eq!(derived.dm_public_b58, id.public_b58);
        assert_eq!(derived.pq_public_b64, card.pq_public_b64);
        // The sealed DM secret is that derived secret, which blackhawk turns into the PQ key.
        let stored = load(pass).unwrap().unwrap();
        assert_eq!(stored.secret_b58, derived.dm_secret_b58);
        assert_eq!(stored.public_b58, derived.dm_public_b58);

        let again = ensure_identity_with_mnemonic(pass, Some(words.clone())).unwrap();
        assert_eq!(again.public_b58, id.public_b58);
        assert_eq!(again.epoch, id.epoch);

        let rotated = rotate_dm_epoch_with_mnemonic(pass, Some(words)).unwrap();
        assert_eq!(rotated.epoch, id.epoch + 1);
        assert_ne!(rotated.public_b58, id.public_b58);
        let rotated_card = blackhawk::format_contact_card(
            rotated.root.to_vec(),
            DM_PERSONA_INDEX,
            rotated.epoch,
            None,
            Vec::new(),
            1_700_000_001,
        )
        .unwrap();
        assert_eq!(rotated_card.dm_public_b58, rotated.public_b58);

        clear();
        let _ = fs::remove_file(nhid_path());
        crate::paths::set_wallet_data_root(None);
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn different_mnemonic_resets_epoch_and_unbacked_root_is_kept() {
        let words_a: Vec<String> = (0..22).map(|i| format!("alpha{i:02}")).collect();
        let words_b: Vec<String> = (0..22).map(|i| format!("bravo{i:02}")).collect();
        let first = resolve_nhid_root(Some(words_a.clone()), None).unwrap();
        assert!(first.wallet_backed);
        assert_eq!(first.epoch, 0);
        let sealed = NhidStored {
            root: first.root.to_vec(),
            epoch: 4,
            wallet_backed: true,
        };
        let kept = resolve_nhid_root(Some(words_a), Some(&sealed)).unwrap();
        assert_eq!(kept.epoch, 4);
        assert_eq!(kept.root.as_slice(), first.root.as_slice());
        let reset = resolve_nhid_root(Some(words_b), Some(&sealed)).unwrap();
        assert_eq!(reset.epoch, 0);
        assert_ne!(reset.root.as_slice(), first.root.as_slice());

        let unbacked = NhidStored {
            root: vec![9u8; 32],
            epoch: 2,
            wallet_backed: false,
        };
        let reused = resolve_nhid_root(None, Some(&unbacked)).unwrap();
        assert_eq!(reused.root.as_slice(), &[9u8; 32]);
        assert_eq!(reused.epoch, 2);
        assert!(!reused.wallet_backed);
    }
}
