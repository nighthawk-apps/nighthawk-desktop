//! ChaChaBox DM keypair sealed at rest (not webview localStorage).
//!
//! Ciphertext is AES-256-GCM under a key derived from the password of the unlocked wallet
//! database. File lives under the active wallet profile root.

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit},
};
use anyhow::{Context, Result, anyhow};
use parking_lot::Mutex;
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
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
    /// Who the signed card was from, and which of their DM keys it carried. A later card of
    /// the same NHID moves this contact to its new key. None for a raw key.
    #[serde(default)]
    pub nhid: Option<String>,
    #[serde(default)]
    pub dm_epoch: u64,
    /// True only when this contact came from an Ed25519-verified signed contact card.
    #[serde(default)]
    pub signature_verified: bool,
    /// Capabilities advertised on the verified signed contact card (e.g. `"omr4"`).
    #[serde(default)]
    pub capabilities: Vec<String>,
}

/// A contact to save: from a verified signed card, or a raw key with only [`Self::public_b58`].
#[derive(Default)]
pub struct NewContact<'a> {
    /// What the user typed. Empty keeps the name of a known contact.
    pub label: &'a str,
    /// The name on the card, for a new contact without a typed label.
    pub nick: Option<&'a str>,
    pub public_b58: &'a str,
    pub pq_public_b64: Option<&'a str>,
    pub nhid: Option<&'a str>,
    pub dm_epoch: u64,
    pub signature_verified: bool,
    pub capabilities: &'a [String],
}

