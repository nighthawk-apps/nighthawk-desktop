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
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::fs;
use std::path::PathBuf;

/// Oldest live entries are dropped past this many. Failed tombstones are dropped first.
const MAX_PENDING: usize = 500;

/// Delivery ids acknowledged before `add` finishes. A fast ACK must not be written back.
const RECENT_DELIVERED_CAP: usize = 256;

static OUTBOX_LOCK: Mutex<()> = Mutex::new(());
static RECENT_DELIVERED: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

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

pub(crate) fn seal(key: &[u8; 32], plaintext: &[u8]) -> Result<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| anyhow!("{e}"))?;
    let mut nonce_bytes = [0u8; 12];
    rand::rng().fill_bytes(&mut nonce_bytes);
    let mut out = nonce_bytes.to_vec();
    out.extend(
        cipher
            .encrypt(&Nonce::from(nonce_bytes), plaintext)
            .map_err(|e| anyhow!("encrypt private messages: {e}"))?,
    );
    Ok(out)
}

pub(crate) fn open_seal(key: &[u8; 32], blob: &[u8]) -> Result<Vec<u8>> {
    if blob.len() < 13 {
        return Err(anyhow!("corrupt file of private messages"));
    }
    let (nonce_bytes, ct) = blob.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|e| anyhow!("{e}"))?;
    let nonce = Nonce::try_from(nonce_bytes).map_err(|e| anyhow!("{e}"))?;
    cipher
        .decrypt(&nonce, ct)
        .map_err(|_| anyhow!("Failed to decrypt the private messages (wrong wallet session?)"))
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

/// Keep live pending DMs. Failed tombstones are the ones removed when the file is over cap.
fn evict_to_cap(items: &mut Vec<PendingDm>) {
    while items.len() > MAX_PENDING {
        if let Some(idx) = items.iter().position(|item| item.failed) {
            items.remove(idx);
        } else {
            let overflow = items.len() - MAX_PENDING;
            items.drain(0..overflow);
            break;
        }
    }
}

fn save_unlocked(wallet_pass: &str, items: &[PendingDm]) -> Result<()> {
    let mut kept = items.to_vec();
    evict_to_cap(&mut kept);
    let plain = serde_json::to_vec(&kept)?;
    let sealed = seal(&derive_key(wallet_pass), &plain)?;
    crate::paths::write_atomic(&path(), &sealed, true).context("write dm_outbox.sealed")
}

/// Caller holds [`OUTBOX_LOCK`].
fn remember_delivered_locked(delivery_id: &str) {
    if delivery_id.is_empty() {
        return;
    }
    let mut recent = RECENT_DELIVERED.lock();
    if recent.iter().any(|id| id == delivery_id) {
        return;
    }
    if recent.len() >= RECENT_DELIVERED_CAP {
        recent.pop_front();
    }
    recent.push_back(delivery_id.to_string());
}

fn was_delivered_locked(delivery_id: &str) -> bool {
    RECENT_DELIVERED.lock().iter().any(|id| id == delivery_id)
}

/// Remember a delivery id even when the sealed outbox cannot be opened.
pub fn remember_delivered(delivery_id: &str) {
    let _guard = OUTBOX_LOCK.lock();
    remember_delivered_locked(delivery_id);
}

/// Send each due DM. A failure for one contact does not stop the rest.
pub fn resend_each_due<'a, I, E>(
    items: I,
    now_ms: u64,
    mut send: impl FnMut(&PendingDm) -> Result<(), E>,
) -> usize
where
    I: IntoIterator<Item = &'a PendingDm>,
{
    let mut sent = 0;
    for item in items {
        if item.failed || item.next_attempt_ms > now_ms {
            continue;
        }
        if send(item).is_err() {
            continue;
        }
        sent += 1;
    }
    sent
}

/// Run `f` on the stored list and save the result only when `f` reports a change.
fn modify_if_changed(
    wallet_pass: &str,
    f: impl FnOnce(&mut Vec<PendingDm>) -> bool,
) -> Result<bool> {
    let _guard = OUTBOX_LOCK.lock();
    let mut items = load_unlocked(wallet_pass)?;
    let changed = f(&mut items);
    if changed {
        save_unlocked(wallet_pass, &items)?;
    }
    Ok(changed)
}

