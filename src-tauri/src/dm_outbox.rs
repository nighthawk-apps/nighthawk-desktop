//! DMs to Nighthawk contacts kept until the contact acknowledges them.
//!
//! blackhawk returns a delivery id for each such DM and reports `on_delivered`
//! when the contact has it. Until then the text stays here, sealed like the
//! DM keys (AES-256-GCM under a key from the wallet pass), and is resent under
//! the same id on blackhawk's `dm_retry_delay_secs` schedule.

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit},
};
use anyhow::{Context, Result, anyhow};
use parking_lot::Mutex;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;

/// Oldest entries are dropped past this many.
const MAX_PENDING: usize = 500;

static OUTBOX_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PendingDm {
    pub delivery_id: String,
    pub channel: String,
    pub text: String,
    /// Resends so far.
    pub attempts: u32,
    /// Earliest time for the next resend (unix ms).
    pub next_attempt_ms: u64,
    /// Gave up after blackhawk's schedule ran out.
    #[serde(default)]
    pub failed: bool,
}

fn path() -> PathBuf {
    crate::paths::wallet_data_root().join("dm_outbox.sealed")
}

fn derive_key(wallet_pass: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"nighthawk-desktop-dm-outbox-v1");
    h.update(wallet_pass.as_bytes());
    h.finalize().into()
}

fn seal(key: &[u8; 32], plaintext: &[u8]) -> Result<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| anyhow!("{e}"))?;
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let mut out = nonce_bytes.to_vec();
    out.extend(
        cipher
            .encrypt(Nonce::from_slice(&nonce_bytes), plaintext)
            .map_err(|e| anyhow!("encrypt dm outbox: {e}"))?,
    );
    Ok(out)
}

fn open_seal(key: &[u8; 32], blob: &[u8]) -> Result<Vec<u8>> {
    if blob.len() < 13 {
        return Err(anyhow!("corrupt dm outbox"));
    }
    let (nonce_bytes, ct) = blob.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| anyhow!("{e}"))?;
    cipher
        .decrypt(Nonce::from_slice(nonce_bytes), ct)
        .map_err(|_| anyhow!("Failed to decrypt the DM outbox (wrong wallet session?)"))
}

fn load_unlocked(wallet_pass: &str) -> Result<Vec<PendingDm>> {
    let p = path();
    if !p.exists() {
        return Ok(Vec::new());
    }
    let blob = fs::read(&p).context("read dm_outbox.sealed")?;
    let plain = open_seal(&derive_key(wallet_pass), &blob)?;
    serde_json::from_slice(&plain).context("parse dm outbox")
}

fn save_unlocked(wallet_pass: &str, items: &[PendingDm]) -> Result<()> {
    let start = items.len().saturating_sub(MAX_PENDING);
    let plain = serde_json::to_vec(&items[start..])?;
    let sealed = seal(&derive_key(wallet_pass), &plain)?;
    crate::paths::write_atomic(&path(), &sealed, true).context("write dm_outbox.sealed")
}

/// Run `f` on the stored list and save the result.
fn modify<T>(wallet_pass: &str, f: impl FnOnce(&mut Vec<PendingDm>) -> T) -> Result<T> {
    let _guard = OUTBOX_LOCK.lock();
    let mut items = load_unlocked(wallet_pass)?;
    let out = f(&mut items);
    save_unlocked(wallet_pass, &items)?;
    Ok(out)
}

pub fn load(wallet_pass: &str) -> Result<Vec<PendingDm>> {
    let _guard = OUTBOX_LOCK.lock();
    load_unlocked(wallet_pass)
}

pub fn add(wallet_pass: &str, item: PendingDm) -> Result<()> {
    modify(wallet_pass, |items| {
        items.retain(|i| i.delivery_id != item.delivery_id);
        items.push(item);
    })
}

/// Drop the DM the contact acknowledged; true if it was pending.
pub fn remove(wallet_pass: &str, delivery_id: &str) -> Result<bool> {
    modify(wallet_pass, |items| {
        let before = items.len();
        items.retain(|i| i.delivery_id != delivery_id);
        items.len() != before
    })
}

pub fn update(wallet_pass: &str, delivery_id: &str, f: impl FnOnce(&mut PendingDm)) -> Result<()> {
    modify(wallet_pass, |items| {
        if let Some(item) = items.iter_mut().find(|i| i.delivery_id == delivery_id) {
            f(item);
        }
    })
}

pub fn clear() {
    let _guard = OUTBOX_LOCK.lock();
    let _ = fs::remove_file(path());
}
