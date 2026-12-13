use super::*;

#[tauri::command]
pub fn arti_start(state: State<'_, AppState>) -> Result<bool, String> {
    let network = *state.network.lock();
    let port = state.prefs.lock().tor_socks_port;
    let cache = cache_path(network);
    set_network_storage_dir(cache.to_string_lossy().to_string());
    start_arti_proxy(port.to_string()).map_err(ffi_err)
}

#[tauri::command]
pub fn arti_stop() {
    stop_arti_proxy();
}

#[tauri::command]
pub fn arti_status() -> bool {
    is_arti_running()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DmKeypairDto {
    pub public_b58: String,
}

#[tauri::command]
pub fn dm_generate_keypair() -> Result<DmKeypairDto, String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    // Next DM epoch of the sealed nhid root. The new secret is what the
    // ratchet uses for our ML-KEM key, and what the contact card publishes.
    let identity = crate::dm_store::rotate_dm_epoch(&wallet_pass).map_err(map_err)?;
    clear_dm_contacts();
    sync_dm_contacts_to_ffi(&wallet_pass)?;
    Ok(DmKeypairDto {
        public_b58: identity.public_b58,
    })
}

#[tauri::command]
pub fn dm_load_keypair() -> Result<Option<DmKeypairDto>, String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    let identity = crate::dm_store::ensure_identity(&wallet_pass).map_err(map_err)?;
    sync_dm_contacts_to_ffi(&wallet_pass)?;
    Ok(Some(DmKeypairDto {
        public_b58: identity.public_b58,
    }))
}

#[tauri::command]
pub fn dm_contacts_list() -> Result<Vec<crate::dm_store::DmContactStored>, String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    let contacts = crate::dm_store::load_contacts(&wallet_pass).map_err(map_err)?;
    sync_dm_contacts_to_ffi(&wallet_pass)?;
    Ok(contacts)
}

/// A signed Nighthawk contact card (`nighthawk://card?...` or its JSON form)
/// after blackhawk has checked its Ed25519 signature.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifiedContactCard {
    pub public_b58: String,
    pub nick: Option<String>,
    /// ML-KEM-768 key the card signs: post-quantum Double Ratchet DMs.
    pub pq_public_b64: Option<String>,
    pub nhid: Option<String>,
}

/// `None` when `raw` is not a signed card. Signed cards fail closed: a missing or
/// bad signature is an error, never a silently trusted `k=` key.
pub(super) fn verify_signed_contact_card(raw: &str) -> Option<Result<VerifiedContactCard, String>> {
    let t = raw.trim();
    if !(t.to_ascii_lowercase().starts_with("nighthawk://card") || t.starts_with('{')) {
        return None;
    }
    Some(match blackhawk::parse_contact_card(t.to_string()) {
        Ok(card) if card.signature_verified => match card.dm_public_b58 {
            Some(public_b58) => Ok(VerifiedContactCard {
                public_b58,
                nick: card.nick.filter(|n| !n.trim().is_empty()),
                pq_public_b64: card.pq_public_b64,
                nhid: card.nhid,
            }),
            None => Err("This contact card has no chat key.".into()),
        },
        Ok(_) => Err("This contact card's signature could not be verified.".into()),
        Err(e) => Err(format!("Invalid contact card: {e}")),
    })
}

/// Check a pasted contact card before saving it. `Ok(None)` for a raw DarkIRC key.
#[tauri::command]
pub fn dm_contact_card_verify(raw: String) -> Result<Option<VerifiedContactCard>, String> {
    verify_signed_contact_card(&raw).transpose()
}

/// Unsigned `nighthawk://contact?` links are rejected. Ask for a signed card or a raw key.
pub(super) const UNSIGNED_CONTACT_URI_ERROR: &str = "Unsigned nighthawk://contact? links are not accepted. Paste a signed nighthawk://card? or a raw DarkIRC base58 public key.";

/// Our signed PQ contact card (`nighthawk://card?...`), from the sealed nhid root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MyContactCardDto {
    pub uri: String,
    pub json: String,
    pub public_b58: String,
    pub pq_public_b64: String,
    pub nhid: String,
}