impl DmContactStored {
    /// True strictly when the contact came from a verified signed card advertising
    /// `"omr4"` and holds a valid ML-KEM-768 Double Ratchet key.
    pub fn supports_wallet_frames(&self) -> bool {
        self.signature_verified
            && self.pq_public_b64.is_some()
            && self.capabilities.iter().any(|c| c == "omr4")
    }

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
    rand::rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from(nonce_bytes);
    let mut out = nonce_bytes.to_vec();
    out.extend(
        cipher
            .encrypt(&nonce, plaintext)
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
    let nonce = Nonce::try_from(nonce_bytes).map_err(|e| anyhow!("{e}"))?;
    cipher
        .decrypt(&nonce, ct)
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

/// The random DM secret of releases before 3.3.1, and the contacts added while
/// it was in use. They know only its public key, so they stay on it until they
/// are added again or the DM key is rotated.
#[derive(Serialize, Deserialize, Zeroize, zeroize::ZeroizeOnDrop)]
struct LegacyDm {
    secret_b58: String,
    contacts: Vec<String>,
}

fn legacy_path() -> PathBuf {
    crate::paths::wallet_data_root().join("dm_legacy.sealed")
}

fn derive_legacy_key(wallet_pass: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"nighthawk-desktop-dm-legacy-v1");
    h.update(wallet_pass.as_bytes());
    h.finalize().into()
}

fn load_legacy_unlocked(wallet_pass: &str) -> Result<Option<LegacyDm>> {
    let p = legacy_path();
    if !p.exists() {
        return Ok(None);
    }
    let blob = fs::read(&p).context("read dm_legacy.sealed")?;
    let plain = Zeroizing::new(open_seal(&derive_legacy_key(wallet_pass), &blob)?);
    serde_json::from_slice(&plain)
        .context("parse dm legacy key")
        .map(Some)
}

fn save_legacy_unlocked(wallet_pass: &str, legacy: &LegacyDm) -> Result<()> {
    let plain = Zeroizing::new(serde_json::to_vec(legacy)?);
    let sealed = seal(&derive_legacy_key(wallet_pass), &plain)?;
    crate::paths::write_atomic(&legacy_path(), &sealed, true).context("write dm_legacy.sealed")
}

/// Take `public_b58` off the legacy secret: it uses the current one from now on.
fn forget_legacy_contact_unlocked(wallet_pass: &str, public_b58: &str) -> Result<()> {
    let Some(mut legacy) = load_legacy_unlocked(wallet_pass)? else {
        return Ok(());
    };
    if !legacy.contacts.iter().any(|c| c == public_b58) {
        return Ok(());
    }
    legacy.contacts.retain(|c| c != public_b58);
    if legacy.contacts.is_empty() {
        return fs::remove_file(legacy_path()).context("remove dm_legacy.sealed");
    }
    save_legacy_unlocked(wallet_pass, &legacy)
}

/// Our DM secret for each contact that must not use the current one, by the
/// contact's public key.
pub fn legacy_contact_secrets(wallet_pass: &str) -> Result<HashMap<String, Zeroizing<String>>> {
    let _guard = DM_STORE_LOCK.lock();
    Ok(load_legacy_unlocked(wallet_pass)?
        .map(|legacy| {
            legacy
                .contacts
                .iter()
                .map(|c| (c.clone(), Zeroizing::new(legacy.secret_b58.clone())))
                .collect()
        })
        .unwrap_or_default())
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
    rand::rng().fill_bytes(&mut root[..]);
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
    let existing = load_keypair_unlocked(wallet_pass)?;
    // First start after 3.3.0 or older: the keypair on disk was made at random,
    // not from the nhid. Save it for its contacts before anything replaces it.
    if sealed.is_none()
        && let Some(old) = existing.as_ref()
    {
        let contacts = load_contacts_unlocked(wallet_pass)?;
        if !contacts.is_empty() {
            let legacy = LegacyDm {
                secret_b58: old.secret_b58.clone(),
                contacts: contacts.into_iter().map(|c| c.public_b58).collect(),
            };
            save_legacy_unlocked(wallet_pass, &legacy)?;
        }
    }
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
    let identity = install_identity_unlocked(wallet_pass, &resolved)?;
    // A rotation replaces our key for every contact.
    if legacy_path().exists() {
        fs::remove_file(legacy_path()).context("remove dm_legacy.sealed")?;
    }
    Ok(identity)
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

#[cfg(test)]
pub fn upsert_contact(
    wallet_pass: &str,
    label: &str,
    public_b58: &str,
    pq_public_b64: Option<&str>,
) -> Result<Vec<DmContactStored>> {
    let new = NewContact {
        label,
        public_b58,
        pq_public_b64,
        ..NewContact::default()
    };
    save_contact(wallet_pass, new).map(|(contacts, _)| contacts)
}

/// Returns the contacts, and what was saved for this contact before if it was known.
pub fn save_contact(
    wallet_pass: &str,
    new: NewContact<'_>,
) -> Result<(Vec<DmContactStored>, Option<DmContactStored>)> {
    let _guard = DM_STORE_LOCK.lock();
    let pk = new.public_b58.trim();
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
    let mut contacts = load_contacts_unlocked(wallet_pass)?;
    // A card of a known NHID with another key: the contact changed their DM keys.
    let known = contacts
        .iter()
        .position(|c| c.public_b58 == pk)
        .or_else(|| {
            contacts
                .iter()
                .position(|c| c.nhid.is_some() && c.nhid.as_deref() == new.nhid)
        });
    if let Some(nhid) = new.nhid
        && contacts
            .iter()
            .enumerate()
            .any(|(i, c)| Some(i) != known && c.nhid.as_deref() == Some(nhid))
    {
        return Err(anyhow!(
            "Another saved contact already belongs to this Nighthawk ID."
        ));
    }
    let previous = known.map(|i| contacts[i].clone());
    if previous.as_ref().is_some_and(|c| {
        (c.public_b58 != pk && new.dm_epoch <= c.dm_epoch)
            || (c.nhid.is_some() && new.nhid.is_some() && new.dm_epoch < c.dm_epoch)
    }) {
        return Err(anyhow!(
            "This contact card is older than the saved one. Ask your contact for the current card."
        ));
    }
    if previous.as_ref().is_some_and(|c| {
        c.public_b58 == pk
            && c.nhid.is_some()
            && new.nhid.is_some()
            && c.nhid.as_deref() != new.nhid
    }) {
        return Err(anyhow!(
            "This key is already saved for another Nighthawk ID."
        ));
    }
    let clean_label: String = {
        let typed = new.label.trim();
        let t = match (&previous, new.nick) {
            (Some(known), _) if typed.is_empty() => known.label.as_str(),
            (None, Some(nick)) if typed.is_empty() => nick.trim(),
            _ => typed,
        };
        if t.starts_with('#') {
            return Err(anyhow!("DM contact label cannot start with '#'"));
        }
        if t.is_empty() {
            pk.chars().take(12).collect()
        } else {
            t.chars().take(64).collect()
        }
    };
    if contacts
        .iter()
        .enumerate()
        .any(|(i, c)| Some(i) != known && c.label.eq_ignore_ascii_case(&clean_label))
    {
        return Err(anyhow!(
            "'{clean_label}' is already a contact with another key. Choose another name, or remove that contact first if they changed their keys."
        ));
    }
    let pq_normalized = normalize_pq_public_b64(new.pq_public_b64)?;
    let verified_caps: Vec<String> = if new.signature_verified {
        let mut out = Vec::new();
        for cap in new.capabilities {
            let token = cap.trim().to_ascii_lowercase();
            if !token.is_empty() && !out.contains(&token) {
                out.push(token);
            }
        }
        out
    } else {
        Vec::new()
    };
    let now = now_millis();
    // Saving a known contact again says nothing about which of our keys it
    // encrypts to, so it stays on the one it has until it is removed.
    // A changed key counts as a new contact.
    let is_new = previous.as_ref().is_none_or(|c| c.public_b58 != pk);
    if let Some(i) = known {
        let existing = &mut contacts[i];
        existing.public_b58 = pk.to_string();
        if let Some(nhid) = new.nhid {
            existing.nhid = Some(nhid.to_string());
            existing.dm_epoch = new.dm_epoch;
        }
        existing.label = clean_label;
        existing.last_seen_at = now;
        // H8/M5: preserve an existing verified ML-KEM key, verification flag, and
        // capabilities on same-key rename or raw/unsigned re-save. Only overwrite
        // when a verified card is supplied; remove_contact + re-add clears them.
        // When rotating to a different DM key (`is_new`), replace them outright so
        // the old epoch's key, verification, and capabilities never carry over.
        if is_new {
            existing.pq_public_b64 = pq_normalized;
            existing.signature_verified = new.signature_verified;
            existing.capabilities = verified_caps;
        } else {
            if let Some(pq) = pq_normalized {
                existing.pq_public_b64 = Some(pq);
            }
            if new.signature_verified {
                existing.signature_verified = true;
                existing.capabilities = verified_caps;
            }
        }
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
                nhid: new.nhid.map(str::to_string),
                dm_epoch: new.dm_epoch,
                signature_verified: new.signature_verified,
                capabilities: verified_caps,
            },
        );
        contacts.truncate(MAX_DM_CONTACTS);
    }
    save_contacts_unlocked(wallet_pass, &contacts)?;
    if is_new {
        forget_legacy_contact_unlocked(wallet_pass, pk)?;
        if let Some(old) = &previous {
            forget_legacy_contact_unlocked(wallet_pass, &old.public_b58)?;
        }
    }
    Ok((contacts, previous))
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
    if let Some(contact) = &removed {
        forget_legacy_contact_unlocked(wallet_pass, &contact.public_b58)?;
    }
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
    let _ = fs::remove_file(legacy_path());
    // Sealed with the old wallet's password: left behind, it stops the next
    // wallet from setting up DMs.
    let _ = fs::remove_file(nhid_path());
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Files written by earlier releases must still open. The sealed bytes come
    /// from Node's crypto module, so they do not depend on the aes-gcm crate.
    #[test]
    fn opens_a_blob_sealed_by_another_implementation() {
        let key: [u8; 32] = std::array::from_fn(|i| i as u8);
        let blob = hex::decode(concat!(
            "000102030405060708090a0b",
            "296bb173b18da36ce6b542a5be47453a53901e5be7442e2b78"
        ))
        .unwrap();
        assert_eq!(open_seal(&key, &blob).unwrap(), b"nighthawk");
    }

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
        let preserved = upsert_contact(pass, "Bob", &pk2, None).unwrap();
        assert_eq!(
            preserved
                .iter()
                .find(|c| c.public_b58 == pk2)
                .unwrap()
                .pq_public_b64
                .as_deref(),
            Some(pq.as_str())
        );

