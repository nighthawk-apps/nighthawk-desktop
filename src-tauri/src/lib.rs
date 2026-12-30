mod address_book;
mod commands;
mod dm_history;
mod dm_outbox;
mod dm_store;
mod keychain;
mod paths;
mod prefs;
mod secure_store;
mod state;
mod wallets;

use state::AppState;
use tauri::Manager;

/// End the app like Quit does when the system asks for it, so the miner does not run on alone.
#[cfg(unix)]
fn quit_on_signal(app: tauri::AppHandle) {
    use signal_hook::consts::{SIGHUP, SIGINT, SIGTERM};
    let Ok(mut signals) = signal_hook::iterator::Signals::new([SIGHUP, SIGINT, SIGTERM]) else {
        return;
    };
    std::thread::spawn(move || {
        let mut signals = signals.forever();
        if signals.next().is_some() {
            app.exit(0);
        }
        // Asked again: the window does not answer, so kill the miner without waiting on locks.
        if signals.next().is_some() {
            if let Some(state) = app.try_state::<AppState>() {
                commands::kill_miner_without_lock(&state);
            }
            std::process::exit(1);
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // A normal launch stays quiet. Stderr from a desktop app is collected by
    // the OS console. Set RUST_LOG to opt in while debugging.
    let default_filter = if cfg!(debug_assertions) {
        "info"
    } else {
        "off"
    };
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| default_filter.into()),
        )
        .try_init();

    let _ = wallets::bootstrap_from_prefs();
    let prefs = commands::initial_prefs();
    blackhawk::transport_manager::set_direct_disabled(prefs.disable_direct_connection);
    #[cfg(debug_assertions)]
    commands::maybe_e2e_restore_from_file();
    let state = AppState::new(prefs);

    std::thread::spawn(|| commands::end_leftover_miners(&paths::app_root()));

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            #[cfg(unix)]
            quit_on_signal(app.handle().clone());
            #[cfg(not(unix))]
            let _ = app;
            Ok(())
        })
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            commands::app_status,
            commands::get_prefs,
            commands::set_prefs,
            commands::set_unifomr_v4_enabled,
            commands::wallet_exists,
            commands::generate_mnemonic,
            commands::new_wallet_birthday,
            commands::create_wallet,
            commands::restore_wallet,
            commands::open_wallet,
            commands::recover_wallet,
            commands::wallet_balance,
            commands::wallet_address,
            commands::wallet_addresses,
            commands::generate_address,
            commands::wallet_refresh,
            commands::wallet_light_sync,
            commands::wallet_rescan,
            commands::wallet_list_txs,
            commands::estimate_fee,
            commands::send_drk,
            commands::list_token_balances,
            commands::token_generate,
            commands::token_mint,
            commands::token_freeze,
            commands::list_mint_authorities,
            commands::transaction_payment_memo,
            commands::transaction_recipient,
            commands::list_daos,
            commands::list_proposals,
            commands::dao_create,
            commands::dao_import,
            commands::dao_export_role,
            commands::dao_fund,
            commands::dao_treasury,
            commands::dao_propose_transfer,
            commands::dao_vote,
            commands::dao_exec_proposal,
            commands::arti_start,
            commands::arti_stop,
            commands::arti_status,
            commands::dm_generate_keypair,
            commands::dm_load_keypair,
            commands::dm_contacts_list,
            commands::dm_contacts_upsert,
            commands::dm_contacts_remove,
            commands::dm_contacts_clear_unread,
            commands::dm_contacts_bump_unread,
            commands::dm_history,
            commands::dm_history_clear,
            commands::address_book_list,
            commands::address_book_upsert,
            commands::address_book_remove,
            commands::wallets_list,
            commands::wallets_create,
            commands::wallets_switch,
            commands::wallets_rename,
            commands::wallets_remove,
            commands::chat_start,
            commands::chat_retry_direct,
            commands::chat_stop,
            commands::chat_session_is_direct,
            commands::dm_contact_card_verify,
            commands::dm_my_contact_card,
            commands::chat_status,
            commands::chat_send,
            commands::chat_share_clue_key,
            commands::chat_send_payment_notice,
            commands::chat_payment_notice,
            commands::get_chat_nick,
            commands::set_chat_nick,
            commands::mine_status,
            commands::mine_start,
            commands::mine_stop,
            commands::set_network,
            commands::backup_mnemonic,
            commands::wipe_wallet,
            commands::open_external_url,
            commands::clear_os_clipboard,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Nighthawk")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Kill any orphaned xmrig child process on app exit.
                let state: tauri::State<AppState> = app.state();
                let miner = state.miner.lock().take();
                if let Some(mut m) = miner {
                    let _ = m.child.kill();
                    let _ = m.child.wait();
                }
                blackhawk::transport_manager::set_allow_unauth_socks_for_miner(false);
            }
        });
}