#[tauri::command]
pub fn dm_my_contact_card(nick: Option<String>) -> Result<MyContactCardDto, String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    let identity = crate::dm_store::ensure_identity(&wallet_pass).map_err(map_err)?;
    sync_dm_contacts_to_ffi(&wallet_pass)?;
    let timestamp_unix = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let nick = nick.and_then(|n| {
        let trimmed = n.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    });
    let card = blackhawk::format_contact_card(
        identity.root.to_vec(),
        crate::dm_store::DM_PERSONA_INDEX,
        identity.epoch,
        nick,
        Vec::new(),
        timestamp_unix,
    )
    .map_err(ffi_err)?;
    if card.dm_public_b58 != identity.public_b58 {
        return Err("Contact card does not match this wallet's DM key".into());
    }
    Ok(MyContactCardDto {
        uri: card.uri,
        json: card.json,
        public_b58: card.dm_public_b58,
        pq_public_b64: card.pq_public_b64,
        nhid: card.nhid,
    })
}

/// Label, peer DM key and, for a signed card, its ML-KEM-768 key.
/// Raw 32-byte base58 keys stay plain DarkIRC contacts. `nighthawk://contact?` is refused.
pub(super) fn parse_contact_card_input(
    label: &str,
    public_b58_or_card: &str,
) -> Result<(String, String, Option<String>), String> {
    let raw = public_b58_or_card.trim();
    if let Some(card) = verify_signed_contact_card(raw) {
        let card = card?;
        let final_label = if label.trim().is_empty() {
            card.nick.unwrap_or_default()
        } else {
            label.trim().to_string()
        };
        return Ok((final_label, card.public_b58, card.pq_public_b64));
    }
    if raw.to_ascii_lowercase().starts_with("nighthawk://") {
        return Err(UNSIGNED_CONTACT_URI_ERROR.into());
    }
    Ok((label.to_string(), raw.to_string(), None))
}

#[tauri::command]
pub fn dm_contacts_upsert(
    label: String,
    public_b58: String,
) -> Result<Vec<crate::dm_store::DmContactStored>, String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    let _identity = crate::dm_store::ensure_identity(&wallet_pass).map_err(map_err)?;
    let (clean_label, clean_pk, pq_public_b64) = parse_contact_card_input(&label, &public_b58)?;
    let previous_label = crate::dm_store::load_contacts(&wallet_pass)
        .ok()
        .and_then(|list| {
            list.into_iter()
                .find(|c| c.public_b58 == clean_pk)
                .map(|c| c.label)
        });
    let contacts = crate::dm_store::upsert_contact(
        &wallet_pass,
        &clean_label,
        &clean_pk,
        pq_public_b64.as_deref(),
    )
    .map_err(map_err)?;
    if let Some(updated) = contacts.iter().find(|c| c.public_b58 == clean_pk)
        && let Some(old_label) = previous_label
        && old_label != updated.label
    {
        unregister_dm_contact(old_label);
    }
    sync_dm_contacts_to_ffi(&wallet_pass)?;
    Ok(contacts)
}

#[tauri::command]
pub fn dm_contacts_remove(id: String) -> Result<Vec<crate::dm_store::DmContactStored>, String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    let (contacts, removed) =
        crate::dm_store::remove_contact(&wallet_pass, &id).map_err(map_err)?;
    if let Some(c) = removed {
        unregister_dm_contact(c.label);
    }
    Ok(contacts)
}

#[tauri::command]
pub fn dm_contacts_clear_unread(
    public_b58: String,
) -> Result<Vec<crate::dm_store::DmContactStored>, String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    crate::dm_store::clear_unread(&wallet_pass, &public_b58).map_err(map_err)
}

#[tauri::command]
pub fn dm_contacts_bump_unread(
    public_b58: String,
) -> Result<Vec<crate::dm_store::DmContactStored>, String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    crate::dm_store::bump_unread(&wallet_pass, &public_b58).map_err(map_err)
}

pub(super) fn bs58_decode(s: &str) -> Result<Vec<u8>, String> {
    bs58::decode(s)
        .into_vec()
        .map_err(|e| format!("invalid base58: {e}"))
}

#[tauri::command]
pub fn address_book_list() -> Result<Vec<AddressBookEntry>, String> {
    address_book::list_entries().map_err(map_err)
}

