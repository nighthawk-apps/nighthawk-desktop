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
    /// Which of its DM keys the NHID signed: it counts up when the contact changes keys.
    pub dm_epoch: u64,
    pub capabilities: Vec<String>,
    pub signature_verified: bool,
}

/// `None` when `raw` is not a signed card. Signed cards fail closed: a missing or
/// bad signature is an error, never a silently trusted `k=` key.
pub(super) fn verify_signed_contact_card(raw: &str) -> Option<Result<VerifiedContactCard, String>> {
    let t = raw.trim();
    if !(t.to_ascii_lowercase().starts_with("nighthawk://card") || t.starts_with('{')) {
        return None;
    }
    Some(accept_parsed_card(blackhawk::parse_contact_card(
        t.to_string(),
    )))
}

/// Accept a parse result only if the card's signature was verified.
pub(super) fn accept_parsed_card(
    parsed: Result<blackhawk::ParsedContactCard, DarkfiWalletNativeError>,
) -> Result<VerifiedContactCard, String> {
    match parsed {
        Ok(card) if card.signature_verified => match card.dm_public_b58 {
            Some(public_b58) => Ok(VerifiedContactCard {
                public_b58,
                nick: card.nick.filter(|n| !n.trim().is_empty()),
                pq_public_b64: card.pq_public_b64,
                nhid: card.nhid,
                dm_epoch: card.dm_epoch.unwrap_or(0),
                capabilities: card.capabilities,
                signature_verified: true,
            }),
            None => Err("This contact card has no chat key.".into()),
        },
        Ok(_) => Err("This contact card's signature could not be verified.".into()),
        Err(e) => Err(format!("Invalid contact card: {e}")),
    }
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

/// A verified signed card, or a raw 32-byte base58 key, which stays a plain DarkIRC contact.
/// `nighthawk://contact?` is refused.
pub(super) fn parse_contact_card_input(raw: &str) -> Result<VerifiedContactCard, String> {
    let raw = raw.trim();
    if let Some(card) = verify_signed_contact_card(raw) {
        return card;
    }
    if raw.to_ascii_lowercase().starts_with("nighthawk://") {
        return Err(UNSIGNED_CONTACT_URI_ERROR.into());
    }
    Ok(VerifiedContactCard {
        public_b58: raw.to_string(),
        nick: None,
        pq_public_b64: None,
        nhid: None,
        dm_epoch: 0,
        capabilities: Vec::new(),
        signature_verified: false,
    })
}

/// Save a contact and keep its messages with it. Returns the old name if it changed.
///
/// What waits for a contact whose key changed is dropped: it was written to the holder of the
/// old key.
pub(super) fn save_contact_and_thread(
    wallet_pass: &str,
    new: crate::dm_store::NewContact<'_>,
) -> Result<(Vec<crate::dm_store::DmContactStored>, Option<String>), String> {
    let (contacts, previous) = crate::dm_store::save_contact(wallet_pass, new).map_err(map_err)?;
    let Some(old) = previous else {
        return Ok((contacts, None));
    };
    let Some(updated) = contacts.iter().find(|c| c.id == old.id) else {
        return Ok((contacts, None));
    };
    if updated.public_b58 != old.public_b58 {
        crate::dm_outbox::remove_contact(wallet_pass, &old.label).map_err(map_err)?;
    }
    if updated.label == old.label {
        return Ok((contacts, None));
    }
    crate::dm_history::rename_thread(wallet_pass, &old.label, &updated.label).map_err(map_err)?;
    crate::dm_outbox::rename_contact(wallet_pass, &old.label, &updated.label).map_err(map_err)?;
    Ok((contacts, Some(old.label)))
}

/// Save a contact. An empty `label` keeps the name of a known contact.
#[tauri::command]
pub fn dm_contacts_upsert(
    label: String,
    public_b58: String,
) -> Result<Vec<crate::dm_store::DmContactStored>, String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    let _identity = crate::dm_store::ensure_identity(&wallet_pass).map_err(map_err)?;
    let card = parse_contact_card_input(&public_b58)?;
    let new = crate::dm_store::NewContact {
        label: &label,
        nick: card.nick.as_deref(),
        public_b58: &card.public_b58,
        pq_public_b64: card.pq_public_b64.as_deref(),
        nhid: card.nhid.as_deref(),
        dm_epoch: card.dm_epoch,
        signature_verified: card.signature_verified,
        capabilities: &card.capabilities,
    };
    let (contacts, renamed_from) = save_contact_and_thread(&wallet_pass, new)?;
    if let Some(old_label) = renamed_from {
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
        crate::dm_history::remove_thread(&wallet_pass, &c.label).map_err(map_err)?;
        crate::dm_outbox::remove_contact(&wallet_pass, &c.label).map_err(map_err)?;
        unregister_dm_contact(c.label);
    }
    Ok(contacts)
}

