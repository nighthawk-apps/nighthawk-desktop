use super::*;

#[tauri::command]
pub fn wallet_exists() -> bool {
    secure_store::wallet_exists()
}

#[tauri::command]
pub fn generate_mnemonic() -> Vec<String> {
    generate_darkfi_mnemonic()
}

fn fresh_checkpoint_birthday(prefs: &Prefs, network: Network) -> Result<i64, String> {
    let (url, pin_hex) = if prefs.network != network {
        (
            network.default_lwd().to_string(),
            network.default_lwd_tls_pin().map(str::to_string),
        )
    } else {
        (
            prefs.lightwallet_url.clone(),
            prefs.lightwallet_tls_pin_sha256.clone(),
        )
    };
    let pin = match pin_hex.as_deref() {
        Some(s) if !s.trim().is_empty() => Some(decode_tls_pin_bytes(s)?),
        _ => None,
    };
    // Direct chain-tip reads resolve the hostname and refuse a blocked
    // answer, then keep the original URL so TLS SNI still uses that name.
    let dial_url = if !prefs.use_tor && !prefs.use_nym {
        pin_direct_lwd_url(&url)?
    } else {
        url.clone()
    };
    ensure_dirs(network).map_err(|e| e.to_string())?;
    let cache = cache_path(network).to_string_lossy().to_string();
    let tip = blackhawk::lightwallet_chain_tip(
        dial_url,
        pin,
        prefs.use_tor,
        prefs.tor_socks_port,
        prefs.use_nym,
        prefs.nym_socks_port,
        cache,
    )
    .map_err(|e| {
        format!("Could not read the chain tip: {e}. No wallet was created. Retry when lightwalletd is reachable.")
    })?;
    Ok(i64::from(blackhawk::checkpoint_birthday(tip)))
}

/// `lightwallet_chain_tip` blocks until Tor/Nym is up (minutes on a cold start),
/// so it must never run on the Tauri main thread or an async worker.
async fn fresh_checkpoint_birthday_off_thread(
    prefs: Prefs,
    network: Network,
) -> Result<i64, String> {
    tauri::async_runtime::spawn_blocking(move || fresh_checkpoint_birthday(&prefs, network))
        .await
        .map_err(|e| format!("chain tip task failed: {e}"))?
}

/// Apply create/restore wallet settings and refuse anything save-time
/// validation would reject, including an unpinned remote lightwalletd URL
/// and a birthday height below `-1`.
pub(super) fn apply_create_restore_prefs(
    prefs: &mut Prefs,
    network: Network,
    birthday_height: i64,
    lightwallet_url: Option<&str>,
) -> Result<(), String> {
    prefs.birthday_height = birthday_height;
    set_wallet_network(prefs, network, lightwallet_url)?;
    validate_prefs_for_save(prefs)?;
    validate_prefs_direct_hosts(prefs)?;
    Ok(())
}

/// Point `prefs` at the network of a new or restored wallet.
///
/// The server a person chose stays in place: these settings are shared by all
/// wallets of the app. Another network gets its own default server and pin, so
/// a mainnet wallet never starts on a testnet server.
pub(super) fn set_wallet_network(
    prefs: &mut Prefs,
    network: Network,
    lightwallet_url: Option<&str>,
) -> Result<(), String> {
    let network_changed = prefs.network != network;
    prefs.network = network;
    match lightwallet_url.map(str::trim) {
        Some(url) if !url.is_empty() => {
            validate_lwd_url(url)?;
            if prefs.lightwallet_url != url {
                prefs.lightwallet_tls_pin_sha256 = None;
            }
            prefs.lightwallet_url = url.to_string();
        }
        _ if network_changed || prefs.lightwallet_url.trim().is_empty() => {
            prefs.lightwallet_url = network.default_lwd().to_string();
            prefs.lightwallet_tls_pin_sha256 = network.default_lwd_tls_pin().map(str::to_string);
        }
        _ => {}
    }
    if network_changed || prefs.stratum_url.trim().is_empty() {
        prefs.stratum_url = network.default_stratum().to_string();
    }
    Ok(())
}

/// Chain-tip checkpoint for a new wallet. Fails instead of returning 0 when the tip cannot be read.
/// `async` so Tauri runs it off the main thread and the window stays responsive.
#[tauri::command]
pub async fn new_wallet_birthday(
    state: State<'_, AppState>,
    network: String,
) -> Result<i64, String> {
    let network: Network = network.parse()?;
    let prefs = state.prefs.lock().clone();
    fresh_checkpoint_birthday_off_thread(prefs, network).await
}