#[tauri::command]
pub fn address_book_upsert(entry: AddressBookEntry) -> Result<Vec<AddressBookEntry>, String> {
    address_book::upsert_entry(entry).map_err(map_err)
}

#[tauri::command]
pub fn address_book_remove(id: String) -> Result<Vec<AddressBookEntry>, String> {
    address_book::remove_entry(&id).map_err(map_err)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WalletProfilesDto {
    pub active_id: String,
    pub wallets: Vec<wallets::WalletProfile>,
}

#[tauri::command]
pub fn wallets_list() -> Result<WalletProfilesDto, String> {
    let _ = wallets::bootstrap_from_prefs();
    let (active_id, wallets) = wallets::list_profiles().map_err(map_err)?;
    Ok(WalletProfilesDto { active_id, wallets })
}

#[tauri::command]
pub async fn wallets_create(
    state: State<'_, AppState>,
    label: String,
) -> Result<wallets::WalletProfile, String> {
    let _lifecycle = state.lifecycle_lock.lock().await;
    stop_miner_if_running(&state);
    tauri::async_runtime::spawn_blocking(stop_darkirc_if_active)
        .await
        .map_err(|e| format!("Chat stop interrupted: {e}"))?;
    close_wallet_and_clear_session(&state);
    // A new profile starts on its saved transport, never an earlier clearnet fallback.
    super::set_chat_session_direct(false);
    state
        .lifecycle_gen
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let profile = wallets::create_profile(label).map_err(map_err)?;
    let mut prefs = state.prefs.lock().clone();
    prefs.active_wallet_id = profile.id.clone();
    *state.prefs.lock() = prefs;
    Ok(profile)
}

#[tauri::command]
pub async fn wallets_switch(state: State<'_, AppState>, wallet_id: String) -> Result<(), String> {
    let _lifecycle = state.lifecycle_lock.lock().await;
    if !wallets::is_valid_wallet_id(&wallet_id) {
        return Err("Invalid wallet profile id".into());
    }
    let (_, profiles) = wallets::list_profiles().map_err(map_err)?;
    if !profiles.iter().any(|p| p.id == wallet_id) {
        return Err("Unknown wallet profile".into());
    }
    stop_miner_if_running(&state);
    tauri::async_runtime::spawn_blocking(stop_darkirc_if_active)
        .await
        .map_err(|e| format!("Chat stop interrupted: {e}"))?;
    close_wallet_and_clear_session(&state);
    // The next wallet's chat must try its saved transport again.
    super::set_chat_session_direct(false);
    state
        .lifecycle_gen
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    wallets::switch_profile(&wallet_id).map_err(map_err)?;
    let mut prefs = state.prefs.lock().clone();
    prefs.active_wallet_id = wallet_id;
    *state.prefs.lock() = prefs;
    Ok(())
}

#[tauri::command]
pub fn wallets_rename(
    wallet_id: String,
    label: String,
) -> Result<Vec<wallets::WalletProfile>, String> {
    wallets::rename_profile(&wallet_id, label).map_err(map_err)
}

#[tauri::command]
pub fn wallets_remove(wallet_id: String) -> Result<Vec<wallets::WalletProfile>, String> {
    wallets::remove_profile(&wallet_id).map_err(map_err)
}

#[tauri::command]
pub async fn chat_start(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let network = *state.network.lock();
    let prefs = state.prefs.lock().clone();
    ensure_dirs(network).map_err(map_err)?;
    let path = darkirc_path(network).to_string_lossy().to_string();
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        set_network_storage_dir(cache_path(network).to_string_lossy().to_string());
        let desired = transport_kind_for_prefs(&prefs);
        if prefs.disable_direct_connection && desired == TransportKind::Direct {
            return Err("Direct connections are disabled in Advanced settings".into());
        }
        if !transport_manager::session_direct() && !super::chat_session_direct() {
            let proxy_missing = match desired {
                TransportKind::Tor => !is_arti_running(),
                TransportKind::Nym => !is_nym_running(),
                TransportKind::Direct => false,
            };
            if transport_manager::effective_kind() != desired || proxy_missing {
                transport_manager::apply(desired, prefs.nym_socks_port, prefs.tor_socks_port)?;
            }
        }
        sync_dm_contacts_if_unlocked();
        spawn_resend_task(app.clone());
        let cb: Option<Box<dyn DarkircEventCallback>> = Some(Box::new(TauriChatCb { app }));
        let (transport, socks_port) = darkirc_transport_for_prefs(&prefs);
        start_darkirc(path, transport, socks_port, cb).map_err(ffi_err)
    })
    .await
    .map_err(|e| format!("Chat start interrupted: {e}"))?
}