pub fn load(wallet_pass: &str) -> Result<Vec<PendingDm>> {
    let _guard = OUTBOX_LOCK.lock();
    load_unlocked(wallet_pass)
}

pub fn add(wallet_pass: &str, item: PendingDm) -> Result<()> {
    modify_if_changed(wallet_pass, |items| {
        if was_delivered_locked(&item.delivery_id) {
            return false;
        }
        items.retain(|i| i.delivery_id != item.delivery_id);
        items.push(item);
        true
    })?;
    Ok(())
}

/// Drop the DM the contact acknowledged; true if it was pending.
/// The id is remembered under the same lock as the delete, so a later `add` cannot put it back.
pub fn remove(wallet_pass: &str, delivery_id: &str) -> Result<bool> {
    let _guard = OUTBOX_LOCK.lock();
    remember_delivered_locked(delivery_id);
    let mut items = load_unlocked(wallet_pass)?;
    let before = items.len();
    items.retain(|i| i.delivery_id != delivery_id);
    let removed = items.len() != before;
    if removed {
        save_unlocked(wallet_pass, &items)?;
    }
    Ok(removed)
}

/// Drop what still waits for a contact that was removed. It must not go to whoever is saved
/// next under that name.
pub fn remove_contact(wallet_pass: &str, contact: &str) -> Result<()> {
    modify_if_changed(wallet_pass, |items| {
        let before = items.len();
        items.retain(|i| !i.channel.trim().eq_ignore_ascii_case(contact.trim()));
        items.len() != before
    })?;
    Ok(())
}

/// The contact has a new name.
pub fn rename_contact(wallet_pass: &str, old: &str, new: &str) -> Result<()> {
    modify_if_changed(wallet_pass, |items| {
        let mut changed = false;
        for item in items.iter_mut() {
            if item.channel.trim().eq_ignore_ascii_case(old.trim()) {
                item.channel = new.to_string();
                changed = true;
            }
        }
        changed
    })?;
    Ok(())
}

pub fn update(wallet_pass: &str, delivery_id: &str, f: impl FnOnce(&mut PendingDm)) -> Result<()> {
    modify_if_changed(wallet_pass, |items| {
        if let Some(item) = items.iter_mut().find(|i| i.delivery_id == delivery_id) {
            f(item);
            true
        } else {
            false
        }
    })?;
    Ok(())
}