/// One-shot e2e helper: if `e2e_restore_mnemonic.txt` is in the app data dir and
/// no vault exists, create the vault from that phrase and delete the file.
/// Never logs the phrase. Debug-only — omitted from release binaries.
#[cfg(debug_assertions)]
pub(crate) fn maybe_e2e_restore_from_file() {
    let path = crate::paths::app_root().join("e2e_restore_mnemonic.txt");
    if !path.is_file() || secure_store::wallet_exists() {
        return;
    }
    let Ok(text) = std::fs::read_to_string(&path) else {
        return;
    };
    let _ = std::fs::remove_file(&path);
    let mnemonic: Vec<String> = text
        .split_whitespace()
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if !validate_darkfi_mnemonic(mnemonic.clone()) {
        tracing::error!("e2e restore file was present but the phrase is invalid");
        return;
    }
    let pass = secure_store::wallet_pass_for_mnemonic(&mnemonic);
    match secure_store::create_vault(&mnemonic, &pass, false) {
        Ok(()) => tracing::info!("e2e restore: vault created"),
        Err(e) => tracing::error!("e2e restore failed: {e}"),
    }
}

pub(super) async fn persist_and_open(
    app: &AppHandle,
    state: &AppState,
    mnemonic: Vec<String>,
    network: Network,
    birthday_height: i64,
    lightwallet_url: Option<String>,
) -> Result<(), String> {
    let _lifecycle = state.lifecycle_lock.lock().await;
    if !validate_darkfi_mnemonic(mnemonic.clone()) {
        return Err("Invalid mnemonic".into());
    }
    // Never replace or silently bypass an existing vault from create/restore.
    if secure_store::wallet_exists() {
        return Err("Wallet vault already exists — wipe or switch profile first.".into());
    }
    let overwrite = false;
    let mut prefs = state.prefs.lock().clone();
    apply_create_restore_prefs(
        &mut prefs,
        network,
        birthday_height,
        lightwallet_url.as_deref(),
    )?;
    let wallet_pass = secure_store::wallet_pass_for_mnemonic(&mnemonic);
    secure_store::create_vault(&mnemonic, &wallet_pass, overwrite).map_err(map_err)?;
    save_prefs(&prefs).map_err(map_err)?;
    *state.prefs.lock() = prefs.clone();
    *state.network.lock() = network;
    let _ = wallets::bootstrap_from_prefs();

    let cfg = build_bootstrap(mnemonic, network, wallet_pass, &prefs)?;
    let handle = match tauri::async_runtime::spawn_blocking(move || open_handle(cfg))
        .await
        .map_err(|e| format!("Wallet open interrupted: {e}"))?
    {
        Ok(h) => h,
        Err(e) => {
            secure_store::clear_session();
            return Err(e);
        }
    };
    attach_reorg_callback(app, &handle);
    *state.wallet.lock() = Some(handle);
    state
        .lifecycle_gen
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    sync_dm_contacts_if_unlocked();
    Ok(())
}

#[tauri::command]
pub async fn create_wallet(
    app: AppHandle,
    state: State<'_, AppState>,
    mnemonic: Vec<String>,
    network: String,
    birthday_height: i64,
    lightwallet_url: Option<String>,
) -> Result<(), String> {
    let network: Network = network.parse()?;
    let birthday_height = if birthday_height == 0 {
        let prefs = state.prefs.lock().clone();
        fresh_checkpoint_birthday_off_thread(prefs, network).await?
    } else {
        birthday_height
    };
    persist_and_open(
        &app,
        &state,
        mnemonic,
        network,
        birthday_height,
        lightwallet_url,
    )
    .await
}

#[tauri::command]
pub async fn restore_wallet(
    app: AppHandle,
    state: State<'_, AppState>,
    mnemonic: Vec<String>,
    network: String,
    birthday_height: i64,
    lightwallet_url: Option<String>,
) -> Result<(), String> {
    let network: Network = network.parse()?;
    persist_and_open(
        &app,
        &state,
        mnemonic,
        network,
        birthday_height,
        lightwallet_url,
    )
    .await
}