/// Nym accepted the local proxy but never reached the darkirc seeds.
/// Restart this process's chat on direct without writing preferences.
#[tauri::command]
pub async fn chat_retry_direct(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let prefs = state.prefs.lock().clone();
    if prefs.disable_direct_connection || transport_manager::direct_disabled() {
        return Err("Direct connections are disabled in Advanced settings".into());
    }
    super::set_chat_session_direct(true);
    tauri::async_runtime::spawn_blocking(|| {
        super::stop_darkirc_if_active();
        // One quiet gap so Fjall releases the directory lock. Tight retries
        // open the same path again and stay locked.
        std::thread::sleep(std::time::Duration::from_secs(4));
    })
    .await
    .map_err(|e| format!("Chat stop interrupted: {e}"))?;
    chat_start(app, state).await
}

#[tauri::command]
pub async fn chat_stop() -> Result<(), String> {
    // A manual stop ends the clearnet fallback; the next Connect tries Nym/Tor again.
    super::set_chat_session_direct(false);
    tauri::async_runtime::spawn_blocking(|| stop_darkirc().map_err(ffi_err))
        .await
        .map_err(|e| format!("Chat stop interrupted: {e}"))?
}

/// True when this chat session runs on clearnet even though saved prefs pick Nym/Tor.
#[tauri::command]
pub fn chat_session_is_direct() -> bool {
    super::chat_session_direct() || transport_manager::session_direct()
}

#[tauri::command]
pub fn chat_status() -> String {
    // Prefer fine-grained connect/DAG-sync phase for the chat UI.
    // Falls back to coarse lifecycle if the phase helper is unavailable.
    let phase = darkirc_connection_phase();
    if phase.is_empty() {
        darkirc_status()
    } else {
        phase
    }
}

#[tauri::command]
pub fn get_chat_nick(state: State<'_, AppState>) -> String {
    state.prefs.lock().chat_nick.clone()
}

/// Sanitize a nickname to only contain safe characters: `[a-zA-Z0-9_]`.
/// Matches Android/iOS sanitization for cross-platform consistency.
pub(super) fn sanitize_nickname(raw: &str) -> Result<String, String> {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(24)
        .collect();
    if cleaned.is_empty() {
        return Err(
            "Nickname must contain at least one alphanumeric or underscore character".into(),
        );
    }
    Ok(cleaned)
}

#[tauri::command]
pub fn set_chat_nick(state: State<'_, AppState>, nickname: String) -> Result<(), String> {
    let sanitized = sanitize_nickname(nickname.trim())?;
    let mut prefs = state.prefs.lock();
    prefs.chat_nick = sanitized;
    save_prefs(&prefs).map_err(map_err)?;
    Ok(())
}