pub fn clear() {
    let _guard = OUTBOX_LOCK.lock();
    let _ = fs::remove_file(path());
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

    struct TempOutbox {
        dir: PathBuf,
    }

    impl TempOutbox {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("nh_outbox_{}", rand::random::<u64>()));
            let _ = fs::create_dir_all(&dir);
            crate::paths::set_wallet_data_root(Some(dir.clone()));
            Self { dir }
        }
    }

    impl Drop for TempOutbox {
        fn drop(&mut self) {
            crate::paths::set_wallet_data_root(None);
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn pending(id: &str, failed: bool, next_attempt_ms: u64) -> PendingDm {
        PendingDm {
            delivery_id: id.to_string(),
            channel: "alice".into(),
            text: format!("secret-body-{id}"),
            attempts: 0,
            next_attempt_ms,
            failed,
        }
    }

    #[test]
    fn encryption_roundtrip_add_update_remove_and_no_plaintext() {
        let _guard = crate::paths::test_wallet_root_guard();
        let _tmp = TempOutbox::new();
        let pass = "outbox-pass";
        let id = format!("round-{}", rand::random::<u64>());
        add(pass, pending(&id, false, 5)).unwrap();
        update(pass, &id, |item| {
            item.attempts = 2;
            item.next_attempt_ms = 50;
        })
        .unwrap();
        let loaded = load(pass).unwrap();
        let item = loaded.iter().find(|i| i.delivery_id == id).unwrap();
        assert_eq!(item.attempts, 2);
        assert_eq!(item.next_attempt_ms, 50);
        assert_eq!(item.text, format!("secret-body-{id}"));

        let raw = fs::read(path()).unwrap();
        let raw_lossy = String::from_utf8_lossy(&raw);
        assert!(!raw_lossy.contains("secret-body-"));
        assert!(!raw_lossy.contains(&id));

        assert!(remove(pass, &id).unwrap());
        assert!(load(pass).unwrap().iter().all(|i| i.delivery_id != id));
    }

    #[test]
    fn waiting_messages_follow_a_renamed_contact_and_go_with_a_removed_one() {
        let _guard = crate::paths::test_wallet_root_guard();
        let _tmp = TempOutbox::new();
        let pass = "outbox-pass";
        add(pass, pending("to-alice", false, 0)).unwrap();
        let mut to_bob = pending("to-bob", false, 0);
        to_bob.channel = "Bob".into();
        add(pass, to_bob).unwrap();

        rename_contact(pass, "Alice", "Ally").unwrap();
        remove_contact(pass, "bob").unwrap();
        let left: Vec<_> = load(pass).unwrap().into_iter().map(|i| i.channel).collect();
        assert_eq!(left, ["Ally"]);
    }

    #[test]
    fn fast_ack_is_not_inserted_again() {
        let _guard = crate::paths::test_wallet_root_guard();
        let _tmp = TempOutbox::new();
        let pass = "outbox-pass";
        let id = format!("ack-{}", rand::random::<u64>());
        assert!(!remove(pass, &id).unwrap());
        add(pass, pending(&id, false, 0)).unwrap();
        assert!(load(pass).unwrap().iter().all(|i| i.delivery_id != id));
    }

    #[test]
    fn failed_tombstones_do_not_evict_live_pending() {
        let _guard = crate::paths::test_wallet_root_guard();
        let _tmp = TempOutbox::new();
        let pass = "outbox-pass";
        let live = MAX_PENDING - 10;
        for i in 0..live {
            add(pass, pending(&format!("live-{i}"), false, 0)).unwrap();
        }
        for i in 0..30 {
            add(pass, pending(&format!("fail-{i}"), true, 0)).unwrap();
        }
        let items = load(pass).unwrap();
        assert_eq!(items.len(), MAX_PENDING);
        assert_eq!(items.iter().filter(|i| !i.failed).count(), live);
        assert!(items.iter().any(|i| i.delivery_id == "live-0"));
    }

    #[test]
    fn resend_due_continues_past_a_failing_peer() {
        let items = vec![
            pending("down", false, 0),
            pending("up", false, 0),
            pending("later", false, 50),
            pending("gave-up", true, 0),
        ];
        let mut seen = Vec::new();
        let sent = resend_each_due(&items, 10, |item| {
            seen.push(item.delivery_id.clone());
            if item.delivery_id == "down" {
                Err("unreachable")
            } else {
                Ok(())
            }
        });
        assert_eq!(sent, 1);
        assert_eq!(seen, vec!["down".to_string(), "up".to_string()]);
    }

    #[test]
    fn update_and_noop_add_do_not_write_when_nothing_matched() {
        let _guard = crate::paths::test_wallet_root_guard();
        let _tmp = TempOutbox::new();

        // After wipe/clear (no file on disk), a late resend calling update with a stale
        // password must not create a new dm_outbox.sealed encrypted under the old password.
        clear();
        assert!(!path().exists());
        update("stale-wallet-pass", "missing-id", |item| {
            item.attempts += 1;
        })
        .unwrap();
        assert!(
            !path().exists(),
            "update for missing id must not create dm_outbox.sealed"
        );

        // An add for an already-acknowledged delivery id must also not create a file.
        let acked = format!("already-acked-{}", rand::random::<u64>());
        assert!(!remove("stale-wallet-pass", &acked).unwrap());
        add("stale-wallet-pass", pending(&acked, false, 0)).unwrap();
        assert!(
            !path().exists(),
            "no-op add for delivered id must not create dm_outbox.sealed"
        );

        // When a file exists, updating a non-matching id must not rewrite it.
        let pass = "active-wallet-pass";
        add(pass, pending("keep-me", false, 10)).unwrap();
        let bytes_before = fs::read(path()).unwrap();
        update(pass, "not-present", |item| {
            item.attempts = 99;
        })
        .unwrap();
        assert_eq!(fs::read(path()).unwrap(), bytes_before);
    }
}