/// The private messages kept on this computer, oldest first.
#[tauri::command]
pub fn dm_history() -> Result<Vec<super::ChatMessageDto>, String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    crate::dm_history::load(&wallet_pass).map_err(map_err)
}

#[tauri::command]
pub fn dm_history_clear(contact: String) -> Result<(), String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    crate::dm_history::remove_thread(&wallet_pass, &contact).map_err(map_err)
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

pub(super) fn check_chat_start_transport(prefs: &Prefs) -> Result<TransportKind, String> {
    let desired = transport_kind_for_prefs(prefs);
    let direct_blocked = prefs.disable_direct_connection || transport_manager::direct_disabled();
    if direct_blocked
        && (desired == TransportKind::Direct
            || super::chat_session_direct()
            || transport_manager::session_direct())
    {
        super::set_chat_session_direct(false);
        return Err("Direct connections are disabled in Advanced settings".into());
    }
    Ok(desired)
}

fn launch_darkirc_for_app(
    app: AppHandle,
    network: Network,
    prefs: Prefs,
    path: String,
    desired: TransportKind,
) -> Result<(), String> {
    set_network_storage_dir(cache_path(network).to_string_lossy().to_string());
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
}

pub(super) async fn chat_start_locked_with<F>(state: &AppState, launch: F) -> Result<(), String>
where
    F: FnOnce(Network, Prefs, String, TransportKind) -> Result<(), String> + Send + 'static,
{
    let network = *state.network.lock();
    let prefs = state.prefs.lock().clone();
    let desired = check_chat_start_transport(&prefs)?;
    ensure_dirs(network).map_err(map_err)?;
    let path = darkirc_path(network).to_string_lossy().to_string();
    tauri::async_runtime::spawn_blocking(move || launch(network, prefs, path, desired))
        .await
        .map_err(|e| format!("Chat start interrupted: {e}"))?
}

pub(super) async fn chat_start_with<F>(state: &AppState, launch: F) -> Result<(), String>
where
    F: FnOnce(Network, Prefs, String, TransportKind) -> Result<(), String> + Send + 'static,
{
    let _lifecycle = state.lifecycle_lock.lock().await;
    // Connect uses the saved transport, not the clearnet that an earlier session fell back to.
    let was_direct = super::chat_session_direct();
    super::set_chat_session_direct(false);
    let started = chat_start_locked_with(state, launch).await;
    if started.is_err() && ensure_chat_direct_allowed(&state.prefs.lock()).is_ok() {
        // The earlier session may still run, and then it still runs on clearnet.
        super::set_chat_session_direct(was_direct);
    }
    started
}

#[tauri::command]
pub async fn chat_start(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    chat_start_with(state.inner(), move |network, prefs, path, desired| {
        launch_darkirc_for_app(app, network, prefs, path, desired)
    })
    .await
}

pub(super) fn ensure_chat_direct_allowed(prefs: &Prefs) -> Result<(), String> {
    if prefs.disable_direct_connection || transport_manager::direct_disabled() {
        super::set_chat_session_direct(false);
        return Err("Direct connections are disabled in Advanced settings".into());
    }
    Ok(())
}

pub(super) async fn chat_retry_direct_with<S, L>(
    state: &AppState,
    stop_before_retry: S,
    launch: L,
) -> Result<(), String>
where
    S: FnOnce() + Send + 'static,
    L: FnOnce(Network, Prefs, String, TransportKind) -> Result<(), String> + Send + 'static,
{
    let _lifecycle = state.lifecycle_lock.lock().await;
    {
        let prefs = state.prefs.lock();
        ensure_chat_direct_allowed(&prefs)?;
    }
    tauri::async_runtime::spawn_blocking(stop_before_retry)
        .await
        .map_err(|e| format!("Chat stop interrupted: {e}"))?;
    {
        let prefs = state.prefs.lock();
        ensure_chat_direct_allowed(&prefs)?;
    }
    super::set_chat_session_direct(true);
    if let Err(e) = chat_start_locked_with(state, launch).await {
        super::set_chat_session_direct(false);
        return Err(e);
    }
    Ok(())
}