/// Send a chat line. Returns blackhawk's delivery id for a DM to a Nighthawk
/// contact (kept in the DM outbox until `chat://delivered`), otherwise `""`.
#[tauri::command]
pub async fn chat_send(
    state: State<'_, AppState>,
    channel: String,
    message: String,
) -> Result<String, String> {
    let nick = state.prefs.lock().chat_nick.clone();
    let body = message.trim();
    if body.starts_with('/') {
        let parts: Vec<&str> = body.splitn(2, ' ').collect();
        let cmd = parts[0].to_lowercase();
        let arg = parts.get(1).map(|s| s.trim()).unwrap_or("");
        match cmd.as_str() {
            "/nick" => {
                if !arg.is_empty() {
                    let sanitized = sanitize_nickname(arg)?;
                    let mut prefs = state.prefs.lock();
                    prefs.chat_nick = sanitized;
                    save_prefs(&prefs).map_err(map_err)?;
                    return Ok(String::new());
                }
                return Err("Invalid nickname. Usage: /nick <name> (1–24 alphanumeric/underscore characters)".into());
            }
            "/me" => {
                if !arg.is_empty() {
                    let action_msg = format!("* {} {}", nick, arg);
                    return tauri::async_runtime::spawn_blocking(move || {
                        send_and_keep(channel, nick, action_msg)
                    })
                    .await
                    .map_err(|e| format!("Chat send interrupted: {e}"))?;
                }
                return Err("Usage: /me <action>".into());
            }
            "/msg" => {
                let msg_parts: Vec<&str> = arg.splitn(2, ' ').collect();
                if msg_parts.len() == 2 {
                    let target = msg_parts[0].trim();
                    let text = msg_parts[1].trim();
                    let target = target.to_string();
                    let text = text.to_string();
                    return tauri::async_runtime::spawn_blocking(move || {
                        send_and_keep(target, nick, text)
                    })
                    .await
                    .map_err(|e| format!("Chat send interrupted: {e}"))?;
                }
                return Err("Usage: /msg <target> <message>".into());
            }
            "/clear" | "/join" | "/part" | "/leave" | "/help" => {
                return Ok(String::new());
            }
            _ => {
                return Err(format!(
                    "Unknown command '{}'. Type /help for DarkIRC commands.",
                    cmd
                ));
            }
        }
    }

    let body = body.to_string();
    tauri::async_runtime::spawn_blocking(move || send_and_keep(channel, nick, body))
        .await
        .map_err(|e| format!("Chat send interrupted: {e}"))?
}

/// Send, and keep a DM the contact will acknowledge in the sealed DM outbox.
fn send_and_keep(channel: String, nick: String, text: String) -> Result<String, String> {
    let delivery_id = send_chat_message(channel.clone(), nick, text.clone()).map_err(ffi_err)?;
    if !delivery_id.is_empty() {
        let pass = secure_store::load_wallet_pass().map_err(map_err)?;
        let first = dm_retry_delay_secs(0).unwrap_or(30);
        crate::dm_outbox::add(
            &pass,
            crate::dm_outbox::PendingDm {
                delivery_id: delivery_id.clone(),
                channel,
                text,
                attempts: 0,
                next_attempt_ms: now_ms().saturating_add(first.saturating_mul(1000)),
                failed: false,
            },
        )
        .map_err(map_err)?;
    }
    Ok(delivery_id)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// How often unacknowledged DMs are checked for a due resend.
const RESEND_TICK: Duration = Duration::from_secs(30);

static RESEND_TASK_STARTED: AtomicBool = AtomicBool::new(false);

/// Resend unacknowledged DMs on blackhawk's schedule for as long as the app runs.
fn spawn_resend_task(app: AppHandle) {
    if RESEND_TASK_STARTED.swap(true, Ordering::AcqRel) {
        return;
    }
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(RESEND_TICK);
            if darkirc_status() == "running" {
                resend_due(&app);
            }
        }
    });
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeliveryFailedDto {
    channel: String,
    message_id: String,
}

fn resend_due(app: &AppHandle) {
    let Ok(pass) = secure_store::load_wallet_pass() else {
        return;
    };
    let Ok(items) = crate::dm_outbox::load(&pass) else {
        return;
    };
    let nick = app
        .try_state::<AppState>()
        .map(|s| s.prefs.lock().chat_nick.clone())
        .unwrap_or_default();
    let now = now_ms();
    // One unreachable contact must not stall every other pending DM.
    crate::dm_outbox::resend_each_due(&items, now, |item| {
        resend_chat_message(
            item.channel.clone(),
            nick.clone(),
            item.text.clone(),
            item.delivery_id.clone(),
        )
        .map_err(ffi_err)?;
        let attempt = item.attempts + 1;
        let next = dm_retry_delay_secs(attempt);
        let _ = crate::dm_outbox::update(&pass, &item.delivery_id, |p| {
            p.attempts = attempt;
            match next {
                Some(secs) => p.next_attempt_ms = now.saturating_add(secs.saturating_mul(1000)),
                None => p.failed = true,
            }
        });
        if next.is_none() {
            let _ = app.emit(
                "chat://delivery_failed",
                DeliveryFailedDto {
                    channel: item.channel.clone(),
                    message_id: item.delivery_id.clone(),
                },
            );
        }
        Ok::<(), String>(())
    });
}