/// Open an existing vault (no PIN). Called automatically on app start.
/// A returned text is a warning to show: the wallet is open.
#[tauri::command]
pub async fn open_wallet(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let _lifecycle = state.lifecycle_lock.lock().await;
    open_existing_wallet_locked(&app, state.inner()).await
}

/// Open the wallet of this profile from its 22 words, after the system keychain
/// lost the key of the vault. Nothing changes unless the words open the wallet
/// database that is already here, or there is none and the key is gone for good.
#[tauri::command]
pub async fn recover_wallet(
    app: AppHandle,
    state: State<'_, AppState>,
    mnemonic: Vec<String>,
) -> Result<Option<String>, String> {
    let _lifecycle = state.lifecycle_lock.lock().await;
    let _ = wallets::bootstrap_from_prefs();
    if state.wallet.lock().is_some() {
        return Ok(None);
    }
    if !secure_store::wallet_exists() {
        return Err("No wallet on this device — create or restore first".into());
    }
    let mnemonic: Vec<String> = mnemonic.iter().map(|w| w.to_lowercase()).collect();
    if !validate_darkfi_mnemonic(mnemonic.clone()) {
        return Err("Invalid mnemonic".into());
    }
    let prefs = state.prefs.lock().clone();
    tauri::async_runtime::spawn_blocking(move || recover_vault_checked(&mnemonic, &prefs))
        .await
        .map_err(|e| format!("Recovery interrupted: {e}"))??;
    open_existing_wallet_locked(&app, state.inner()).await
}

pub(super) fn recover_vault_checked(mnemonic: &[String], prefs: &Prefs) -> Result<(), String> {
    let wallet_pass = secure_store::wallet_pass_for_mnemonic(mnemonic);
    let mut words_checked = false;
    for network in [Network::Testnet, Network::Mainnet] {
        if !wallet_db_path(network).exists() {
            continue;
        }
        // Only the database password is tested, so nothing may leave this computer.
        let prefs = Prefs {
            network,
            use_tor: false,
            use_nym: false,
            lightwallet_url: "http://127.0.0.1:9067".into(),
            lightwallet_tls_pin_sha256: None,
            ..prefs.clone()
        };
        let cfg = build_bootstrap(mnemonic.to_vec(), network, wallet_pass.clone(), &prefs)?;
        let handle = open_handle(cfg).map_err(|e| {
            if e.contains("Decryption failed") {
                "These words do not open the wallet on this device. Check them, and the order \
                 they are in."
                    .to_string()
            } else {
                e
            }
        })?;
        let _ = handle.close();
        words_checked = true;
    }
    // Without a database any 22 words would replace the vault. That is safe only
    // when nothing can open the old one any more.
    if !words_checked && !secure_store::vault_key_is_gone() {
        return Err(format!(
            "There is no wallet data on this device to check these words against, and the key of \
             the wallet may still be in the system keychain. {}",
            crate::keychain::unavailable_help()
        ));
    }
    secure_store::recover_vault(mnemonic, &wallet_pass).map_err(map_err)?;
    address_book::set_aside_if_key_is_lost();
    Ok(())
}

pub(super) async fn open_existing_wallet_locked(
    app: &AppHandle,
    state: &AppState,
) -> Result<Option<String>, String> {
    let _ = wallets::bootstrap_from_prefs();
    if state.wallet.lock().is_some() {
        return Ok(None);
    }
    let gen_before = state
        .lifecycle_gen
        .load(std::sync::atomic::Ordering::SeqCst);

    let (mnemonic, wallet_pass, warning) = tauri::async_runtime::spawn_blocking(move || {
        let warning = secure_store::unlock_session().map_err(map_err)?;
        let mnemonic = secure_store::load_mnemonic().map_err(map_err)?;
        let wallet_pass = secure_store::load_wallet_pass().map_err(map_err)?;
        Ok::<_, String>((mnemonic, wallet_pass, warning))
    })
    .await
    .map_err(|e| format!("Open interrupted: {e}"))??;

    let prefs = state.prefs.lock().clone();
    let network = prefs.network;
    let cfg = build_bootstrap(mnemonic, network, wallet_pass, &prefs)?;
    let handle = tauri::async_runtime::spawn_blocking(move || open_handle(cfg))
        .await
        .map_err(|e| format!("Wallet open interrupted: {e}"))??;
    if state
        .lifecycle_gen
        .load(std::sync::atomic::Ordering::SeqCst)
        != gen_before
    {
        let _ = handle.close();
        return Err("Wallet state changed while opening".into());
    }
    attach_reorg_callback(app, &handle);
    *state.wallet.lock() = Some(handle);
    sync_dm_contacts_if_unlocked();
    Ok(warning)
}