/// Nym accepted the local proxy but never reached the darkirc seeds.
/// Restart this process's chat on direct without writing preferences.
#[tauri::command]
pub async fn chat_retry_direct(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    chat_retry_direct_with(
        state.inner(),
        || {
            super::stop_darkirc_if_active();
            // One quiet gap so Fjall releases the directory lock. Tight retries
            // open the same path again and stay locked.
            std::thread::sleep(std::time::Duration::from_secs(4));
        },
        move |network, prefs, path, desired| {
            launch_darkirc_for_app(app, network, prefs, path, desired)
        },
    )
    .await
}

pub(super) async fn chat_stop_with<F>(state: &AppState, stop_chat: F) -> Result<(), String>
where
    F: Fn() -> Result<(), String> + Send + Sync + 'static,
{
    // A manual stop ends the clearnet fallback and signals DarkIRC immediately
    // before waiting on lifecycle_lock (e.g., during a slow set_prefs wallet reopen).
    super::set_chat_session_direct(false);
    let stop_chat = Arc::new(stop_chat);
    let first_stop = Arc::clone(&stop_chat);
    let first_res = tauri::async_runtime::spawn_blocking(move || first_stop())
        .await
        .map_err(|e| format!("Chat stop interrupted: {e}"))?;
    // Acquire lifecycle_lock to serialize with any concurrent chat_start or
    // set_prefs restart and repeat cleanup cleanly.
    let _lifecycle = state.lifecycle_lock.lock().await;
    super::set_chat_session_direct(false);
    let second_res = tauri::async_runtime::spawn_blocking(move || stop_chat())
        .await
        .map_err(|e| format!("Chat stop interrupted: {e}"))?;
    first_res.and(second_res)
}

#[tauri::command]
pub async fn chat_stop(state: State<'_, AppState>) -> Result<(), String> {
    chat_stop_with(state.inner(), || stop_darkirc().map_err(ffi_err)).await
}