        let loaded = load_contacts(pass).unwrap();
        assert_eq!(loaded, preserved);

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

    /// 3.3.0 and older made the DM keypair at random. Its contacts cannot reach
    /// the nhid-derived key, so the upgrade must keep the old one for them.
    #[test]
    fn contacts_from_before_the_nhid_keep_the_old_dm_key() {
        let _guard = crate::paths::test_wallet_root_guard();
        let tmp_dir = std::env::temp_dir().join(format!("nh_dm_legacy_{}", rand::random::<u64>()));
        fs::create_dir_all(&tmp_dir).unwrap();
        crate::paths::set_wallet_data_root(Some(tmp_dir.clone()));
        let pass = "legacy-pass";
        let words: Vec<String> = (0..22).map(|i| format!("word{i:02}")).collect();
        let old = DmKeypairStored {
            secret_b58: bs58::encode([7u8; 32]).into_string(),
            public_b58: bs58::encode([8u8; 32]).into_string(),
        };
        save_keypair_unlocked(pass, &old).unwrap();
        let [alice, bob, carol] = [0x11u8, 0x22, 0x33].map(|b| bs58::encode([b; 32]).into_string());
        upsert_contact(pass, "Alice", &alice, None).unwrap();
        upsert_contact(pass, "Bob", &bob, None).unwrap();

        // Twice: a second start must not replace the kept key with the new one.
        for _ in 0..2 {
            let id = ensure_identity_with_mnemonic(pass, Some(words.clone())).unwrap();
            assert_ne!(id.public_b58, old.public_b58);
            let kept = legacy_contact_secrets(pass).unwrap();
            assert_eq!(kept.len(), 2);
            assert_eq!(*kept[&alice], old.secret_b58);
            assert_eq!(*kept[&bob], old.secret_b58);
        }
        let raw = fs::read(legacy_path()).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains(&old.secret_b58));