pub(super) fn wallet_arc(state: &AppState) -> Result<Arc<DarkfiWalletHandle>, String> {
    state
        .wallet
        .lock()
        .as_ref()
        .cloned()
        .ok_or_else(|| "Wallet locked".to_string())
}

pub(super) async fn with_wallet_blocking<T, F>(state: &AppState, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(Arc<DarkfiWalletHandle>) -> Result<T, String> + Send + 'static,
{
    let handle = wallet_arc(state)?;
    tauri::async_runtime::spawn_blocking(move || f(handle))
        .await
        .map_err(|e| format!("Wallet operation interrupted: {e}"))?
}

#[tauri::command]
pub async fn wallet_balance(state: State<'_, AppState>) -> Result<String, String> {
    with_wallet_blocking(&state, |w| {
        w.confirmed_balance_atomic()
            .map(|atomic| atomic.to_string())
            .map_err(ffi_err)
    })
    .await
}

#[tauri::command]
pub async fn wallet_address(state: State<'_, AppState>) -> Result<String, String> {
    with_wallet_blocking(&state, |w| w.primary_deposit_address().map_err(ffi_err)).await
}

#[tauri::command]
pub async fn wallet_addresses(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    with_wallet_blocking(&state, |w| w.list_addresses().map_err(ffi_err)).await
}

#[tauri::command]
pub async fn generate_address(state: State<'_, AppState>) -> Result<String, String> {
    with_wallet_blocking(&state, |w| w.generate_new_address().map_err(ffi_err)).await
}

#[tauri::command]
pub async fn wallet_refresh(state: State<'_, AppState>) -> Result<SyncSnapshotDto, String> {
    with_wallet_blocking(&state, |w| {
        w.sync_now();
        let s = w.sync_snapshot().map_err(ffi_err)?;
        Ok(SyncSnapshotDto {
            scanned_blocks: s.scanned_blocks,
            chain_tip: s.chain_tip,
        })
    })
    .await
}

#[tauri::command]
pub async fn wallet_light_sync(state: State<'_, AppState>) -> Result<LightSyncDto, String> {
    with_wallet_blocking(&state, |w| {
        let s = w.light_sync_snapshot();
        Ok(LightSyncDto {
            status: s.status,
            sync_type: s.sync_type,
            status_message: s.status_message,
            sync_type_message: s.sync_type_message,
            scanned_height: s.scanned_height,
            chain_tip: s.chain_tip,
            omr_available: s.omr_available,
            sync_method: format!("{:?}", s.sync_method),
            fallback_reason: format!("{:?}", s.fallback_reason),
            fallback_user_message: s.fallback_user_message,
            omr_overflow_height: s.omr_overflow_height,
            clue_key_status: format!("{:?}", s.clue_key_status),
            proto_version_mismatch: s.proto_version_mismatch,
        })
    })
    .await
}

#[tauri::command]
pub async fn wallet_rescan(state: State<'_, AppState>) -> Result<(), String> {
    with_wallet_blocking(&state, |w| {
        w.rescan();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn wallet_list_txs(state: State<'_, AppState>) -> Result<Vec<TxDto>, String> {
    with_wallet_blocking(&state, |w| {
        let list = w.list_transactions().map_err(ffi_err)?;
        Ok(list
            .into_iter()
            .map(|t| TxDto {
                tx_hash: t.tx_hash,
                height: t.block_height,
                timestamp: t.timestamp_unix.unwrap_or(0),
                status: t.status,
                summary: t.contract_summary,
                is_sent: t.is_sent,
                net_atomic: t.net_value_atomic.to_string(),
            })
            .collect())
    })
    .await
}

/// Spends need a Money tree that includes genesis and a cursor at the tip.
/// Notes can show up earlier; sending before that builds a proof against a short tree.
pub(super) fn spend_ready(status: &str, scanned: i64, tip: i64, proto_mismatch: bool) -> bool {
    if proto_mismatch || tip <= 0 || scanned < tip {
        return false;
    }
    status.eq_ignore_ascii_case("Synced")
}

pub(super) fn reject_until_spend_ready(w: &DarkfiWalletHandle) -> Result<(), String> {
    let s = w.light_sync_snapshot();
    if spend_ready(
        &s.status,
        s.scanned_height,
        s.chain_tip,
        s.proto_version_mismatch,
    ) {
        return Ok(());
    }
    Err("Your wallet is still catching up with the network. You can send again in a moment.".into())
}

#[tauri::command]
pub async fn estimate_fee(
    state: State<'_, AppState>,
    recipient: String,
    amount: String,
    memo: Option<String>,
    token_id: Option<String>,
) -> Result<i64, String> {
    // Validates inputs and returns the fixed SCHEDULE_TRANSFER_FEE_ATOMIC
    // schedule constant (5_420_000 atomic), not a darkfid gas measurement.
    with_wallet_blocking(&state, |w| {
        reject_until_spend_ready(&w)?;
        w.estimate_transfer_fee(recipient, amount, token_id, memo)
            .map_err(ffi_err)
    })
    .await
}

#[tauri::command]
pub async fn send_drk(
    state: State<'_, AppState>,
    recipient: String,
    amount: String,
    memo: Option<String>,
    token_id: Option<String>,
) -> Result<String, String> {
    with_wallet_blocking(&state, |w| {
        reject_until_spend_ready(&w)?;
        let bytes = w
            .build_transfer(recipient.clone(), amount, token_id, memo.clone())
            .map_err(ffi_err)?;
        w.broadcast_transfer(bytes, memo, Some(recipient))
            .map_err(ffi_err)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenBalanceDto {
    pub token_id: String,
    pub display_label: Option<String>,
    /// Decimal string so atomic units survive JSON numbers past 2^53.
    pub balance_atomic: String,
}

#[tauri::command]
pub async fn list_token_balances(
    state: State<'_, AppState>,
) -> Result<Vec<TokenBalanceDto>, String> {
    with_wallet_blocking(&state, |w| {
        let list = w.list_token_balances().map_err(ffi_err)?;
        Ok(list
            .into_iter()
            .map(|t| TokenBalanceDto {
                token_id: t.token_id,
                display_label: t.display_label,
                balance_atomic: t.balance_atomic.to_string(),
            })
            .collect())
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MintAuthorityDto {
    pub token_id: String,
    pub alias: Option<String>,
    pub frozen: bool,
}

#[tauri::command]
pub async fn token_generate(
    state: State<'_, AppState>,
    alias: Option<String>,
) -> Result<String, String> {
    with_wallet_blocking(&state, move |w| w.token_generate(alias).map_err(ffi_err)).await
}

#[tauri::command]
pub async fn token_mint(
    state: State<'_, AppState>,
    token_id: String,
    amount: String,
    recipient_address: String,
) -> Result<String, String> {
    with_wallet_blocking(&state, move |w| {
        reject_until_spend_ready(&w)?;
        w.token_mint(token_id, amount, recipient_address)
            .map_err(ffi_err)
    })
    .await
}

#[tauri::command]
pub async fn token_freeze(state: State<'_, AppState>, token_id: String) -> Result<String, String> {
    with_wallet_blocking(&state, move |w| {
        reject_until_spend_ready(&w)?;
        w.token_freeze(token_id).map_err(ffi_err)
    })
    .await
}

#[tauri::command]
pub async fn list_mint_authorities(
    state: State<'_, AppState>,
) -> Result<Vec<MintAuthorityDto>, String> {
    with_wallet_blocking(&state, |w| {
        let list = w.list_mint_authorities().map_err(ffi_err)?;
        Ok(list
            .into_iter()
            .map(|a| MintAuthorityDto {
                token_id: a.token_id,
                alias: a.alias,
                frozen: a.frozen,
            })
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn transaction_payment_memo(
    state: State<'_, AppState>,
    tx_hash: String,
) -> Result<Option<String>, String> {
    with_wallet_blocking(&state, |w| {
        w.transaction_payment_memo(tx_hash).map_err(ffi_err)
    })
    .await
}

#[tauri::command]
pub async fn transaction_recipient(
    state: State<'_, AppState>,
    tx_hash: String,
) -> Result<Option<String>, String> {
    with_wallet_blocking(&state, |w| {
        w.transaction_recipient(tx_hash).map_err(ffi_err)
    })
    .await
}