/// True when this chat session runs on clearnet even though saved prefs pick Nym/Tor.
#[tauri::command]
pub fn chat_session_is_direct() -> bool {
    !transport_manager::direct_disabled()
        && (super::chat_session_direct() || transport_manager::session_direct())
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

/// True for wallet-frame prefixes managed solely by `blackhawk`.
pub(super) fn is_reserved_wallet_frame(text: &str) -> bool {
    let trimmed = text.trim_start();
    trimmed.starts_with("NHCLUE1:") || trimmed.starts_with("NHPAY1:")
}

/// Look up a saved contact eligible for `NHCLUE1:` / `NHPAY1:` wallet frames
/// and return its canonical registered label.
pub(super) fn require_omr4_contact(wallet_pass: &str, contact: &str) -> Result<String, String> {
    let target = contact.trim();
    if target.is_empty() || target.starts_with('#') {
        return Err(
            "This contact does not have a verified Nighthawk UnifOMR v4 contact card.".into(),
        );
    }
    let contacts = crate::dm_store::load_contacts(wallet_pass).map_err(map_err)?;
    contacts
        .into_iter()
        .find(|c| c.label.trim().eq_ignore_ascii_case(target) && c.supports_wallet_frames())
        .map(|c| c.label)
        .ok_or_else(|| {
            "This contact does not have a verified Nighthawk UnifOMR v4 contact card.".into()
        })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentNoticeDto {
    pub is_outgoing: bool,
    /// Atomic units as decimal string to avoid IEEE-754 precision loss.
    pub value_atomic: String,
    pub token_id: String,
    pub token_label: Option<String>,
    pub recipient_address: String,
    /// Sender's unverified claim. Never show as verified.
    pub claimed_tx_hash: String,
    /// `"Sent" | "Pending" | "MaybeMissed" | "Verified" | "Expired"`
    pub status: String,
    /// Block height when `status == "Verified"`.
    pub verified_height: Option<u32>,
}

#[tauri::command]
pub async fn chat_share_clue_key(
    state: State<'_, AppState>,
    contact: String,
    payment_address: String,
) -> Result<bool, String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    let canonical = require_omr4_contact(&wallet_pass, &contact)?;
    with_wallet_blocking(&state, move |w| {
        w.share_clue_key(canonical, payment_address)
            .map_err(ffi_err)
    })
    .await
}

#[tauri::command]
pub async fn chat_send_payment_notice(
    state: State<'_, AppState>,
    contact: String,
    tx_hash: String,
) -> Result<(), String> {
    let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
    let canonical = require_omr4_contact(&wallet_pass, &contact)?;
    with_wallet_blocking(&state, move |w| {
        w.send_payment_notice(canonical, tx_hash).map_err(ffi_err)
    })
    .await
}

#[tauri::command]
pub async fn chat_payment_notice(
    state: State<'_, AppState>,
    message: String,
) -> Result<PaymentNoticeDto, String> {
    with_wallet_blocking(&state, move |w| {
        let n = w.payment_notice(message).map_err(ffi_err)?;
        Ok(PaymentNoticeDto {
            is_outgoing: n.is_outgoing,
            value_atomic: n.value_atomic.to_string(),
            token_id: n.token_id,
            token_label: n.token_label,
            recipient_address: n.recipient_address,
            claimed_tx_hash: n.claimed_tx_hash,
            status: format!("{:?}", n.status),
            verified_height: n.verified_height,
        })
    })
    .await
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
    if is_reserved_wallet_frame(body) {
        return Err("Reserved wallet frame prefix cannot be sent manually".into());
    }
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
                    if is_reserved_wallet_frame(text) {
                        return Err("Reserved wallet frame prefix cannot be sent manually".into());
                    }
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

/// True when `resend_chat_message` failed because the DarkIRC daemon or DAG
/// is not ready yet (a transient transport-down state that affects all pending
/// DMs, so individual retry budgets should not be consumed).
pub(super) fn is_resend_transport_down(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("daemon is not running")
        || lower.contains("dag is not synced")
        || lower.contains("not initialized")
        || lower.contains("not connected")
}

/// Advance a pending DM's retry schedule in the sealed outbox.
/// Returns `true` when the entry was still present, updated, and its retry
/// budget is exhausted (`failed = true`).
pub(super) fn advance_outbox_attempt(
    pass: &str,
    item: &crate::dm_outbox::PendingDm,
    now: u64,
) -> bool {
    let attempt = item.attempts.saturating_add(1);
    let next = dm_retry_delay_secs(attempt);
    let mut updated = false;
    match crate::dm_outbox::update(pass, &item.delivery_id, |p| {
        updated = true;
        p.attempts = attempt;
        match next {
            Some(secs) => p.next_attempt_ms = now.saturating_add(secs.saturating_mul(1000)),
            None => p.failed = true,
        }
    }) {
        Ok(()) => updated && next.is_none(),
        Err(e) => {
            tracing::warn!("dm outbox: failed to update {}: {e}", item.delivery_id);
            false
        }
    }
}

/// Process due pending DMs using `send` and notify `on_failed` when an entry
/// exhausts its retry schedule. Transport-down errors leave the schedule untouched;
/// per-item send errors advance backoff and eventually mark the entry `failed`.
pub(super) fn resend_due_with(
    pass: &str,
    now: u64,
    mut send: impl FnMut(&crate::dm_outbox::PendingDm) -> Result<(), String>,
    mut on_failed: impl FnMut(&crate::dm_outbox::PendingDm),
) {
    let items = match crate::dm_outbox::load(pass) {
        Ok(items) => items,
        Err(e) => {
            tracing::warn!("dm outbox: failed to load pending DMs: {e}");
            return;
        }
    };
    // One unreachable contact must not stall every other pending DM.
    crate::dm_outbox::resend_each_due(&items, now, |item| match send(item) {
        Ok(()) => {
            if advance_outbox_attempt(pass, item, now) {
                on_failed(item);
            }
            Ok(())
        }
        Err(err) => {
            if is_resend_transport_down(&err) {
                tracing::debug!("dm outbox: deferring resend while darkirc is unavailable: {err}");
            } else {
                tracing::warn!(
                    "dm outbox: per-item resend failed for {}: {err}",
                    item.delivery_id
                );
                if advance_outbox_attempt(pass, item, now) {
                    on_failed(item);
                }
            }
            Err(err)
        }
    });
}

fn resend_due(app: &AppHandle) {
    let Ok(pass) = secure_store::load_wallet_pass() else {
        return;
    };
    let nick = app
        .try_state::<AppState>()
        .map(|s| s.prefs.lock().chat_nick.clone())
        .unwrap_or_default();
    let now = now_ms();
    resend_due_with(
        &pass,
        now,
        |item| {
            resend_chat_message(
                item.channel.clone(),
                nick.clone(),
                item.text.clone(),
                item.delivery_id.clone(),
            )
            .map_err(ffi_err)
        },
        |item| {
            let _ = app.emit(
                "chat://delivery_failed",
                DeliveryFailedDto {
                    channel: item.channel.clone(),
                    message_id: item.delivery_id.clone(),
                },
            );
        },
    );
}
