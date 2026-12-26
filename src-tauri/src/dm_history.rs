//! Private messages, kept on this computer.
//!
//! A message from a Nighthawk contact can be decrypted only once, so the chat
//! network cannot give it back after a restart. The last messages of each
//! contact stay here, sealed like the DM outbox. Public channels are not kept:
//! the network has them.

use anyhow::{Context, Result};
use parking_lot::Mutex;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;

use crate::commands::ChatMessageDto;
use crate::dm_outbox::{open_seal, seal};

/// As in the Android and iOS apps.
const MAX_PER_CONTACT: usize = 200;

static HISTORY_LOCK: Mutex<()> = Mutex::new(());

fn path() -> PathBuf {
    crate::paths::wallet_data_root().join("dm_history.sealed")
}

fn derive_key(wallet_pass: &str) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"nighthawk-desktop-dm-history-v1");
    h.update(wallet_pass.as_bytes());
    h.finalize().into()
}

fn same_thread(a: &str, b: &str) -> bool {
    a.trim().eq_ignore_ascii_case(b.trim())
}

fn load_unlocked(wallet_pass: &str) -> Result<Vec<ChatMessageDto>> {
    let p = path();
    if !p.exists() {
        return Ok(Vec::new());
    }
    let blob = fs::read(&p).context("read dm_history.sealed")?;
    let plain = open_seal(&derive_key(wallet_pass), &blob)?;
    serde_json::from_slice(&plain).context("parse private messages")
}

/// Run `f` on the stored messages and save them when it reports a change.
fn modify(wallet_pass: &str, f: impl FnOnce(&mut Vec<ChatMessageDto>) -> bool) -> Result<()> {
    let _guard = HISTORY_LOCK.lock();
    let mut lines = load_unlocked(wallet_pass)?;
    if f(&mut lines) {
        let sealed = seal(&derive_key(wallet_pass), &serde_json::to_vec(&lines)?)?;
        crate::paths::write_atomic(&path(), &sealed, true).context("write dm_history.sealed")?;
    }
    Ok(())
}

/// Oldest first within each contact.
pub fn load(wallet_pass: &str) -> Result<Vec<ChatMessageDto>> {
    let _guard = HISTORY_LOCK.lock();
    load_unlocked(wallet_pass)
}

/// Keep a private message. A public one, or one that is already here, is ignored.
pub fn add(wallet_pass: &str, message: ChatMessageDto) -> Result<()> {
    if message.channel.trim().starts_with('#') {
        return Ok(());
    }
    modify(wallet_pass, |lines| {
        let same = |l: &ChatMessageDto| same_thread(&l.channel, &message.channel);
        if lines
            .iter()
            .any(|l| same(l) && l.event_id == message.event_id)
        {
            return false;
        }
        if lines.iter().filter(|l| same(l)).count() >= MAX_PER_CONTACT
            && let Some(oldest) = lines.iter().position(same)
        {
            lines.remove(oldest);
        }
        lines.push(message);
        true
    })
}

/// Forget the messages of one contact.
pub fn remove_thread(wallet_pass: &str, contact: &str) -> Result<()> {
    modify(wallet_pass, |lines| {
        let before = lines.len();
        lines.retain(|l| !same_thread(&l.channel, contact));
        lines.len() != before
    })
}

/// The contact has a new name.
pub fn rename_thread(wallet_pass: &str, old: &str, new: &str) -> Result<()> {
    modify(wallet_pass, |lines| {
        let mut changed = false;
        for line in lines.iter_mut().filter(|l| same_thread(&l.channel, old)) {
            if line.nick == line.channel {
                line.nick = new.to_string();
            }
            line.channel = new.to_string();
            changed = true;
        }
        changed
    })
}

pub fn clear() {
    let _guard = HISTORY_LOCK.lock();
    let _ = fs::remove_file(path());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(id: &str, channel: &str) -> ChatMessageDto {
        ChatMessageDto {
            event_id: id.into(),
            channel: channel.into(),
            nick: channel.into(),
            message: format!("secret-body-{id}"),
            timestamp: 5,
            is_outgoing: false,
        }
    }

    fn ids(pass: &str) -> Vec<String> {
        let lines = load(pass).unwrap();
        lines.into_iter().map(|l| l.event_id).collect()
    }

    #[test]
    fn private_messages_are_kept_sealed_and_can_be_forgotten() {
        let _guard = crate::paths::test_wallet_root_guard();
        let dir = std::env::temp_dir().join(format!("nh_history_{}", rand::random::<u64>()));
        fs::create_dir_all(&dir).unwrap();
        crate::paths::set_wallet_data_root(Some(dir.clone()));
        let pass = "history-pass";

        add(pass, message("public", "#dev")).unwrap();
        assert!(!path().exists(), "the network keeps public channels");

        for m in [
            message("1", "Alice"),
            message("2", "Bob"),
            message("1", "Alice"),
        ] {
            add(pass, m).unwrap();
        }
        assert_eq!(ids(pass), ["1", "2"]);
        let raw = fs::read(path()).unwrap();
        assert!(!String::from_utf8_lossy(&raw).contains("secret-body"));
        assert!(load("other-pass").is_err());

        rename_thread(pass, "Alice", "Ally").unwrap();
        let first = load(pass).unwrap().remove(0);
        assert_eq!(
            (first.channel.as_str(), first.nick.as_str()),
            ("Ally", "Ally")
        );

        for i in 0..MAX_PER_CONTACT {
            add(pass, message(&format!("a{i}"), "ally")).unwrap();
        }
        let kept = ids(pass);
        assert_eq!(kept.len(), MAX_PER_CONTACT + 1, "Bob keeps his message");
        assert_eq!(kept[..2], ["2", "a0"]);

        remove_thread(pass, "Ally").unwrap();
        assert_eq!(ids(pass), ["2"]);
        clear();
        assert!(ids(pass).is_empty());

        crate::paths::set_wallet_data_root(None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn same_event_id_in_different_threads_both_persist() {
        let _guard = crate::paths::test_wallet_root_guard();
        let dir = std::env::temp_dir().join(format!("nh_history_dedup_{}", rand::random::<u64>()));
        fs::create_dir_all(&dir).unwrap();
        crate::paths::set_wallet_data_root(Some(dir.clone()));
        let pass = "history-dedup-pass";

        add(pass, message("shared-id", "Alice")).unwrap();
        add(pass, message("shared-id", "Bob")).unwrap();
        add(pass, message("shared-id", "alice")).unwrap();

        let lines = load(pass).unwrap();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].channel, "Alice");
        assert_eq!(lines[1].channel, "Bob");

        clear();
        crate::paths::set_wallet_data_root(None);
        let _ = fs::remove_dir_all(&dir);
    }
}
