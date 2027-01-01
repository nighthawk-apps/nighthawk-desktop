use crate::address_book::{self, AddressBookEntry};
use crate::paths::{Network, cache_path, darkirc_path, ensure_dirs, wallet_db_path};
use crate::prefs::{Prefs, load_prefs as load_prefs_file, save_prefs};
use crate::secure_store;
use crate::state::{AppState, MinerHandle};
use crate::wallets;
use blackhawk::{
    DarkfiWalletHandle, DarkfiWalletNativeError, DarkircEventCallback, DarkircTransport,
    DrkBootstrapConfig, ReorgEvent, ReorgEventCallback, clear_dm_contacts,
    darkirc_connection_phase, darkirc_status, dm_retry_delay_secs, generate_darkfi_mnemonic,
    is_arti_running, is_nym_running, redact_sync_error, register_dm_contact, resend_chat_message,
    send_chat_message, set_network_storage_dir, start_arti_proxy, start_darkirc, stop_arti_proxy,
    stop_darkirc, stop_nym_proxy,
    transport_manager::{self, TransportKind},
    unregister_dm_contact, validate_darkfi_mnemonic,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use zeroize::{Zeroize, Zeroizing};

mod chat;
mod dao;
mod direct_pin;
mod mining;
mod settings;
#[cfg(test)]
mod tests;
mod wallet;

pub use chat::*;
pub use dao::*;
pub use mining::*;
pub use settings::*;
pub use wallet::*;

pub(super) fn map_err(e: impl ToString) -> String {
    redact_sync_error(&e.to_string())
}

pub(super) fn ffi_err(e: DarkfiWalletNativeError) -> String {
    redact_sync_error(&e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStatusDto {
    pub wallet_open: bool,
    pub network: String,
    pub has_pin: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncSnapshotDto {
    pub scanned_blocks: i64,
    pub chain_tip: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightSyncDto {
    pub status: String,
    pub sync_type: String,
    pub status_message: String,
    pub sync_type_message: String,
    pub scanned_height: i64,
    pub chain_tip: i64,
    pub omr_available: bool,
    pub sync_method: String,
    pub fallback_reason: String,
    pub fallback_user_message: String,
    pub omr_overflow_height: Option<u32>,
    pub clue_key_status: String,
    pub proto_version_mismatch: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TxDto {
    pub tx_hash: String,
    pub height: i64,
    /// Unix time of the block in seconds, 0 when not known.
    pub timestamp: u64,
    pub status: String,
    pub summary: String,
    pub is_sent: bool,
    /// DRK this wallet gained or paid (fee included), as a decimal string.
    pub net_atomic: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MineStatusDto {
    pub running: bool,
    pub threads: u32,
    pub stratum_url: String,
    pub address: String,
    pub hashrate_hs: Option<f64>,
    pub last_log: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessageDto {
    pub event_id: String,
    pub channel: String,
    pub nick: String,
    pub message: String,
    pub timestamp: u64,
    pub is_outgoing: bool,
}

pub(super) struct TauriChatCb {
    app: AppHandle,
}

/// The version and the fields of a mobile call frame, `NHCALL<version>:<fields>`
/// (`blackhawk_rtc::signaling`). Every version counts: no frame may show as chat.
pub(super) fn call_frame(message: &str) -> Option<(&str, &str)> {
    let (version, fields) = message.trim().strip_prefix("NHCALL")?.split_once(':')?;
    let valid = !version.is_empty() && version.bytes().all(|b| b.is_ascii_digit());
    valid.then_some((version, fields))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallNoticeDto {
    pub channel: String,
    pub nick: String,
}

/// Same as `blackhawk_rtc::signaling` `OFFER_TTL_S`: older offers are history, not a ringing call.
const CALL_OFFER_TTL_S: u64 = 45;

/// Call ids already declined, so a re-delivered offer is not answered twice.
static DECLINED_CALL_IDS: parking_lot::Mutex<std::collections::VecDeque<String>> =
    parking_lot::Mutex::new(std::collections::VecDeque::new());

/// For a fresh offer, `O|<call_id>|<unix_s>|...`, the reject frame to send back in
/// the caller's version; `None` for any other frame, a stale or malformed offer, or
/// a call id already declined.
pub(super) fn call_reject_for_offer(
    version: &str,
    fields: &str,
    now_unix_s: u64,
) -> Option<String> {
    let mut parts = fields.split('|');
    if parts.next()? != "O" {
        return None;
    }
    let call_id = parts.next()?;
    let sent: u64 = parts.next()?.parse().ok()?;
    let valid_id = call_id.len() == 16
        && call_id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    // Allow a little clock skew ahead; anything older than the TTL is history.
    if !valid_id || sent > now_unix_s + 30 || now_unix_s.saturating_sub(sent) > CALL_OFFER_TTL_S {
        return None;
    }
    let mut seen = DECLINED_CALL_IDS.lock();
    if seen.iter().any(|id| id == call_id) {
        return None;
    }
    if seen.len() >= 64 {
        seen.pop_front();
    }
    seen.push_back(call_id.to_string());
    // Version 1 wants every field filled in; from version 2 on a reject is only the header.
    let unused = if version == "1" { "|0|-|-" } else { "" };
    Some(format!("NHCALL{version}:X|{call_id}|{now_unix_s}{unused}"))
}

impl DarkircEventCallback for TauriChatCb {
    fn on_message(
        &self,
        event_id: String,
        channel: String,
        nick: String,
        message: String,
        timestamp: u64,
        is_outgoing: bool,
    ) {
        // Call frames are signaling, not chat text: candidates carry IPs and ports.
        // Desktop has no call stack, so never render them (blackhawk-rtc requires
        // callers to drop them); show one notice per offer.
        if let Some((version, fields)) = call_frame(&message) {
            // Only a contact's DM can carry a real call; `#channel` lines are public.
            if is_outgoing || channel.trim().starts_with('#') {
                return;
            }
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            if let Some(reject) = call_reject_for_offer(version, fields, now) {
                let _ = self.app.emit(
                    "chat://call_unsupported",
                    CallNoticeDto {
                        channel: channel.clone(),
                        nick,
                    },
                );
                // Decline at once so the phone stops ringing instead of waiting out
                // the offer TTL. Off the daemon callback thread.
                let my_nick = self
                    .app
                    .try_state::<AppState>()
                    .map(|s| s.prefs.lock().chat_nick.clone())
                    .unwrap_or_default();
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = send_chat_message(channel, my_nick, reject);
                });
            }
            return;
        }
        // Defense in depth: clue-key frames are handled inside blackhawk and must never
        // be stored in chat history or emitted to the UI.
        if message.trim_start().starts_with("NHCLUE1:") {
            return;
        }
        let nick = if is_outgoing && nick.trim().is_empty() {
            self.app
                .try_state::<AppState>()
                .map(|s| s.prefs.lock().chat_nick.clone())
                .filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| "me".into())
        } else {
            nick
        };
        let message = ChatMessageDto {
            event_id,
            channel,
            nick,
            message,
            timestamp,
            is_outgoing,
        };
        if !message.channel.trim().starts_with('#') {
            let kept = secure_store::load_wallet_pass()
                .and_then(|pass| crate::dm_history::add(&pass, message.clone()));
            if let Err(e) = kept {
                tracing::warn!("a private message could not be kept: {e}");
            }
        }
        let _ = self.app.emit("chat://message", message);
    }

    fn on_delivered(&self, channel: String, message_id: String) {
        // Record the id before the outbox write. `send_and_keep` can still be
        // inside `dm_outbox::add` when this daemon callback runs; add refuses
        // an id that was already acknowledged.
        match secure_store::load_wallet_pass() {
            Ok(pass) => {
                if let Err(e) = crate::dm_outbox::remove(&pass, &message_id) {
                    tracing::warn!("dm outbox: drop acknowledged message: {e}");
                }
            }
            Err(e) => {
                crate::dm_outbox::remember_delivered(&message_id);
                tracing::warn!("dm outbox: wallet locked during delivery ack: {e}");
            }
        }
        let _ = self.app.emit(
            "chat://delivered",
            DeliveredDto {
                channel,
                message_id,
            },
        );
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReorgDto {
    pub detected_at_height: u32,
    pub rewound_to: u32,
    pub blocks_invalidated: u32,
    pub txs_affected: u32,
    pub summary_message: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveredDto {
    pub channel: String,
    pub message_id: String,
}

pub(super) struct TauriReorgCb {
    app: AppHandle,
}

impl ReorgEventCallback for TauriReorgCb {
    fn on_reorg(&self, event: ReorgEvent) {
        let _ = self.app.emit(
            "wallet://reorg",
            ReorgDto {
                detected_at_height: event.detected_at_height,
                rewound_to: event.rewound_to,
                blocks_invalidated: event.blocks_invalidated,
                txs_affected: event.txs_affected,
                summary_message: event.summary_message,
            },
        );
    }
}

pub(super) fn attach_reorg_callback(app: &AppHandle, handle: &DarkfiWalletHandle) {
    let cb: Box<dyn ReorgEventCallback> = Box::new(TauriReorgCb { app: app.clone() });
    handle.set_reorg_callback(Some(cb));
}

/// SHA-256 leaf pins: one or more 32-byte digests, at most 128 bytes.
pub(super) fn decode_tls_pin_bytes(pin: &str) -> Result<Vec<u8>, String> {
    let bytes = hex::decode(pin.trim()).map_err(|e| format!("TLS pin hex: {e}"))?;
    if bytes.is_empty() || bytes.len() % 32 != 0 || bytes.len() > 128 {
        return Err(format!(
            "TLS pin must be 32–128 bytes in 32-byte pins (64–256 hex chars), got {}",
            bytes.len()
        ));
    }
    Ok(bytes)
}

pub(super) fn build_bootstrap(
    mnemonic: Vec<String>,
    network: Network,
    wallet_pass: String,
    prefs: &Prefs,
) -> Result<DrkBootstrapConfig, String> {
    ensure_dirs(network).map_err(map_err)?;
    let tls_pin = match &prefs.lightwallet_tls_pin_sha256 {
        None => None,
        Some(s) if s.trim().is_empty() => None,
        Some(s) => Some(decode_tls_pin_bytes(s)?),
    };
    if let Some(ref rpc) = prefs.darkfid_rpc_url
        && !rpc.trim().is_empty()
    {
        let parsed = endpoint_url(rpc).map_err(|e| format!("invalid darkfid RPC: {e}"))?;
        if !url_host_loopback(&parsed) {
            return Err("Remote darkfid RPC is disallowed; only loopback darkfid RPC endpoints are permitted".into());
        }
    }
    // Direct dials of a remote hostname go through the loopback pinning proxy,
    // which resolves and checks the name at connect time and dials the checked
    // address. No DNS lookup happens here, so a Direct wallet opens offline.
    let lightwallet_server_url = if !prefs.use_tor && !prefs.use_nym {
        direct_pin::direct_pinned_lwd_url(&prefs.lightwallet_url)?
    } else {
        prefs.lightwallet_url.clone()
    };
    Ok(DrkBootstrapConfig {
        network: network.as_str().to_string(),
        mnemonic,
        wallet_db_path: wallet_db_path(network).to_string_lossy().to_string(),
        cache_path: cache_path(network).to_string_lossy().to_string(),
        wallet_pass,
        lightwallet_server_url,
        birthday_height: prefs.birthday_height,
        lightwallet_tls_pin_sha256: tls_pin,
        use_tor: prefs.use_tor,
        tor_socks_port: prefs.tor_socks_port,
        use_nym: prefs.use_nym,
        nym_socks_port: prefs.nym_socks_port,
        darkfid_rpc_url: prefs.darkfid_rpc_url.clone(),
        unifomr_v4_enabled: prefs.unif_omr_v4,
    })
}

pub(super) fn transport_kind_for_prefs(prefs: &Prefs) -> TransportKind {
    if prefs.use_nym {
        TransportKind::Nym
    } else if prefs.use_tor {
        TransportKind::Tor
    } else {
        TransportKind::Direct
    }
}

/// Chat-only clearnet for this process. Set when Nym's SOCKS proxy stays up
/// but the darkirc seeds never connect. Does not rewrite saved preferences.
static CHAT_SESSION_DIRECT: AtomicBool = AtomicBool::new(false);

pub(super) fn set_chat_session_direct(on: bool) {
    CHAT_SESSION_DIRECT.store(on, Ordering::Release);
}

pub(super) fn chat_session_direct() -> bool {
    CHAT_SESSION_DIRECT.load(Ordering::Acquire)
}

pub(super) fn darkirc_transport_for_prefs(prefs: &Prefs) -> (DarkircTransport, u16) {
    let direct_blocked = prefs.disable_direct_connection || transport_manager::direct_disabled();
    if !direct_blocked
        && (transport_manager::session_direct() || CHAT_SESSION_DIRECT.load(Ordering::Acquire))
    {
        return (DarkircTransport::Direct, 0);
    }
    match transport_kind_for_prefs(prefs) {
        TransportKind::Nym => (DarkircTransport::Nym, prefs.nym_socks_port),
        TransportKind::Tor => (DarkircTransport::Tor, prefs.tor_socks_port),
        TransportKind::Direct if direct_blocked => (DarkircTransport::Tor, prefs.tor_socks_port),
        TransportKind::Direct => (DarkircTransport::Direct, 0),
    }
}

pub(super) fn darkirc_is_active() -> bool {
    !matches!(
        darkirc_status().as_str(),
        "not_running" | "stopped" | "failed" | "disabled"
    )
}

pub(super) fn wait_for_darkirc_idle(timeout: Duration) {
    let deadline = std::time::Instant::now() + timeout;
    while std::time::Instant::now() < deadline {
        if matches!(
            darkirc_status().as_str(),
            "not_running" | "stopped" | "failed" | "disabled"
        ) {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

pub(super) fn stop_darkirc_if_active() {
    if darkirc_is_active() {
        let _ = stop_darkirc();
        wait_for_darkirc_idle(Duration::from_secs(5));
    }
}

pub(super) fn apply_transport_for_prefs(old: Option<&Prefs>, prefs: &Prefs) -> Result<(), String> {
    // A saved network choice replaces the chat-only direct fallback.
    CHAT_SESSION_DIRECT.store(false, Ordering::Release);
    ensure_dirs(prefs.network).map_err(map_err)?;
    set_network_storage_dir(cache_path(prefs.network).to_string_lossy().to_string());
    if let Some(prev) = old {
        if prev.tor_socks_port != prefs.tor_socks_port && is_arti_running() {
            stop_arti_proxy();
        }
        if prev.nym_socks_port != prefs.nym_socks_port && is_nym_running() {
            stop_nym_proxy();
        }
    }
    transport_manager::apply(
        transport_kind_for_prefs(prefs),
        prefs.nym_socks_port,
        prefs.tor_socks_port,
    )
}

pub(super) fn restart_darkirc_for_prefs(app: &AppHandle, prefs: &Prefs) -> Result<(), String> {
    ensure_dirs(prefs.network).map_err(map_err)?;
    let path = darkirc_path(prefs.network).to_string_lossy().to_string();
    let (transport, socks_port) = darkirc_transport_for_prefs(prefs);
    let cb: Option<Box<dyn DarkircEventCallback>> =
        Some(Box::new(TauriChatCb { app: app.clone() }));
    start_darkirc(path, transport, socks_port, cb).map_err(ffi_err)
}

pub(super) fn register_single_dm_contact_in_ffi(
    my_secret: &[u8],
    contact: &crate::dm_store::DmContactStored,
) {
    // A stored ML-KEM key that does not decode is a hard failure: registering
    // the contact without it would silently downgrade a Nighthawk peer to saltbox.
    let their_pq = match contact.pq_public_key() {
        Ok(key) => key,
        Err(e) => {
            tracing::warn!("DM contact {} not registered: {e}", contact.label);
            return;
        }
    };
    if let Ok(their_public) = bs58_decode(&contact.public_b58)
        && their_public.len() == 32
        && let Err(e) = register_dm_contact(
            contact.label.clone(),
            my_secret.to_vec(),
            their_public,
            their_pq,
        )
    {
        tracing::warn!("DM contact {} registration skipped: {e}", contact.label);
    }
}

/// Register saved contacts under the nhid-derived DM secret, or the older random
/// secret for contacts that know only that one.
///
/// blackhawk has no separate PQ-identity setter. `register_dm_contact` takes
/// this secret, and the Double Ratchet derives our ML-KEM-768 key from it
/// (`DmKem::from_dm_secret`) — the same key a signed `nighthawk://card?` publishes.
pub(super) fn sync_dm_contacts_to_ffi(wallet_pass: &str) -> Result<(), String> {
    crate::dm_store::ensure_identity(wallet_pass).map_err(map_err)?;
    let keys = crate::dm_store::load(wallet_pass)
        .map_err(map_err)?
        .ok_or_else(|| "DM identity missing after setup".to_string())?;
    let my_secret = Zeroizing::new(bs58_decode(&keys.secret_b58)?);
    let legacy = crate::dm_store::legacy_contact_secrets(wallet_pass).map_err(map_err)?;
    let contacts = crate::dm_store::load_contacts(wallet_pass).map_err(map_err)?;
    for contact in &contacts {
        match legacy.get(&contact.public_b58) {
            Some(secret) => {
                let secret = Zeroizing::new(bs58_decode(secret)?);
                register_single_dm_contact_in_ffi(&secret, contact);
            }
            None => register_single_dm_contact_in_ffi(&my_secret, contact),
        }
    }
    Ok(())
}

pub(super) fn sync_dm_contacts_if_unlocked() {
    if let Ok(wallet_pass) = secure_store::load_wallet_pass() {
        let _ = sync_dm_contacts_to_ffi(&wallet_pass);
    }
}

pub(super) fn close_wallet_and_clear_session(state: &AppState) {
    let old_handle = state.wallet.lock().take();
    if let Some(handle) = old_handle {
        let _ = handle.close();
    }
    clear_dm_contacts();
    secure_store::clear_session();
}

/// Open the wallet database. A command that still holds the previous handle, such
/// as a slow refresh, keeps the block cache locked, so wait for it to finish.
pub(super) fn open_handle(
    mut config: DrkBootstrapConfig,
) -> Result<Arc<DarkfiWalletHandle>, String> {
    let give_up = std::time::Instant::now() + Duration::from_secs(15);
    let opened = loop {
        match DarkfiWalletHandle::new(config.clone()).map_err(ffi_err) {
            Err(e) if e.contains("Locked") && std::time::Instant::now() < give_up => {
                std::thread::sleep(Duration::from_millis(250));
            }
            done => break done.map(Arc::new),
        }
    };
    config.mnemonic.zeroize();
    config.wallet_pass.zeroize();
    opened
}