        // Saving a contact again keeps its key; a new contact uses the current one.
        let pq = blackhawk::derive_nh_identity(vec![4u8; 32], 0, 0)
            .unwrap()
            .pq_public_b64;
        upsert_contact(pass, "Carol", &carol, None).unwrap();
        upsert_contact(pass, "Bob", &bob, Some(&pq)).unwrap();
        let contacts = upsert_contact(pass, "Alice 2", &alice, None).unwrap();
        let kept = legacy_contact_secrets(pass).unwrap();
        assert_eq!(kept.len(), 2);
        assert_eq!(*kept[&alice], old.secret_b58);

        // Removing a contact and adding it again moves it to the current key.
        let alice_id = &contacts.iter().find(|c| c.public_b58 == alice).unwrap().id;
        remove_contact(pass, alice_id).unwrap();
        upsert_contact(pass, "Alice", &alice, None).unwrap();
        let kept = legacy_contact_secrets(pass).unwrap();
        assert_eq!(kept.keys().collect::<Vec<_>>(), [&bob]);

        // Rotation retires every older key.
        rotate_dm_epoch_with_mnemonic(pass, Some(words)).unwrap();
        assert!(legacy_contact_secrets(pass).unwrap().is_empty());

        clear();
        crate::paths::set_wallet_data_root(None);
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    /// After a wipe, a new wallet has another password and cannot open the old
    /// wallet's sealed files.
    #[test]
    fn a_wiped_wallet_can_set_up_dms_under_a_new_password() {
        let _guard = crate::paths::test_wallet_root_guard();
        let tmp_dir = std::env::temp_dir().join(format!("nh_dm_wipe_{}", rand::random::<u64>()));
        fs::create_dir_all(&tmp_dir).unwrap();
        crate::paths::set_wallet_data_root(Some(tmp_dir.clone()));
        let words: Vec<String> = (0..22).map(|i| format!("word{i:02}")).collect();
        let first = ensure_identity_with_mnemonic("old-pass", Some(words)).unwrap();

        clear();
        let left: Vec<_> = fs::read_dir(&tmp_dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert!(left.is_empty(), "left after the wipe: {left:?}");
        let new_words: Vec<String> = (0..22).map(|i| format!("other{i:02}")).collect();
        let second = ensure_identity_with_mnemonic("new-pass", Some(new_words)).unwrap();
        assert_ne!(first.public_b58, second.public_b58);

        clear();
        crate::paths::set_wallet_data_root(None);
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    /// H8/M5: renaming or re-saving a PQ contact with the same DM key and no PQ
    /// key must preserve `pq_public_b64`; an invalid PQ key errors without
    /// mutating it; removing and re-adding fresh clears it.
    #[test]
    fn renaming_or_resaving_pq_contact_preserves_pq_key() {
        use base64::Engine as _;
        let _guard = crate::paths::test_wallet_root_guard();
        let tmp_dir = std::env::temp_dir().join(format!("nh_dm_pq_{}", rand::random::<u64>()));
        fs::create_dir_all(&tmp_dir).unwrap();
        crate::paths::set_wallet_data_root(Some(tmp_dir.clone()));
        let pass = "pw-pq-preserve";
        let pk = bs58::encode([7u8; 32]).into_string();
        let pq1 = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode([0x11u8; ML_KEM_768_PUBLIC_KEY_LEN]);
        let pq2 = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode([0x22u8; ML_KEM_768_PUBLIC_KEY_LEN]);

        let list = upsert_contact(pass, "Bob", &pk, Some(&pq1)).unwrap();
        assert_eq!(list[0].pq_public_b64.as_deref(), Some(pq1.as_str()));

        // Rename via raw key (pq_public_b64 = None) preserves pq1.
        let renamed = upsert_contact(pass, "Bobby", &pk, None).unwrap();
        assert_eq!(renamed[0].label, "Bobby");
        assert_eq!(renamed[0].pq_public_b64.as_deref(), Some(pq1.as_str()));

        // Invalid PQ key fails closed and preserves pq1.
        assert!(upsert_contact(pass, "Bobby", &pk, Some("not-a-pq-key")).is_err());
        let after_err = load_contacts(pass).unwrap();
        assert_eq!(after_err[0].pq_public_b64.as_deref(), Some(pq1.as_str()));

        // New valid PQ key updates.
        let updated = upsert_contact(pass, "Bobby", &pk, Some(&pq2)).unwrap();
        assert_eq!(updated[0].pq_public_b64.as_deref(), Some(pq2.as_str()));

        // Explicit remove + fresh add with None clears PQ key.
        let id = updated[0].id.clone();
        remove_contact(pass, &id).unwrap();
        let fresh = upsert_contact(pass, "Bobby", &pk, None).unwrap();
        assert_eq!(fresh[0].pq_public_b64, None);

        clear();
        crate::paths::set_wallet_data_root(None);
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn a_newer_card_of_a_contact_moves_it_to_the_new_key() {
        let _guard = crate::paths::test_wallet_root_guard();
        let dir = std::env::temp_dir().join(format!("nh_dm_move_{}", rand::random::<u64>()));
        fs::create_dir_all(&dir).unwrap();
        crate::paths::set_wallet_data_root(Some(dir.clone()));
        let pass = "move-pass";
        let key = |n: u8| bs58::encode([n; 32]).into_string();
        let save = |label: &str, k: u8, nhid: Option<&str>, dm_epoch: u64| {
            let new = NewContact {
                label,
                nick: Some("bob"),
                public_b58: &key(k),
                nhid,
                dm_epoch,
                ..NewContact::default()
            };
            save_contact(pass, new)
        };
        save("", 1, Some("nhid1bob"), 3).unwrap();
        let (list, before) = save("Bob from work", 1, Some("nhid1bob"), 3).unwrap();
        assert_eq!(
            before.map(|c| c.label).as_deref(),
            Some("bob"),
            "named by the card first"
        );
        let id = list[0].id.clone();

        let (list, _) = save("", 2, Some("nhid1bob"), 4).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!((&list[0].id, &list[0].public_b58), (&id, &key(2)));
        assert_eq!(list[0].label, "Bob from work", "the name stays");

        assert!(save("", 1, Some("nhid1bob"), 3).is_err(), "an old card");
        // Someone else, or a key without a card, cannot take over the name.
        assert!(save("Bob from work", 5, Some("nhid1eve"), 9).is_err());
        assert!(save("Bob from work", 5, None, 0).is_err());
        assert_eq!(load_contacts(pass).unwrap()[0].public_b58, key(2));

        clear();
        crate::paths::set_wallet_data_root(None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn key_rotation_enforces_epoch_nhid_and_clears_stale_pq_key() {
        use base64::Engine as _;
        let _guard = crate::paths::test_wallet_root_guard();
        let dir = std::env::temp_dir().join(format!("nh_dm_rotate_{}", rand::random::<u64>()));
        fs::create_dir_all(&dir).unwrap();
        crate::paths::set_wallet_data_root(Some(dir.clone()));
        let pass = "rotate-pass";
        let key = |n: u8| bs58::encode([n; 32]).into_string();
        let pq1 = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode([0x33u8; ML_KEM_768_PUBLIC_KEY_LEN]);
        let pq2 = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode([0x44u8; ML_KEM_768_PUBLIC_KEY_LEN]);

        let save = |label: &str, k: u8, nhid: Option<&str>, dm_epoch: u64, pq: Option<&str>| {
            let new = NewContact {
                label,
                public_b58: &key(k),
                pq_public_b64: pq,
                nhid,
                dm_epoch,
                ..NewContact::default()
            };
            save_contact(pass, new)
        };

        // Initial card with PQ key at epoch 3.
        save("Bob", 1, Some("nhid1bob"), 3, Some(&pq1)).unwrap();

        // Same epoch with a different public key must be rejected.
        assert!(
            save("Bob", 2, Some("nhid1bob"), 3, None).is_err(),
            "different key at same epoch must be rejected"
        );
        assert_eq!(load_contacts(pass).unwrap()[0].public_b58, key(1));

        // Same public key with a different NHID must be rejected, not reassigned.
        assert!(
            save("Bob", 1, Some("nhid1eve"), 9, None).is_err(),
            "matching public key with different NHID must be rejected"
        );
        assert_eq!(
            load_contacts(pass).unwrap()[0].nhid.as_deref(),
            Some("nhid1bob")
        );

        // Rotating to a new key at a strictly greater epoch with no PQ key clears old PQ key.
        let (list, _) = save("Bob", 2, Some("nhid1bob"), 4, None).unwrap();
        assert_eq!(list[0].public_b58, key(2));
        assert_eq!(list[0].pq_public_b64, None);

        // Rotating again with a new PQ key installs the new PQ key.
        let (list, _) = save("Bob", 3, Some("nhid1bob"), 5, Some(&pq2)).unwrap();
        assert_eq!(list[0].public_b58, key(3));
        assert_eq!(list[0].pq_public_b64.as_deref(), Some(pq2.as_str()));

        // Same key with a lower epoch must be rejected so retired keys cannot be replayed.
        assert!(
            save("Bob", 3, Some("nhid1bob"), 1, Some(&pq2)).is_err(),
            "same-key epoch rollback must be rejected"
        );
        assert_eq!(load_contacts(pass).unwrap()[0].dm_epoch, 5);

        // Duplicate NHID binding via a separate raw-key entry must be rejected.
        save("BobOld", 9, None, 0, None).unwrap();
        assert!(
            save("BobOld", 9, Some("nhid1bob"), 0, None).is_err(),
            "raw-key entry must not steal an existing contact's NHID"
        );
        let after = load_contacts(pass).unwrap();
        let bob_old = after.iter().find(|c| c.public_b58 == key(9)).unwrap();
        assert_eq!(bob_old.nhid, None);
        let (rotated, _) = save("", 10, Some("nhid1bob"), 6, None).unwrap();
        assert_eq!(
            rotated
                .iter()
                .find(|c| c.nhid.as_deref() == Some("nhid1bob"))
                .unwrap()
                .public_b58,
            key(10)
        );

        clear();
        crate::paths::set_wallet_data_root(None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn verified_card_persists_omr4_capability_and_unsigned_imports_do_not() {
        use base64::Engine as _;
        let _guard = crate::paths::test_wallet_root_guard();
        let dir = std::env::temp_dir().join(format!("nh_dm_omr4_{}", rand::random::<u64>()));
        fs::create_dir_all(&dir).unwrap();
        crate::paths::set_wallet_data_root(Some(dir.clone()));
        let pass = "omr4-pass";
        let key = |n: u8| bs58::encode([n; 32]).into_string();
        let pq1 = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode([0x55u8; ML_KEM_768_PUBLIC_KEY_LEN]);
        let caps_with_omr4 = vec!["DM".to_string(), "OMR4".to_string(), "omr4".to_string()];

        // Unsigned import claiming "omr4" must drop signature_verified and capabilities.
        let (unsigned, _) = save_contact(
            pass,
            NewContact {
                label: "Eve",
                public_b58: &key(1),
                pq_public_b64: Some(&pq1),
                signature_verified: false,
                capabilities: &caps_with_omr4,
                ..NewContact::default()
            },
        )
        .unwrap();
        assert!(!unsigned[0].signature_verified);
        assert!(unsigned[0].capabilities.is_empty());
        assert!(!unsigned[0].supports_wallet_frames());

        // Verified card with "omr4" and PQ key persists normalized unique capabilities.
        let (verified, _) = save_contact(
            pass,
            NewContact {
                label: "Alice",
                public_b58: &key(2),
                pq_public_b64: Some(&pq1),
                nhid: Some("nhid1alice"),
                dm_epoch: 1,
                signature_verified: true,
                capabilities: &caps_with_omr4,
                ..NewContact::default()
            },
        )
        .unwrap();
        let alice = verified.iter().find(|c| c.label == "Alice").unwrap();
        assert!(alice.signature_verified);
        assert_eq!(alice.capabilities, vec!["dm", "omr4"]);
        assert!(alice.supports_wallet_frames());

        // Same-key rename via raw key preserves verified state and capabilities.
        let (renamed, _) = save_contact(
            pass,
            NewContact {
                label: "Alice Work",
                public_b58: &key(2),
                ..NewContact::default()
            },
        )
        .unwrap();
        let alice = renamed.iter().find(|c| c.label == "Alice Work").unwrap();
        assert!(alice.signature_verified);
        assert_eq!(alice.capabilities, vec!["dm", "omr4"]);
        assert!(alice.supports_wallet_frames());

        // Key rotation to an unsigned / non-omr4 update clears verified state and capabilities.
        let (rotated, _) = save_contact(
            pass,
            NewContact {
                label: "Alice Work",
                public_b58: &key(3),
                nhid: Some("nhid1alice"),
                dm_epoch: 2,
                signature_verified: false,
                capabilities: &caps_with_omr4,
                ..NewContact::default()
            },
        )
        .unwrap();
        let alice = rotated.iter().find(|c| c.label == "Alice Work").unwrap();
        assert!(!alice.signature_verified);
        assert!(alice.capabilities.is_empty());
        assert!(!alice.supports_wallet_frames());

        clear();
        crate::paths::set_wallet_data_root(None);
        let _ = fs::remove_dir_all(&dir);
    }
}
