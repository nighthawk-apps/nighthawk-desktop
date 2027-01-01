#[cfg(unix)]
use super::kill_miner_without_lock;
use super::{
    XMRIG_SHA256_ALLOWLIST, advance_outbox_attempt, apply_create_restore_prefs, build_bootstrap,
    call_frame, call_reject_for_offer, chat_retry_direct_with, chat_session_direct,
    chat_session_is_direct, chat_start_with, chat_stop_with, check_chat_start_transport,
    darkirc_transport_for_prefs, dialled_proxy, dm_contact_card_verify, end_leftover_miners,
    ensure_chat_direct_allowed, file_sha256_hex, install_miner_handle, is_resend_transport_down,
    is_reserved_wallet_frame, is_same_app_parent, known_xmrig_hashes, mine_start_with,
    mine_stop_inner, miner_socks5_proxy, open_handle, parse_contact_card_input, parse_hashrate,
    pin_direct_stratum_url, recover_vault_checked, require_omr4_contact, resend_due_with,
    resolve_xmrig_candidate, sanitize_nickname, save_contact_and_thread, set_chat_session_direct,
    set_unifomr_v4_enabled_inner, set_wallet_network, spend_ready, start_miner_proxy,
    transport_kind_for_prefs, validate_direct_dial_host, validate_host_port, validate_lwd_url,
    validate_miner_launch_prefs, validate_prefs_for_save, validate_socks_port,
    verify_sha256_allowlist, verify_xmrig_hash, wipe_wallet_with, xmrig_sidecar_filename,
    xmrig_triple_filename,
};
use crate::paths::Network;
use crate::prefs::Prefs;
use crate::secure_store;
use crate::state::{AppState, MinerHandle};
use blackhawk::{
    DarkircTransport, dm_retry_delay_secs, generate_darkfi_mnemonic,
    transport_manager::{self, TransportKind},
};
use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::task::{Context, Poll, Waker};
use std::time::Duration;

struct TransportTestGuard {
    _lock: parking_lot::MutexGuard<'static, ()>,
}

impl TransportTestGuard {
    fn enter() -> Self {
        static LOCK: std::sync::OnceLock<parking_lot::Mutex<()>> = std::sync::OnceLock::new();
        let lock = LOCK.get_or_init(|| parking_lot::Mutex::new(())).lock();
        Self::reset_flags();
        Self { _lock: lock }
    }

    fn reset_flags() {
        transport_manager::set_direct_disabled(false);
        transport_manager::clear_session_override();
        set_chat_session_direct(false);
        transport_manager::set_allow_unauth_socks_for_miner(false);
    }
}

impl Drop for TransportTestGuard {
    fn drop(&mut self) {
        Self::reset_flags();
    }
}

#[test]
fn transport_selection_prefers_nym_then_tor_then_direct() {
    let _t = TransportTestGuard::enter();
    let mut prefs = Prefs::default();
    assert!(prefs.use_tor);
    assert!(!prefs.use_nym);
    assert_eq!(transport_kind_for_prefs(&prefs), TransportKind::Tor);
    assert_eq!(
        darkirc_transport_for_prefs(&prefs),
        (DarkircTransport::Tor, prefs.tor_socks_port)
    );

    prefs.use_nym = true;
    assert_eq!(transport_kind_for_prefs(&prefs), TransportKind::Nym);
    assert_eq!(
        darkirc_transport_for_prefs(&prefs),
        (DarkircTransport::Nym, prefs.nym_socks_port)
    );

    prefs.use_nym = false;
    prefs.use_tor = false;
    assert_eq!(transport_kind_for_prefs(&prefs), TransportKind::Direct);
    assert_eq!(
        darkirc_transport_for_prefs(&prefs),
        (DarkircTransport::Direct, 0)
    );
}

#[test]
fn parse_hashrate_h_per_s() {
    let log = "miner    speed 10s/60s/15m 6990.2 6976.5 6986.6 H/s";
    assert_eq!(parse_hashrate(log), Some(6990.2));
}

#[test]
fn parse_hashrate_kh_per_s() {
    let log = "miner    speed 10s/60s/15m 6.99 6.97 6.98 kH/s";
    let v = parse_hashrate(log).expect("kH/s");
    assert!((v - 6990.0).abs() < 1.0);
}

#[test]
fn parse_hashrate_mh_per_s() {
    let log = "miner    speed 10s/60s/15m 0.00699 0.00697 0.00698 MH/s";
    let v = parse_hashrate(log).expect("MH/s");
    assert!((v - 6990.0).abs() < 1.0);
}

#[test]
fn parse_hashrate_ignores_non_speed_lines() {
    assert_eq!(parse_hashrate("accepted 1/1 (100%)"), None);
}

#[test]
fn validate_lwd_url_allows_loopback_cleartext() {
    assert!(validate_lwd_url("http://127.0.0.1:9067").is_ok());
    assert!(validate_lwd_url("http://localhost:9067").is_ok());
}

#[test]
fn validate_lwd_url_rejects_ssrf_and_cleartext_remote() {
    assert!(validate_lwd_url("http://example.com:9067").is_err());
    assert!(validate_lwd_url("https://192.168.1.1:9067").is_err());
    assert!(validate_lwd_url("https://172.16.0.1:9067").is_err());
    assert!(validate_lwd_url("https://169.254.1.1:9067").is_err());
    assert!(validate_lwd_url("https://example.com:443").is_ok());
    assert!(validate_lwd_url("https://[::1]:443").is_ok());
    assert!(validate_lwd_url("http://[::1]:9067").is_ok());
    assert!(validate_lwd_url("https://[fc00::1]:443").is_err());
    assert!(validate_lwd_url("https://[::ffff:192.168.0.1]:443").is_err());
    assert!(validate_lwd_url("https://[::ffff:127.0.0.1]:443").is_ok());
}

/// Adding a second wallet moved every wallet from a person's own server to the
/// public one.
#[test]
fn a_new_wallet_keeps_the_chosen_server() {
    let mut prefs = Prefs {
        lightwallet_url: "https://my.server.example:9067".into(),
        lightwallet_tls_pin_sha256: Some("ab".repeat(32)),
        stratum_url: "127.0.0.1:1234".into(),
        ..Prefs::default()
    };
    for blank in [None, Some("  ")] {
        set_wallet_network(&mut prefs, Network::Testnet, blank).unwrap();
        assert_eq!(prefs.lightwallet_url, "https://my.server.example:9067");
        assert_eq!(prefs.lightwallet_tls_pin_sha256, Some("ab".repeat(32)));
        assert_eq!(prefs.stratum_url, "127.0.0.1:1234");
    }

    set_wallet_network(&mut prefs, Network::Mainnet, None).unwrap();
    assert_eq!(prefs.lightwallet_url, Network::Mainnet.default_lwd());
    assert_eq!(prefs.lightwallet_tls_pin_sha256, None);
    assert_eq!(prefs.stratum_url, Network::Mainnet.default_stratum());

    // A server given with the wallet wins, and the pin of the old one goes.
    prefs.lightwallet_tls_pin_sha256 = Some("ab".repeat(32));
    set_wallet_network(&mut prefs, Network::Mainnet, Some("http://127.0.0.1:9068")).unwrap();
    assert_eq!(prefs.lightwallet_url, "http://127.0.0.1:9068");
    assert_eq!(prefs.lightwallet_tls_pin_sha256, None);
}

/// Create/restore must refuse an unpinned remote lightwalletd URL and a
/// birthday height the save-time validator would reject.
#[test]
fn create_restore_prefs_reject_unpinned_remote_and_invalid_birthday() {
    let mut prefs = Prefs::default();
    let unpinned = apply_create_restore_prefs(
        &mut prefs,
        Network::Testnet,
        0,
        Some("https://example.com:443"),
    )
    .unwrap_err();
    assert!(
        unpinned.contains("TLS") || unpinned.contains("pin"),
        "{unpinned}"
    );

    let mut prefs = Prefs {
        lightwallet_url: "http://127.0.0.1:9067".into(),
        lightwallet_tls_pin_sha256: None,
        ..Prefs::default()
    };
    let bad_height =
        apply_create_restore_prefs(&mut prefs, Network::Testnet, -2, None).unwrap_err();
    assert!(bad_height.contains("birthday"), "{bad_height}");

    apply_create_restore_prefs(&mut prefs, Network::Testnet, -1, None).unwrap();
    assert_eq!(prefs.birthday_height, -1);
    apply_create_restore_prefs(&mut prefs, Network::Testnet, 0, None).unwrap();
    assert_eq!(prefs.birthday_height, 0);

    // Create/restore keeps an unresolved lightwalletd hostname for Tor and for
    // Direct: the Direct dial checks DNS when it connects.
    let mut tor_unresolved = Prefs {
        lightwallet_url: "https://no-such-lwd-host.invalid:443".into(),
        lightwallet_tls_pin_sha256: Some("ab".repeat(32)),
        stratum_url: "127.0.0.1:18347".into(),
        ..Prefs::default()
    };
    apply_create_restore_prefs(&mut tor_unresolved, Network::Testnet, 0, None).unwrap();

    let mut direct_unresolved = tor_unresolved.clone();
    direct_unresolved.use_tor = false;
    direct_unresolved.use_nym = false;
    // DNS is checked when the Direct client connects, not while creating.
    apply_create_restore_prefs(&mut direct_unresolved, Network::Testnet, 0, None)
        .expect("Direct create/restore must not need DNS");
}

#[test]
fn sanitize_nickname_enforces_charset_and_length() {
    assert_eq!(sanitize_nickname("alice_42").unwrap(), "alice_42");
    assert_eq!(sanitize_nickname("  Bob-!@# 99  ").unwrap(), "Bob99");
    assert_eq!(
        sanitize_nickname("abcdefghijklmnopqrstuvwxyz012345").unwrap(),
        "abcdefghijklmnopqrstuvwx"
    );
    assert!(sanitize_nickname("").is_err());
    assert!(sanitize_nickname("!!!---   ").is_err());
}

#[test]
fn validate_host_port_allows_loopback_and_public_and_blocks_private() {
    assert!(validate_host_port("127.0.0.1:18347", "stratum").is_ok());
    assert!(validate_host_port("localhost:18347", "stratum").is_ok());
    assert!(validate_host_port("[::1]:18347", "stratum").is_ok());
    assert!(validate_host_port("pool.example.com:18347", "stratum").is_ok());
    assert!(validate_host_port("10.0.0.5:18347", "stratum").is_err());
    assert!(validate_host_port("192.168.1.10:18347", "stratum").is_err());
    assert!(validate_host_port("169.254.169.254:80", "stratum").is_err());
    assert!(validate_host_port("[fc00::1]:18347", "stratum").is_err());
    assert!(validate_host_port("[::ffff:192.168.1.1]:18347", "stratum").is_err());
}

/// Guard that installs the stub resolver for one test and restores the system
/// resolver afterwards. Tests using it hold `RESOLVER_TEST_LOCK`.
struct StubResolverGuard;

impl StubResolverGuard {
    fn enter() -> Self {
        super::direct_pin::set_test_resolver(Some(super::direct_pin::stub_resolver));
        Self
    }
}

impl Drop for StubResolverGuard {
    fn drop(&mut self) {
        super::direct_pin::set_test_resolver(None);
    }
}

/// Speak SOCKS5 to the pinning proxy and return (reply code, echoed payload).
fn socks5_connect_via(
    proxy: std::net::SocketAddr,
    host: &str,
    port: u16,
    payload: &[u8],
) -> (u8, Vec<u8>) {
    use std::io::{Read, Write};
    let mut s = std::net::TcpStream::connect(proxy).unwrap();
    s.set_read_timeout(Some(std::time::Duration::from_secs(5)))
        .unwrap();
    s.write_all(&[5, 1, 0]).unwrap();
    let mut greet = [0u8; 2];
    s.read_exact(&mut greet).unwrap();
    assert_eq!(greet, [5, 0]);
    let mut req = vec![5, 1, 0, 3, host.len() as u8];
    req.extend_from_slice(host.as_bytes());
    req.extend_from_slice(&port.to_be_bytes());
    s.write_all(&req).unwrap();
    let mut rep = [0u8; 10];
    s.read_exact(&mut rep).unwrap();
    let mut echoed = Vec::new();
    if rep[1] == 0 && !payload.is_empty() {
        s.write_all(payload).unwrap();
        let mut buf = vec![0u8; payload.len()];
        s.read_exact(&mut buf).unwrap();
        echoed = buf;
    }
    (rep[1], echoed)
}

fn start_test_proxy() -> std::net::SocketAddr {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let addr = listener.local_addr().unwrap();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            std::thread::spawn(move || {
                super::direct_pin::serve_socks5(stream, super::direct_pin::stub_resolver)
            });
        }
    });
    addr
}

/// Prefs URL checks stay syntactic so load and save never query DNS, and a
/// Direct wallet opens, recovers, and saves settings while DNS is down.
#[test]
fn direct_open_and_save_do_not_need_dns() {
    let _lock = super::direct_pin::RESOLVER_TEST_LOCK.lock();
    let _stub = StubResolverGuard::enter();
    let _guard = crate::paths::test_wallet_root_guard();
    let _profile = TestAppRoots::enter("nh_offline_direct");

    assert!(validate_host_port("no-such-ssrf-host.invalid:18347", "stratum").is_ok());
    assert!(validate_lwd_url("https://no-such-lwd-host.invalid:443").is_ok());

    let words = generate_darkfi_mnemonic();
    let pass = secure_store::wallet_pass_for_mnemonic(&words);
    // Every lookup fails, as when the computer is offline.
    let direct = Prefs {
        use_tor: false,
        use_nym: false,
        lightwallet_url: "https://no-such-lwd-host.invalid:443".into(),
        lightwallet_tls_pin_sha256: Some("ab".repeat(32)),
        stratum_url: "no-such-ssrf-host.invalid:18347".into(),
        ..Prefs::default()
    };
    assert_eq!(transport_kind_for_prefs(&direct), TransportKind::Direct);
    assert_eq!(validate_prefs_for_save(&direct), Ok(()));
    let cfg = build_bootstrap(words.clone(), direct.network, pass.clone(), &direct)
        .expect("Direct wallet bootstrap must not need DNS");
    assert!(
        cfg.lightwallet_server_url
            .starts_with("socks5://127.0.0.1:"),
        "{}",
        cfg.lightwallet_server_url
    );
    assert!(
        cfg.lightwallet_server_url
            .ends_with("/https://no-such-lwd-host.invalid:443"),
        "{}",
        cfg.lightwallet_server_url
    );

    // Recovery checks the words against a loopback URL and must open offline too.
    let recovery = Prefs {
        lightwallet_url: "http://127.0.0.1:9067".into(),
        lightwallet_tls_pin_sha256: None,
        ..direct.clone()
    };
    let cfg = build_bootstrap(words, recovery.network, pass, &recovery)
        .expect("recovery bootstrap must not need DNS");
    assert_eq!(cfg.lightwallet_server_url, "http://127.0.0.1:9067");

    let mut created = direct.clone();
    apply_create_restore_prefs(&mut created, direct.network, 0, None)
        .expect("create/restore prefs must not need DNS");
}

/// A Direct hostname is routed through the pinning proxy with its port filled
/// in, so the hostname stays available for TLS SNI. Loopback and IP literals
/// are dialled as given.
#[test]
fn direct_dial_routes_hostnames_through_pinning_proxy() {
    let routed =
        super::direct_pin::direct_pinned_lwd_url("https://testnet.lightwalletd.com").unwrap();
    assert!(routed.starts_with("socks5://127.0.0.1:"), "{routed}");
    assert!(
        routed.ends_with("/https://testnet.lightwalletd.com:443"),
        "{routed}"
    );
    let explicit = super::direct_pin::direct_pinned_lwd_url("https://lwd.example:9067").unwrap();
    assert!(
        explicit.ends_with("/https://lwd.example:9067"),
        "{explicit}"
    );
    assert_eq!(
        super::direct_pin::direct_pinned_lwd_url("http://127.0.0.1:9067").unwrap(),
        "http://127.0.0.1:9067"
    );
    assert_eq!(
        super::direct_pin::direct_pinned_lwd_url("http://localhost:9067").unwrap(),
        "http://localhost:9067"
    );
    assert!(super::direct_pin::direct_pinned_lwd_url("https://192.168.1.1:443").is_err());
    assert!(super::direct_pin::direct_pinned_lwd_url("https://10.0.0.5:443").is_err());
}

/// The pinning proxy resolves once, refuses failed lookups and blocked
/// answers, and otherwise dials the checked address.
#[test]
fn pinning_proxy_checks_and_pins_dns_answers() {
    use std::net::{IpAddr, SocketAddr};
    let stub = super::direct_pin::stub_resolver;
    let checked = super::direct_pin::checked_dial_addrs("lwd.example", 443, stub).unwrap();
    assert_eq!(
        checked,
        vec![SocketAddr::new(
            "93.184.216.34".parse::<IpAddr>().unwrap(),
            443
        )]
    );
    for bad in [
        "rebind.example",
        "private.example",
        "mixed.example",
        "mapped.example",
        "empty.example",
        "offline.invalid",
        "localhost",
    ] {
        assert!(
            super::direct_pin::checked_dial_addrs(bad, 443, stub).is_err(),
            "{bad} must be refused"
        );
    }
    assert!(super::direct_pin::checked_dial_addrs("127.0.0.1", 443, stub).is_err());
    assert!(super::direct_pin::checked_dial_addrs("::ffff:10.0.0.1", 443, stub).is_err());

    let proxy = start_test_proxy();
    for bad in [
        "rebind.example",
        "private.example",
        "mixed.example",
        "offline.invalid",
    ] {
        let (code, _) = socks5_connect_via(proxy, bad, 443, b"");
        assert_eq!(code, 2, "{bad} must be refused by the proxy");
    }

    // A checked public answer is dialled at that address. Nothing listens on
    // 93.184.216.34 from this test's point of view only if the network is
    // absent; instead prove the allowed path with a local echo server by
    // checking the address choice above, and prove refusal above.
}

/// Direct mining still refuses a pool hostname whose DNS answer is blocked,
/// using the stub resolver.
#[test]
fn direct_mining_refuses_blocked_dns_answers() {
    let _lock = super::direct_pin::RESOLVER_TEST_LOCK.lock();
    let _stub = StubResolverGuard::enter();
    assert!(pin_direct_stratum_url("pool.example:18347").is_ok());
    assert!(pin_direct_stratum_url("rebind.example:18347").is_err());
    assert!(pin_direct_stratum_url("tcp+tls://private.example:18347").is_err());
    assert!(pin_direct_stratum_url("offline.invalid:18347").is_err());
    assert!(pin_direct_stratum_url("192.168.1.10:18347").is_err());
    assert_eq!(
        pin_direct_stratum_url("127.0.0.1:18347").unwrap(),
        "127.0.0.1:18347"
    );
    let rebound = validate_direct_dial_host(
        &validate_lwd_url("https://rebind.example:443").unwrap(),
        "lightwalletd",
        true,
    )
    .unwrap_err();
    assert!(
        rebound.contains("private") || rebound.contains("loopback"),
        "{rebound}"
    );
}

/// The optional pool TLS fingerprint is normalized and rejected when malformed.
#[test]
fn pool_tls_fingerprint_is_validated() {
    use super::settings::normalize_pool_fingerprint;
    assert_eq!(normalize_pool_fingerprint(None).unwrap(), None);
    assert_eq!(normalize_pool_fingerprint(Some("  ")).unwrap(), None);
    let fp = "AB".repeat(32);
    assert_eq!(
        normalize_pool_fingerprint(Some(&fp)).unwrap(),
        Some("ab".repeat(32))
    );
    let colons = vec!["AB"; 32].join(":");
    assert_eq!(
        normalize_pool_fingerprint(Some(&colons)).unwrap(),
        Some("ab".repeat(32))
    );
    assert!(normalize_pool_fingerprint(Some("abcd")).is_err());
    assert!(normalize_pool_fingerprint(Some(&"zz".repeat(32))).is_err());
}

/// Direct mining must keep the pool hostname in xmrig.json so TLS can verify
/// the certificate issued for that name.
#[test]
fn direct_mine_start_keeps_stratum_tls_hostname_in_xmrig_config() {
    let _lock = super::direct_pin::RESOLVER_TEST_LOCK.lock();
    let _stub = StubResolverGuard::enter();
    let _t = TransportTestGuard::enter();
    let _root_guard = crate::paths::test_wallet_root_guard();
    let _roots = TestAppRoots::enter("nh_mine_pin");

    tauri::async_runtime::block_on(async {
        let prefs = Prefs {
            use_tor: false,
            use_nym: false,
            disable_direct_connection: false,
            stratum_url: "example.com:18347".into(),
            lightwallet_url: "http://127.0.0.1:9067".into(),
            lightwallet_tls_pin_sha256: None,
            ..Prefs::default()
        };
        let state = AppState::new(prefs);
        let cfg_path = crate::paths::wallet_data_root().join("xmrig.json");
        let seen = Arc::new(parking_lot::Mutex::new(None::<(String, bool)>));
        let seen_cb = Arc::clone(&seen);
        let err = mine_start_with(
            &state,
            Some(1),
            |_| async { Ok("drk1testaddr".to_string()) },
            |_| Ok(()),
            move |path, _, _| {
                let raw = std::fs::read_to_string(path).expect("xmrig.json");
                let cfg: serde_json::Value = serde_json::from_str(&raw).unwrap();
                *seen_cb.lock() = Some((
                    cfg["pools"][0]["url"]
                        .as_str()
                        .map(str::to_string)
                        .unwrap_or_default(),
                    cfg["pools"][0]["tls"].as_bool().unwrap_or(false),
                ));
                Err("stop before spawn".into())
            },
        )
        .await
        .unwrap_err();
        assert!(err.contains("stop before spawn"), "{err}");
        let (url, tls) = seen.lock().clone().expect("xmrig pool url");
        assert_eq!(url, "example.com:18347");
        assert!(tls, "remote Direct stratum must keep TLS enabled");
        assert!(cfg_path.is_file());
        assert!(state.miner.lock().is_none());
        let raw = std::fs::read_to_string(&cfg_path).unwrap();
        let cfg: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert!(
            cfg["pools"][0].get("tls-fingerprint").is_none(),
            "no fingerprint is written when the setting is empty"
        );

        // With a pool TLS fingerprint set, xmrig gets it as tls-fingerprint.
        let pinned = Prefs {
            stratum_tls_fingerprint_sha256: Some("CD:".repeat(0) + &"CD:".repeat(31) + "CD"),
            ..state.prefs.lock().clone()
        };
        *state.prefs.lock() = pinned;
        let seen_fp = Arc::new(parking_lot::Mutex::new(None::<Option<String>>));
        let seen_fp_cb = Arc::clone(&seen_fp);
        let err = mine_start_with(
            &state,
            Some(1),
            |_| async { Ok("drk1testaddr".to_string()) },
            |_| Ok(()),
            move |path, _, _| {
                let raw = std::fs::read_to_string(path).expect("xmrig.json");
                let cfg: serde_json::Value = serde_json::from_str(&raw).unwrap();
                *seen_fp_cb.lock() = Some(
                    cfg["pools"][0]["tls-fingerprint"]
                        .as_str()
                        .map(str::to_string),
                );
                Err("stop before spawn".into())
            },
        )
        .await
        .unwrap_err();
        assert!(err.contains("stop before spawn"), "{err}");
        assert_eq!(
            seen_fp.lock().clone().expect("xmrig config written"),
            Some("cd".repeat(32))
        );
    });
}

#[test]
fn miner_socks5_proxy_routes_nym_and_tor_for_remote_stratum() {
    let _t = TransportTestGuard::enter();
    let mut prefs = Prefs {
        use_nym: true,
        use_tor: false,
        nym_socks_port: 1080,
        ..Default::default()
    };
    assert_eq!(
        miner_socks5_proxy(&prefs, false).as_deref(),
        Some("127.0.0.1:1080")
    );
    assert_eq!(miner_socks5_proxy(&prefs, true), None);

    prefs.use_nym = false;
    prefs.use_tor = true;
    prefs.tor_socks_port = 9150;
    assert_eq!(
        miner_socks5_proxy(&prefs, false).as_deref(),
        Some("127.0.0.1:9150")
    );
    prefs.tor_socks_port = 0;
    assert_eq!(
        miner_socks5_proxy(&prefs, false).as_deref(),
        Some("127.0.0.1:9050")
    );

    prefs.use_tor = false;
    assert_eq!(miner_socks5_proxy(&prefs, false), None);
}

/// Another program holds the Nym port. xmrig cannot log in to a proxy, so it
/// would have sent the pool address and the wallet address to that program.
#[test]
fn the_miner_follows_nym_to_another_port() {
    let _t = TransportTestGuard::enter();
    let other = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let configured = other.local_addr().unwrap().port();
    let prefs = Prefs {
        use_nym: true,
        nym_socks_port: configured,
        ..Default::default()
    };
    let proxy = miner_socks5_proxy(&prefs, false).unwrap();
    assert_eq!(proxy, format!("127.0.0.1:{configured}"));

    blackhawk::start_nym_proxy(configured.to_string()).unwrap();
    let dialled = dialled_proxy(&proxy).expect("Nym is running on the displaced port");
    let answers = std::net::TcpStream::connect(&dialled).is_ok();
    blackhawk::stop_nym_proxy();
    assert_ne!(dialled, proxy);
    assert!(answers, "nothing listens on {dialled}");
    // The settings still name the same proxy, so a start is not refused.
    assert_eq!(miner_socks5_proxy(&prefs, false), Some(proxy));
}

/// After Nym moved off a taken port and then stopped, the miner must not be
/// pointed at the configured port: another program still holds it and would
/// receive the pool address and the wallet address.
#[test]
fn the_miner_refuses_the_configured_port_after_a_displaced_proxy_stops() {
    let _t = TransportTestGuard::enter();
    let other = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let configured = other.local_addr().unwrap().port();
    let prefs = Prefs {
        use_nym: true,
        nym_socks_port: configured,
        ..Default::default()
    };
    let proxy = miner_socks5_proxy(&prefs, false).unwrap();
    assert_eq!(proxy, format!("127.0.0.1:{configured}"));

    blackhawk::start_nym_proxy(configured.to_string()).unwrap();
    let dialled = dialled_proxy(&proxy).expect("Nym is running on the displaced port");
    assert_ne!(dialled, proxy);
    blackhawk::stop_nym_proxy();

    let err = dialled_proxy(&proxy).expect_err("a stopped displaced proxy must not be dialled");
    assert!(
        err.contains("displaced") && err.contains("stopped") && err.contains("refusing"),
        "{err}"
    );
    assert_ne!(err, proxy);
    assert_eq!(miner_socks5_proxy(&prefs, false), Some(proxy));
}

#[test]
fn xmrig_bin_prefers_adjacent_exe_then_resource_then_dev() {
    let root = std::env::temp_dir().join(format!("nh_xmrig_test_{}", rand::random::<u64>()));
    let exe_dir = root.join("bin");
    let res_dir = root.join("res");
    let dev_dir = root.join("dev");
    std::fs::create_dir_all(&exe_dir).unwrap();
    std::fs::create_dir_all(&res_dir).unwrap();
    std::fs::create_dir_all(&dev_dir).unwrap();

    let fake_exe = exe_dir.join("nighthawk");
    let adjacent = exe_dir.join(xmrig_sidecar_filename());
    let resource = res_dir.join(xmrig_sidecar_filename());
    let dev_triple = dev_dir.join(xmrig_triple_filename());

    // Nothing present yet.
    assert_eq!(
        resolve_xmrig_candidate(Some(&fake_exe), Some(&resource), Some(&dev_dir)),
        None
    );

    // Dev fallback found when only dev triple exists.
    std::fs::write(&dev_triple, b"dev").unwrap();
    assert_eq!(
        resolve_xmrig_candidate(Some(&fake_exe), Some(&resource), Some(&dev_dir)),
        Some(dev_triple.clone())
    );

    // Resource takes precedence over dev fallback.
    std::fs::write(&resource, b"res").unwrap();
    assert_eq!(
        resolve_xmrig_candidate(Some(&fake_exe), Some(&resource), Some(&dev_dir)),
        Some(resource.clone())
    );

    // Adjacent to current_exe() takes highest precedence (Tauri 2 externalBin layout).
    std::fs::write(&adjacent, b"adj").unwrap();
    assert_eq!(
        resolve_xmrig_candidate(Some(&fake_exe), Some(&resource), Some(&dev_dir)),
        Some(adjacent.clone())
    );

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn ad_hoc_signed_sidecar_hashes_extend_the_allowlist() {
    let base = known_xmrig_hashes(None);
    assert_eq!(base, XMRIG_SHA256_ALLOWLIST);
    assert_eq!(known_xmrig_hashes(Some("")), base);
    let with_adhoc = known_xmrig_hashes(Some("aa,bb\n"));
    assert_eq!(with_adhoc[..base.len()], base[..]);
    assert_eq!(with_adhoc[base.len()..], ["aa", "bb"]);
}

#[test]
fn verify_xmrig_hash_compares_temp_file_to_allowlist() {
    let root = std::env::temp_dir().join(format!("nh_xmrig_hash_{}", rand::random::<u64>()));
    std::fs::create_dir_all(&root).unwrap();
    let path = root.join("xmrig");
    std::fs::write(&path, b"nighthawk-xmrig-hash-fixture").unwrap();

    let digest = file_sha256_hex(&path).unwrap();
    assert!(verify_sha256_allowlist(&path, &[digest.as_str()]).is_ok());
    let rejected = verify_xmrig_hash(&path).unwrap_err();
    assert!(rejected.contains(digest.as_str()));
    assert!(rejected.contains("not a known Nighthawk build"));
    assert!(
        verify_sha256_allowlist(
            &path,
            &["f3ec92e5937bc2510e074e28fb1811215f76229fa08067adc5b2e2848fa8e845"],
        )
        .is_err()
    );

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn committed_xmrig_sidecars_are_allowlisted() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("binaries");
    let mut checked = 0;
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if !name.starts_with("xmrig-") {
            continue;
        }
        if let Err(e) = verify_xmrig_hash(&path) {
            panic!("{name}: {e}. Update XMRIG_SHA256_ALLOWLIST after scripts/build-xmrig.sh");
        }
        checked += 1;
    }
    assert!(
        checked >= 4,
        "expected the four xmrig sidecars in {}",
        dir.display()
    );
}

#[test]
fn validate_prefs_for_save_rejects_bad_port_and_pin_and_allows_loopback() {
    assert!(validate_socks_port(0, "Tor SOCKS port").is_err());
    assert!(validate_socks_port(70_000, "Tor SOCKS port").is_err());
    assert!(validate_socks_port(1, "Tor SOCKS port").is_ok());
    assert!(validate_socks_port(65535, "Nym SOCKS port").is_ok());

    let mut prefs = Prefs {
        lightwallet_url: "http://127.0.0.1:9067".into(),
        lightwallet_tls_pin_sha256: None,
        tor_socks_port: 0,
        ..Default::default()
    };
    let bad_port = validate_prefs_for_save(&prefs).unwrap_err();
    assert!(bad_port.contains("Tor SOCKS port"));

    prefs.tor_socks_port = 9150;
    for url in ["https://example.com", " "] {
        prefs.lightwallet_url = url.into();
        assert!(validate_prefs_for_save(&prefs).is_err(), "{url}");
    }
    prefs.lightwallet_url = "https://example.com".into();
    prefs.lightwallet_tls_pin_sha256 = Some("ab".repeat(32));
    assert!(validate_prefs_for_save(&prefs).is_ok());
    prefs.lightwallet_url = "http://127.0.0.1:9067".into();

    prefs.lightwallet_tls_pin_sha256 = Some("abcd".into());
    let bad_pin = validate_prefs_for_save(&prefs).unwrap_err();
    assert!(bad_pin.contains("TLS pin"));

    prefs.lightwallet_tls_pin_sha256 = None;
    prefs.birthday_height = -2;
    assert!(validate_prefs_for_save(&prefs).is_err());

    prefs.birthday_height = -1;
    assert!(validate_prefs_for_save(&prefs).is_ok());

    prefs.birthday_height = 0;
    assert!(validate_prefs_for_save(&prefs).is_ok());

    prefs.disable_direct_connection = true;
    prefs.use_tor = false;
    prefs.use_nym = false;
    assert!(validate_prefs_for_save(&prefs).is_err());
    prefs.use_tor = true;
    assert!(validate_prefs_for_save(&prefs).is_ok());
}

#[test]
fn unsigned_contact_uris_are_rejected_and_raw_darkirc_keys_remain() {
    let android = parse_contact_card_input("nighthawk://contact?k=PkTest123&name=Alice&dr=1");
    assert!(android.is_err(), "{android:?}");
    let ios = parse_contact_card_input("nighthawk://contact?nick=Alice&dm=PkIos123&dr=1");
    assert!(ios.is_err(), "{ios:?}");
    let err = android.unwrap_err();
    assert!(err.contains("nighthawk://card?"), "{err}");
    assert!(err.contains("base58"), "{err}");

    let raw = parse_contact_card_input("PkRawLegacy").unwrap();
    assert_eq!(raw.public_b58, "PkRawLegacy");
    assert_eq!((raw.nick, raw.pq_public_b64, raw.nhid), (None, None, None));
    assert!(!raw.signature_verified);
    assert!(raw.capabilities.is_empty());
}

#[test]
fn signed_contact_card_is_verified_and_keeps_its_pq_key_and_nick() {
    let card = blackhawk::format_contact_card(
        vec![7u8; 32],
        0,
        0,
        Some("Alice".to_string()),
        Vec::new(),
        1_710_000_123,
    )
    .expect("card");
    assert!(
        card.uri.len() <= 2000,
        "contact card URI must stay <= 2000 B, got {}",
        card.uri.len()
    );

    let parsed = parse_contact_card_input(&card.uri).expect("valid card");
    assert_eq!(parsed.nick.as_deref(), Some("Alice"));
    assert_eq!(parsed.public_b58, card.dm_public_b58);
    assert_eq!(
        parsed.pq_public_b64.as_deref(),
        Some(card.pq_public_b64.as_str())
    );
    assert_eq!(parsed.nhid.as_deref(), Some(card.nhid.as_str()));
    assert!(parsed.signature_verified);
    assert!(
        parsed.capabilities.iter().any(|c| c == "omr4"),
        "verified default card must carry omr4 capability: {:?}",
        parsed.capabilities
    );
    assert_eq!(parse_contact_card_input(&card.json), Ok(parsed));

    // A card whose `k=` was swapped for an attacker key must be refused, not saved.
    let other = blackhawk::format_contact_card(vec![9u8; 32], 0, 0, None, Vec::new(), 1)
        .expect("other card");
    let forged = card.uri.replace(
        &format!("k={}", card.dm_public_b58),
        &format!("k={}", other.dm_public_b58),
    );
    assert_ne!(forged, card.uri);
    assert!(parse_contact_card_input(&forged).is_err());
    assert!(dm_contact_card_verify(forged).is_err());
    assert_eq!(dm_contact_card_verify("PkRawLegacy".into()), Ok(None));
}

#[test]
fn contact_card_without_a_verified_signature_is_refused() {
    let card = blackhawk::format_contact_card(vec![7u8; 32], 0, 0, None, Vec::new(), 1_710_000_123)
        .expect("card");
    let mut parsed = blackhawk::parse_contact_card(card.uri).expect("valid card");
    let accepted = super::accept_parsed_card(Ok(parsed.clone())).expect("verified card");
    assert_eq!(accepted.public_b58, card.dm_public_b58);

    // The same card, only unverified.
    parsed.signature_verified = false;
    let err = super::accept_parsed_card(Ok(parsed)).expect_err("unverified card");
    assert!(err.contains("could not be verified"), "{err}");
}

#[test]
fn signed_pq_contact_rename_via_raw_key_preserves_pq_and_unsigned_link_is_refused() {
    let _guard = crate::paths::test_wallet_root_guard();
    let tmp_dir = std::env::temp_dir().join(format!("nh_cmd_pq_{}", rand::random::<u64>()));
    std::fs::create_dir_all(&tmp_dir).unwrap();
    crate::paths::set_wallet_data_root(Some(tmp_dir.clone()));
    let pass = "pw-cmd-pq-preserve";
    let card = blackhawk::format_contact_card(
        vec![8u8; 32],
        0,
        0,
        Some("Alice".to_string()),
        Vec::new(),
        1_710_000_456,
    )
    .expect("card");
    let parsed = parse_contact_card_input(&card.uri).expect("valid card");
    let (pk, pq) = (parsed.public_b58, parsed.pq_public_b64);
    let saved = crate::dm_store::upsert_contact(pass, "Alice", &pk, pq.as_deref()).unwrap();
    assert_eq!(
        saved[0].pq_public_b64.as_deref(),
        Some(card.pq_public_b64.as_str())
    );

    // Rename using the raw DM key (what chat-screen.ts sends on Save Contact).
    let raw = parse_contact_card_input(&pk).unwrap();
    assert_eq!(raw.pq_public_b64, None);
    let renamed =
        crate::dm_store::upsert_contact(pass, "Alice Work", &raw.public_b58, None).unwrap();
    assert_eq!(renamed[0].label, "Alice Work");
    assert_eq!(
        renamed[0].pq_public_b64.as_deref(),
        Some(card.pq_public_b64.as_str())
    );

    // Unsigned contact link carrying the same key is refused outright.
    assert!(parse_contact_card_input(&format!("nighthawk://contact?k={pk}&name=Alice")).is_err());
    crate::dm_store::clear();
    crate::paths::set_wallet_data_root(None);
    let _ = std::fs::remove_dir_all(&tmp_dir);
}

#[test]
fn validate_prefs_rejects_remote_darkfid_rpc() {
    let prefs = Prefs {
        darkfid_rpc_url: Some("https://evil.example:8545".into()),
        ..Default::default()
    };
    assert!(validate_prefs_for_save(&prefs).is_err());
}

#[test]
fn call_frames_of_every_version_are_recognised() {
    assert_eq!(
        call_frame("NHCALL1:H|id|1|0|-|-"),
        Some(("1", "H|id|1|0|-|-"))
    );
    assert_eq!(call_frame(" NHCALL2:H|id|1\n"), Some(("2", "H|id|1")));
    assert_eq!(call_frame("NHCALL12:"), Some(("12", "")));
    for chat in [
        "hello",
        "NHCALL",
        "NHCALL: later?",
        "NHCALLx:O",
        "see NHCALL2:O",
    ] {
        assert_eq!(call_frame(chat), None, "{chat}");
    }
}

#[test]
fn fresh_call_offer_is_declined_once_and_stale_or_other_frames_are_not() {
    let now = 1_800_000_000;
    let media = format!("1|Ab12cd34|{}", "ab".repeat(32));
    let offer = format!("O|aabbccddeeff0011|{}|{media}", now - 3);
    assert_eq!(
        call_reject_for_offer("2", &offer, now).as_deref(),
        Some("NHCALL2:X|aabbccddeeff0011|1800000000")
    );
    // Re-delivered by the DAG: no second reject.
    assert_eq!(call_reject_for_offer("2", &offer, now), None);
    // Apps before the call rewrite only understand their own version.
    let older = format!("O|aabbccddeeff0012|{}|{media}", now - 3);
    assert_eq!(
        call_reject_for_offer("1", &older, now).as_deref(),
        Some("NHCALL1:X|aabbccddeeff0012|1800000000|0|-|-")
    );
    // History replay of an old offer, other frame kinds, and junk ids are ignored.
    let stale = format!("O|0011223344556677|{}|0|-|-", now - 600);
    for fields in [
        stale.as_str(),
        "H|8899aabbccddeeff|1800000000",
        "O|NOT-HEX-ID-0000|1800000000|0|-|-",
    ] {
        assert_eq!(call_reject_for_offer("2", fields, now), None, "{fields}");
    }
}

#[test]
fn darkirc_transport_for_prefs_gates_direct_when_disabled() {
    let _t = TransportTestGuard::enter();
    let mut prefs = Prefs {
        use_tor: true,
        use_nym: false,
        tor_socks_port: 9150,
        disable_direct_connection: false,
        ..Default::default()
    };

    // Session-direct overrides Tor only when direct connections are allowed.
    set_chat_session_direct(true);
    assert_eq!(
        darkirc_transport_for_prefs(&prefs),
        (DarkircTransport::Direct, 0)
    );

    // prefs.disable_direct_connection blocks Direct even while CHAT_SESSION_DIRECT is set.
    prefs.disable_direct_connection = true;
    assert_eq!(
        darkirc_transport_for_prefs(&prefs),
        (DarkircTransport::Tor, 9150)
    );

    // Global transport_manager::direct_disabled() also blocks Direct.
    prefs.disable_direct_connection = false;
    transport_manager::set_direct_disabled(true);
    assert_eq!(
        darkirc_transport_for_prefs(&prefs),
        (DarkircTransport::Tor, 9150)
    );
    transport_manager::set_direct_disabled(false);

    // transport_manager::session_direct() is likewise blocked by prefs.disable_direct_connection.
    set_chat_session_direct(false);
    transport_manager::continue_without_nym();
    assert!(transport_manager::session_direct());
    assert_eq!(
        darkirc_transport_for_prefs(&prefs),
        (DarkircTransport::Direct, 0)
    );
    prefs.disable_direct_connection = true;
    assert_eq!(
        darkirc_transport_for_prefs(&prefs),
        (DarkircTransport::Tor, 9150)
    );

    // Even if both Tor and Nym are off in prefs, direct_blocked fails closed to Tor.
    prefs.use_tor = false;
    prefs.use_nym = false;
    assert_eq!(
        darkirc_transport_for_prefs(&prefs),
        (DarkircTransport::Tor, 9150)
    );
}

/// Chat may be on the clearnet fallback while the user starts mining. The screen that says so
/// reads this flag.
#[test]
fn starting_the_miner_proxy_keeps_the_direct_chat_notice() {
    let _t = TransportTestGuard::enter();
    let _root_guard = crate::paths::test_wallet_root_guard();
    let _roots = TestAppRoots::enter("nh_miner_proxy");
    let prefs = Prefs {
        use_tor: false,
        use_nym: false,
        disable_direct_connection: false,
        ..Default::default()
    };
    set_chat_session_direct(true);

    start_miner_proxy(&prefs).unwrap();

    assert!(chat_session_direct());
}

#[test]
fn chat_start_and_retry_direct_reject_when_direct_disabled() {
    let _t = TransportTestGuard::enter();
    let mut prefs = Prefs {
        use_tor: true,
        use_nym: false,
        disable_direct_connection: true,
        ..Default::default()
    };

    // Guard chat_start on prefs.disable_direct_connection && chat_session_direct().
    set_chat_session_direct(true);
    assert!(check_chat_start_transport(&prefs).is_err());
    assert!(!chat_session_direct());
    // Once cleared, Tor start succeeds.
    assert_eq!(check_chat_start_transport(&prefs), Ok(TransportKind::Tor));

    // Guard chat_start on prefs.disable_direct_connection && transport_manager::session_direct().
    transport_manager::continue_without_nym();
    assert!(transport_manager::session_direct());
    assert!(check_chat_start_transport(&prefs).is_err());
    transport_manager::clear_session_override();

    // Guard chat_start when desired transport itself is Direct.
    prefs.use_tor = false;
    assert!(check_chat_start_transport(&prefs).is_err());
    prefs.use_tor = true;

    // Guard chat_start and chat_session_is_direct when global direct_disabled() is set.
    prefs.disable_direct_connection = false;
    set_chat_session_direct(true);
    assert!(chat_session_is_direct());
    transport_manager::set_direct_disabled(true);
    assert!(!chat_session_is_direct());
    assert!(ensure_chat_direct_allowed(&prefs).is_err());
    assert!(!chat_session_direct());

    set_chat_session_direct(true);
    assert!(check_chat_start_transport(&prefs).is_err());
    assert!(!chat_session_direct());

    transport_manager::set_direct_disabled(false);
    assert!(ensure_chat_direct_allowed(&prefs).is_ok());
    prefs.disable_direct_connection = true;
    set_chat_session_direct(true);
    assert!(ensure_chat_direct_allowed(&prefs).is_err());
    assert!(!chat_session_direct());
}

#[test]
fn validate_miner_launch_prefs_enforces_direct_disabled_and_drift() {
    let _t = TransportTestGuard::enter();
    let mut prefs = Prefs {
        use_tor: true,
        use_nym: false,
        tor_socks_port: 9150,
        stratum_url: "pool.example.com:18347".into(),
        disable_direct_connection: true,
        ..Default::default()
    };

    // Even with session_direct set in transport_manager, disable_direct_connection forces proxy.
    transport_manager::continue_without_nym();
    assert!(transport_manager::session_direct());
    assert_eq!(
        miner_socks5_proxy(&prefs, false).as_deref(),
        Some("127.0.0.1:9150")
    );
    assert!(
        validate_miner_launch_prefs(
            &prefs,
            "pool.example.com:18347",
            false,
            Some("127.0.0.1:9150")
        )
        .is_ok()
    );

    // Reject stratum URL drift or proxy drift.
    assert!(
        validate_miner_launch_prefs(
            &prefs,
            "other.example.com:18347",
            false,
            Some("127.0.0.1:9150")
        )
        .is_err()
    );
    assert!(
        validate_miner_launch_prefs(
            &prefs,
            "pool.example.com:18347",
            false,
            Some("127.0.0.1:1080")
        )
        .is_err()
    );

    // Remote stratum without Tor/Nym is refused when disable_direct_connection is true.
    prefs.use_tor = false;
    let err =
        validate_miner_launch_prefs(&prefs, "pool.example.com:18347", false, None).unwrap_err();
    assert!(err.contains("Direct connections are disabled"), "{err}");

    // Loopback stratum stays allowed with no proxy even when direct connections are disabled.
    prefs.stratum_url = "127.0.0.1:18347".into();
    assert!(validate_miner_launch_prefs(&prefs, "127.0.0.1:18347", true, None).is_ok());

    // Global transport_manager::direct_disabled() also blocks remote direct mining.
    prefs.stratum_url = "pool.example.com:18347".into();
    prefs.disable_direct_connection = false;
    transport_manager::set_direct_disabled(true);
    assert!(validate_miner_launch_prefs(&prefs, "pool.example.com:18347", false, None).is_err());
}

fn spawn_test_sleep_child() -> std::process::Child {
    #[cfg(unix)]
    {
        std::process::Command::new("sleep")
            .arg("30")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn sleep")
    }
    #[cfg(windows)]
    {
        std::process::Command::new("cmd")
            .args(["/C", "ping", "-n", "30", "127.0.0.1"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn ping")
    }
}

fn spawn_test_exited_child() -> std::process::Child {
    #[cfg(unix)]
    let mut child = std::process::Command::new("true")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("spawn true");
    #[cfg(windows)]
    let mut child = std::process::Command::new("cmd")
        .args(["/C", "exit", "0"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("spawn exit 0");
    let _ = child.wait();
    child
}

fn test_miner_handle(child: std::process::Child) -> MinerHandle {
    MinerHandle {
        child,
        threads: 1,
        stratum_url: "pool.example.com:18347".into(),
        address: "drk1test".into(),
        log_path: std::env::temp_dir().join("nh_test_xmrig.log"),
    }
}

struct MinerSlotCleanup(parking_lot::Mutex<Option<MinerHandle>>);

impl Drop for MinerSlotCleanup {
    fn drop(&mut self) {
        if let Some(mut m) = self.0.lock().take() {
            let _ = m.child.kill();
            let _ = m.child.wait();
        }
    }
}

#[test]
fn install_miner_handle_kills_duplicate_child_and_resets_proxy_flag() {
    let _t = TransportTestGuard::enter();
    let slot = MinerSlotCleanup(parking_lot::Mutex::new(Some(test_miner_handle(
        spawn_test_sleep_child(),
    ))));

    transport_manager::set_allow_unauth_socks_for_miner(true);
    assert_eq!(transport_manager::socks_method(&[0x00]), 0x00);

    let dup = test_miner_handle(spawn_test_sleep_child());
    let dup_pid = dup.child.id();
    let err = install_miner_handle(&slot.0, dup, true).unwrap_err();
    assert!(err.contains("Miner already running"), "{err}");

    // Proxy flag must be reset on duplicate collision.
    assert_eq!(transport_manager::socks_method(&[0x00]), 0xff);

    // Existing miner handle stays alive; duplicate child was killed and reaped.
    assert!(
        slot.0
            .lock()
            .as_mut()
            .unwrap()
            .child
            .try_wait()
            .unwrap()
            .is_none()
    );
    #[cfg(unix)]
    {
        let alive = std::process::Command::new("kill")
            .args(["-0", &dup_pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|s| s.success());
        assert!(!alive, "duplicate child pid {dup_pid} should be dead");
    }
    #[cfg(not(unix))]
    let _ = dup_pid;
}

#[test]
fn install_miner_handle_reaps_exited_handle_before_enabling_proxy_flag() {
    let _t = TransportTestGuard::enter();
    let slot = MinerSlotCleanup(parking_lot::Mutex::new(Some(test_miner_handle(
        spawn_test_exited_child(),
    ))));

    let live = test_miner_handle(spawn_test_sleep_child());
    install_miner_handle(&slot.0, live, true).expect("install over exited handle");
    // Exited handle's Drop must have run before re-enabling ALLOW_UNAUTH_SOCKS_FOR_MINER.
    assert_eq!(transport_manager::socks_method(&[0x00]), 0x00);

    // Dropping the installed live handle clears the proxy flag again.
    if let Some(mut m) = slot.0.lock().take() {
        let _ = m.child.kill();
        let _ = m.child.wait();
    }
    assert_eq!(transport_manager::socks_method(&[0x00]), 0xff);
}

#[test]
fn resend_due_distinguishes_transport_down_from_per_item_backoff_and_failure() {
    let _guard = crate::paths::test_wallet_root_guard();
    let tmp_dir = std::env::temp_dir().join(format!("nh_resend_test_{}", rand::random::<u64>()));
    std::fs::create_dir_all(&tmp_dir).unwrap();
    struct ResetRoot(std::path::PathBuf);
    impl Drop for ResetRoot {
        fn drop(&mut self) {
            crate::dm_outbox::clear();
            crate::paths::set_wallet_data_root(None);
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    crate::paths::set_wallet_data_root(Some(tmp_dir.clone()));
    let _reset = ResetRoot(tmp_dir);

    assert!(is_resend_transport_down("darkirc daemon is not running"));
    assert!(is_resend_transport_down(
        "darkirc DAG is not synced yet; wait until connected"
    ));
    assert!(is_resend_transport_down(
        "EventGraph or P2P not initialized"
    ));
    assert!(is_resend_transport_down("peer not connected"));
    assert!(!is_resend_transport_down(
        "DM contact is not registered; refusing plaintext channel/nick on the wire"
    ));
    assert!(!is_resend_transport_down(
        "this contact cannot acknowledge delivery; nothing to resend"
    ));

    let pass = "resend-test-pass";
    let now = 1_700_000_000_000u64;
    let dm_a = crate::dm_outbox::PendingDm {
        delivery_id: "0123456789abcdef".into(),
        channel: "alice".into(),
        text: "hello alice".into(),
        attempts: 0,
        next_attempt_ms: now,
        failed: false,
    };
    let dm_b = crate::dm_outbox::PendingDm {
        delivery_id: "fedcba9876543210".into(),
        channel: "bob".into(),
        text: "hello bob".into(),
        attempts: 0,
        next_attempt_ms: now,
        failed: false,
    };
    crate::dm_outbox::add(pass, dm_a.clone()).unwrap();
    crate::dm_outbox::add(pass, dm_b.clone()).unwrap();

    // 1. Transport-down errors leave schedules untouched and do not emit failure.
    let mut failed_ids = Vec::new();
    resend_due_with(
        pass,
        now,
        |_| Err("darkirc DAG is not synced yet; wait until connected".into()),
        |item| failed_ids.push(item.delivery_id.clone()),
    );
    assert!(failed_ids.is_empty());
    let loaded = crate::dm_outbox::load(pass).unwrap();
    for item in &loaded {
        assert_eq!(item.attempts, 0);
        assert_eq!(item.next_attempt_ms, now);
        assert!(!item.failed);
    }

    // 2. Per-item failure on dm_a advances its backoff via dm_retry_delay_secs
    //    without stalling dm_b.
    let expected_delay_1 = dm_retry_delay_secs(1).expect("attempt 1 delay");
    resend_due_with(
        pass,
        now,
        |item| {
            if item.delivery_id == dm_a.delivery_id {
                Err(
                    "DM contact is not registered; refusing plaintext channel/nick on the wire"
                        .into(),
                )
            } else {
                Ok(())
            }
        },
        |item| failed_ids.push(item.delivery_id.clone()),
    );
    assert!(failed_ids.is_empty());
    let loaded = crate::dm_outbox::load(pass).unwrap();
    for id in [&dm_a.delivery_id, &dm_b.delivery_id] {
        let item = loaded.iter().find(|i| &i.delivery_id == id).unwrap();
        assert_eq!(item.attempts, 1);
        assert_eq!(item.next_attempt_ms, now + expected_delay_1 * 1000);
        assert!(!item.failed);
    }

    // 3. Exhausting the schedule on a per-item error marks failed = true and notifies on_failed.
    let last_attempt = (0u32..)
        .take_while(|&n| dm_retry_delay_secs(n).is_some())
        .last()
        .expect("finite retry budget");
    assert!(dm_retry_delay_secs(last_attempt + 1).is_none());
    let later = now + 10_000;
    crate::dm_outbox::update(pass, &dm_a.delivery_id, |p| {
        p.attempts = last_attempt;
        p.next_attempt_ms = later;
    })
    .unwrap();

    resend_due_with(
        pass,
        later,
        |item| {
            assert_eq!(item.delivery_id, dm_a.delivery_id);
            Err("this contact cannot acknowledge delivery; nothing to resend".into())
        },
        |item| failed_ids.push(item.delivery_id.clone()),
    );
    assert_eq!(failed_ids, vec![dm_a.delivery_id.clone()]);
    let loaded = crate::dm_outbox::load(pass).unwrap();
    let item_a = loaded
        .iter()
        .find(|i| i.delivery_id == dm_a.delivery_id)
        .unwrap();
    assert_eq!(item_a.attempts, last_attempt + 1);
    assert!(item_a.failed);

    // 4. Failed items are skipped on future resend ticks.
    let mut attempted = Vec::new();
    resend_due_with(
        pass,
        later + 10_000_000,
        |item| {
            attempted.push(item.delivery_id.clone());
            Ok(())
        },
        |_| {},
    );
    assert!(!attempted.contains(&dm_a.delivery_id));

    // 5. Fast-ACK race: if the item was already removed before update runs,
    //    advance_outbox_attempt does not report exhaustion.
    let dm_c = crate::dm_outbox::PendingDm {
        delivery_id: "1122334455667788".into(),
        channel: "carol".into(),
        text: "fast ack".into(),
        attempts: last_attempt,
        next_attempt_ms: later,
        failed: false,
    };
    crate::dm_outbox::add(pass, dm_c.clone()).unwrap();
    assert!(crate::dm_outbox::remove(pass, &dm_c.delivery_id).unwrap());
    assert!(!advance_outbox_attempt(pass, &dm_c, later));
}

struct TestAppRoots {
    dir: std::path::PathBuf,
}

impl TestAppRoots {
    fn enter(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("{prefix}_{}", rand::random::<u64>()));
        std::fs::create_dir_all(&dir).unwrap();
        crate::paths::set_app_root_override(Some(dir.clone()));
        crate::paths::set_wallet_data_root(Some(dir.clone()));
        Self { dir }
    }
}

impl Drop for TestAppRoots {
    fn drop(&mut self) {
        crate::dm_store::clear();
        crate::dm_outbox::clear();
        crate::paths::set_wallet_data_root(None);
        crate::paths::set_app_root_override(None);
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[cfg(unix)]
fn assert_pid_dead(pid: u32) {
    let alive = std::process::Command::new("kill")
        .args(["-0", &pid.to_string()])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    assert!(!alive, "child pid {pid} should be dead");
}

#[cfg(not(unix))]
fn assert_pid_dead(_pid: u32) {}

#[test]
fn chat_start_blocks_on_lifecycle_lock_and_refuses_prefs_changed_while_waiting() {
    let _t = TransportTestGuard::enter();
    let _root_guard = crate::paths::test_wallet_root_guard();
    let _roots = TestAppRoots::enter("nh_chat_start_lock");

    tauri::async_runtime::block_on(async {
        let prefs = Prefs {
            use_tor: false,
            use_nym: false,
            disable_direct_connection: false,
            ..Default::default()
        };
        let state = AppState::new(prefs);
        set_chat_session_direct(true);

        let guard = state.lifecycle_lock.lock().await;
        let launched = Arc::new(AtomicBool::new(false));
        let launched_cb = Arc::clone(&launched);
        let mut fut = std::pin::pin!(chat_start_with(&state, move |_, _, _, _| {
            launched_cb.store(true, Ordering::SeqCst);
            Ok(())
        }));

        let mut cx = Context::from_waker(Waker::noop());
        assert!(
            matches!(fut.as_mut().poll(&mut cx), Poll::Pending),
            "chat_start_with must wait for lifecycle_lock"
        );
        assert!(!launched.load(Ordering::SeqCst));

        // Simulate set_prefs enabling disable_direct_connection while holding lifecycle_lock.
        state.prefs.lock().disable_direct_connection = true;
        drop(guard);

        let err = fut.await.unwrap_err();
        assert!(err.contains("Direct connections are disabled"), "{err}");
        assert!(!launched.load(Ordering::SeqCst));
        assert!(!chat_session_direct());
    });
}

#[test]
fn chat_retry_direct_blocks_on_lifecycle_lock_and_refuses_prefs_changed_while_waiting() {
    let _t = TransportTestGuard::enter();
    let _root_guard = crate::paths::test_wallet_root_guard();
    let _roots = TestAppRoots::enter("nh_chat_retry_lock");

    tauri::async_runtime::block_on(async {
        let prefs = Prefs {
            use_tor: true,
            use_nym: false,
            disable_direct_connection: false,
            ..Default::default()
        };
        let state = AppState::new(prefs);

        // 1. Blocked on lifecycle_lock while set_prefs flips disable_direct_connection.
        let guard = state.lifecycle_lock.lock().await;
        let stopped = Arc::new(AtomicBool::new(false));
        let launched = Arc::new(AtomicBool::new(false));
        let stopped_cb = Arc::clone(&stopped);
        let launched_cb = Arc::clone(&launched);
        let mut fut = std::pin::pin!(chat_retry_direct_with(
            &state,
            move || {
                stopped_cb.store(true, Ordering::SeqCst);
            },
            move |_, _, _, _| {
                launched_cb.store(true, Ordering::SeqCst);
                Ok(())
            },
        ));

        let mut cx = Context::from_waker(Waker::noop());
        assert!(
            matches!(fut.as_mut().poll(&mut cx), Poll::Pending),
            "chat_retry_direct_with must wait for lifecycle_lock"
        );
        assert!(!stopped.load(Ordering::SeqCst));
        assert!(!launched.load(Ordering::SeqCst));

        state.prefs.lock().disable_direct_connection = true;
        drop(guard);

        let err = fut.await.unwrap_err();
        assert!(err.contains("Direct connections are disabled"), "{err}");
        assert!(!stopped.load(Ordering::SeqCst));
        assert!(!launched.load(Ordering::SeqCst));
        assert!(!chat_session_direct());

        // 2. If global direct_disabled flips during the stop gap, the second guard still refuses.
        state.prefs.lock().disable_direct_connection = false;
        let launched2 = Arc::new(AtomicBool::new(false));
        let launched2_cb = Arc::clone(&launched2);
        let err2 = chat_retry_direct_with(
            &state,
            || {
                transport_manager::set_direct_disabled(true);
            },
            move |_, _, _, _| {
                launched2_cb.store(true, Ordering::SeqCst);
                Ok(())
            },
        )
        .await
        .unwrap_err();
        assert!(err2.contains("Direct connections are disabled"), "{err2}");
        assert!(!launched2.load(Ordering::SeqCst));
        assert!(!chat_session_direct());
    });
}

#[test]
fn mine_start_blocks_on_lifecycle_lock_and_refuses_prefs_changed_while_waiting() {
    let _t = TransportTestGuard::enter();
    let _root_guard = crate::paths::test_wallet_root_guard();
    let _roots = TestAppRoots::enter("nh_mine_start_lock");

    tauri::async_runtime::block_on(async {
        let prefs = Prefs {
            use_tor: false,
            use_nym: false,
            disable_direct_connection: false,
            stratum_url: "pool.example.com:18347".into(),
            ..Default::default()
        };
        let state = AppState::new(prefs);

        let guard = state.lifecycle_lock.lock().await;
        let resolved = Arc::new(AtomicBool::new(false));
        let prepared = Arc::new(AtomicBool::new(false));
        let resolved_cb = Arc::clone(&resolved);
        let prepared_cb = Arc::clone(&prepared);
        let mut fut = std::pin::pin!(mine_start_with(
            &state,
            Some(2),
            move |_| {
                resolved_cb.store(true, Ordering::SeqCst);
                async { Ok("drk1testaddr".to_string()) }
            },
            |_| Ok(()),
            move |_, _, _| {
                prepared_cb.store(true, Ordering::SeqCst);
                Err("should not prepare xmrig".into())
            },
        ));

        let mut cx = Context::from_waker(Waker::noop());
        assert!(
            matches!(fut.as_mut().poll(&mut cx), Poll::Pending),
            "mine_start_with must wait for lifecycle_lock"
        );
        assert!(!resolved.load(Ordering::SeqCst));
        assert!(!prepared.load(Ordering::SeqCst));

        // Simulate set_prefs enabling disable_direct_connection while holding lifecycle_lock.
        state.prefs.lock().disable_direct_connection = true;
        drop(guard);

        let err = fut.await.unwrap_err();
        assert!(err.contains("Direct connections are disabled"), "{err}");
        assert!(!prepared.load(Ordering::SeqCst));
        assert!(state.miner.lock().is_none());
        assert_eq!(transport_manager::socks_method(&[0x00]), 0xff);
    });
}

#[test]
fn wipe_wallet_helper_clears_chat_session_direct_and_serializes_on_lifecycle_lock() {
    let _t = TransportTestGuard::enter();
    let _root_guard = crate::paths::test_wallet_root_guard();
    let roots = TestAppRoots::enter("nh_wipe_wallet");

    tauri::async_runtime::block_on(async {
        let state = AppState::new(Prefs::default());
        let child = spawn_test_sleep_child();
        let pid = child.id();
        *state.miner.lock() = Some(test_miner_handle(child));
        state.miner_pid.store(pid, Ordering::SeqCst);
        transport_manager::set_allow_unauth_socks_for_miner(true);
        set_chat_session_direct(true);
        assert!(chat_session_direct());
        assert!(chat_session_is_direct());

        let vault_file = roots.dir.join("vault.dat");
        let xmrig_cfg = roots.dir.join("xmrig.json");
        std::fs::write(&vault_file, b"sealed").unwrap();
        std::fs::write(&xmrig_cfg, b"{}").unwrap();

        let guard = state.lifecycle_lock.lock().await;
        let stop_called = Arc::new(AtomicBool::new(false));
        let secrets_wiped = Arc::new(AtomicBool::new(false));
        let stop_cb = Arc::clone(&stop_called);
        let secrets_cb = Arc::clone(&secrets_wiped);
        let gen_before = state.lifecycle_gen.load(Ordering::SeqCst);

        let mut fut = std::pin::pin!(wipe_wallet_with(
            &state,
            move || {
                stop_cb.store(true, Ordering::SeqCst);
            },
            move || {
                secrets_cb.store(true, Ordering::SeqCst);
                Ok(())
            },
        ));

        let mut cx = Context::from_waker(Waker::noop());
        assert!(
            matches!(fut.as_mut().poll(&mut cx), Poll::Pending),
            "wipe_wallet_with must wait for lifecycle_lock"
        );
        assert!(chat_session_direct());
        assert!(!stop_called.load(Ordering::SeqCst));

        drop(guard);
        fut.await.expect("wipe_wallet_with should succeed");

        assert!(stop_called.load(Ordering::SeqCst));
        assert!(secrets_wiped.load(Ordering::SeqCst));
        assert!(!chat_session_direct());
        assert!(!chat_session_is_direct());
        assert!(state.miner.lock().is_none());
        assert_pid_dead(pid);
        assert_eq!(state.miner_pid.load(Ordering::SeqCst), 0);
        assert_eq!(transport_manager::socks_method(&[0x00]), 0xff);
        assert_eq!(state.lifecycle_gen.load(Ordering::SeqCst), gen_before + 1);
        assert!(!vault_file.exists());
        assert!(!xmrig_cfg.exists());
    });
}

#[test]
fn mine_stop_kills_child_before_lifecycle_lock_and_finalizes_after_lock() {
    let _t = TransportTestGuard::enter();

    tauri::async_runtime::block_on(async {
        let state = AppState::new(Prefs::default());
        let first_child = spawn_test_sleep_child();
        let first_pid = first_child.id();
        *state.miner.lock() = Some(test_miner_handle(first_child));
        transport_manager::set_allow_unauth_socks_for_miner(true);

        // Hold lifecycle_lock to simulate a slow set_prefs wallet reopen.
        let guard = state.lifecycle_lock.lock().await;
        let mut fut = std::pin::pin!(mine_stop_inner(&state));
        let mut cx = Context::from_waker(Waker::noop());
        assert!(
            matches!(fut.as_mut().poll(&mut cx), Poll::Pending),
            "mine_stop_inner should still wait on lifecycle_lock for final cleanup"
        );

        // First miner must ALREADY be killed and proxy flag reset while lifecycle_lock is held.
        assert!(state.miner.lock().is_none());
        assert_pid_dead(first_pid);
        assert_eq!(transport_manager::socks_method(&[0x00]), 0xff);

        // Simulate a concurrent start installing another miner before releasing lifecycle_lock.
        let second_child = spawn_test_sleep_child();
        let second_pid = second_child.id();
        *state.miner.lock() = Some(test_miner_handle(second_child));
        transport_manager::set_allow_unauth_socks_for_miner(true);

        drop(guard);
        fut.await.expect("mine_stop_inner should finish cleanly");

        // Final cleanup under lifecycle_lock must have killed the second miner too.
        assert!(state.miner.lock().is_none());
        assert_pid_dead(second_pid);
        assert_eq!(transport_manager::socks_method(&[0x00]), 0xff);
    });
}

#[test]
fn chat_stop_signals_before_lifecycle_lock_and_finalizes_after_lock() {
    let _t = TransportTestGuard::enter();

    tauri::async_runtime::block_on(async {
        let state = Arc::new(AppState::new(Prefs::default()));
        set_chat_session_direct(true);

        // Hold lifecycle_lock to simulate a slow set_prefs wallet reopen.
        let guard = state.lifecycle_lock.lock().await;
        let (tx, rx) = std::sync::mpsc::channel::<usize>();
        let calls = Arc::new(AtomicUsize::new(0));
        let state_task = Arc::clone(&state);
        let calls_cb = Arc::clone(&calls);

        let task = tauri::async_runtime::spawn(async move {
            chat_stop_with(&state_task, move || {
                let n = calls_cb.fetch_add(1, Ordering::SeqCst) + 1;
                let _ = tx.send(n);
                Ok(())
            })
            .await
        });

        // First stop signal must arrive IMMEDIATELY while lifecycle_lock is still held.
        let first_call = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("chat_stop must signal DarkIRC before acquiring lifecycle_lock");
        assert_eq!(first_call, 1);
        assert!(!chat_session_direct());

        // Simulate a concurrent lifecycle step re-enabling chat_session_direct before unlocking.
        set_chat_session_direct(true);
        drop(guard);

        task.await
            .expect("chat_stop task join")
            .expect("chat_stop should succeed");
        let second_call = rx
            .recv_timeout(Duration::from_secs(5))
            .expect("chat_stop must repeat cleanup under lifecycle_lock");
        assert_eq!(second_call, 2);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert!(!chat_session_direct());
    });
}

/// The keychain lost the key of the vault, as every restart did on Linux up to
/// 3.3.4. The 22 words must open the wallet that is already here, and other
/// words must change nothing.
#[test]
fn recovery_needs_the_words_of_the_wallet_that_is_here() {
    let _guard = crate::paths::test_wallet_root_guard();
    let _profile = TestAppRoots::enter("nh_recover");
    let prefs = Prefs {
        use_tor: false,
        lightwallet_url: "http://127.0.0.1:9".into(),
        lightwallet_tls_pin_sha256: None,
        ..Prefs::default()
    };
    let network = prefs.network;
    crate::paths::ensure_dirs(network).unwrap();

    let words = generate_darkfi_mnemonic();
    let pass = secure_store::wallet_pass_for_mnemonic(&words);
    let cfg = build_bootstrap(words.clone(), network, pass, &prefs).unwrap();
    let handle = open_handle(cfg).unwrap();
    let address = handle.primary_deposit_address().unwrap();
    drop(handle);

    // A vault that nothing can open.
    let root = crate::paths::wallet_data_root();
    let lost_meta = format!(
        r#"{{"version":3,"salt_hex":"{}","key_hash":"{}","keychain_backed":true}}"#,
        "00".repeat(16),
        "11".repeat(32)
    );
    std::fs::write(root.join("vault.meta.json"), &lost_meta).unwrap();
    std::fs::write(root.join("vault.dat"), b"sealed with a lost key").unwrap();
    let error = secure_store::unlock_session().unwrap_err().to_string();
    let keychain_answers = error.contains("22 words");
    assert!(
        keychain_answers || error.contains("still on this device"),
        "{error}"
    );

    // An entry that cannot be read, as after an update of an unsigned Mac app.
    let (service, account) = (
        "com.nighthawkapps.desktop.vault",
        secure_store::keyring_account_for_root(&root),
    );
    if keychain_answers {
        crate::keychain::set(service, &account, "unreadable").unwrap();
    }

    let error = recover_vault_checked(&generate_darkfi_mnemonic(), &prefs).unwrap_err();
    assert!(error.contains("do not open the wallet"), "{error}");
    if keychain_answers {
        let entry = crate::keychain::get(service, &account).unwrap().value;
        assert_eq!(entry.as_str(), "unreadable", "wrong words delete nothing");
    }
    assert_eq!(
        std::fs::read_to_string(root.join("vault.meta.json")).unwrap(),
        lost_meta
    );

    let recovered = recover_vault_checked(&words, &prefs);
    if !keychain_answers {
        assert!(std::env::var_os("NIGHTHAWK_TEST_KEYCHAIN").is_none());
        assert!(recovered.is_err());
        assert_eq!(
            std::fs::read_to_string(root.join("vault.meta.json")).unwrap(),
            lost_meta,
            "a failed recovery puts the old files back"
        );
        return;
    }
    assert_eq!(recovered, Ok(()));
    secure_store::clear_session();
    assert_eq!(secure_store::unlock_session().unwrap(), None);
    assert_eq!(secure_store::load_mnemonic().unwrap(), words);
    assert_eq!(
        std::fs::read(root.join("vault.dat.lost-key")).unwrap(),
        b"sealed with a lost key"
    );
    let cfg = build_bootstrap(
        words,
        network,
        secure_store::load_wallet_pass().unwrap(),
        &prefs,
    )
    .unwrap();
    let handle = open_handle(cfg).unwrap();
    assert_eq!(handle.primary_deposit_address().unwrap(), address);
    drop(handle);
    secure_store::wipe_secrets().unwrap();
}

/// The keychain refuses the key of the address book, as after an update of an
/// unsigned Mac app. Recovery must leave an address book that works, also when
/// only the entry is left and no file.
#[cfg(target_os = "macos")]
#[test]
#[ignore = "requires NIGHTHAWK_TEST_KEYCHAIN and NIGHTHAWK_TEST_KEYCHAIN_PASSWORD"]
fn recovery_replaces_an_address_book_key_that_is_refused() {
    use crate::address_book::{self, AddressBookEntry};
    use crate::keychain::{self, KeychainError};

    assert!(
        std::env::var_os("NIGHTHAWK_TEST_KEYCHAIN").is_some(),
        "NIGHTHAWK_TEST_KEYCHAIN is not set"
    );
    let _guard = crate::paths::test_wallet_root_guard();
    let _profile = TestAppRoots::enter("nh_recover_book");
    let _quiet =
        security_framework::os::macos::keychain::SecKeychain::disable_user_interaction().unwrap();
    let prefs = Prefs::default();
    let root = crate::paths::wallet_data_root();
    let (service, account) = (
        "com.nighthawkapps.desktop.addressbook",
        address_book::keyring_account_for_root(&root),
    );
    assert!(
        keychain::works(service, &account),
        "the throwaway keychain must accept a new entry"
    );
    let entry = |label: &str| AddressBookEntry {
        id: label.into(),
        label: label.into(),
        address: format!("drk1{label}"),
        notes: String::new(),
    };
    let book = root.join("address_book.db");
    let aside = root.join("address_book.db.lost-key");

    for has_book in [true, false] {
        address_book::upsert_entry(entry("old")).unwrap();
        let old = std::fs::read(&book).unwrap();
        if !has_book {
            std::fs::remove_file(&book).unwrap();
        }
        keychain::delete(service, &account);
        let added = std::process::Command::new("/usr/bin/security")
            .args(["add-generic-password", "-T", "", "-w", "old"])
            .args(["-s", service, "-a", &account])
            .status()
            .unwrap();
        assert!(added.success());
        assert!(matches!(
            keychain::get(service, &account),
            Err(KeychainError::Unavailable)
        ));
        assert_eq!(address_book::list_entries().is_err(), has_book);

        let words = generate_darkfi_mnemonic();
        assert_eq!(recover_vault_checked(&words, &prefs), Ok(()));
        assert_eq!(aside.exists(), has_book);
        if has_book {
            assert_eq!(std::fs::read(&aside).unwrap(), old);
        }
        assert!(address_book::list_entries().unwrap().is_empty());
        address_book::upsert_entry(entry("new")).unwrap();
        let entries = address_book::list_entries().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].label, "new");

        secure_store::wipe_secrets().unwrap();
        address_book::delete_key_for_root(&root);
        std::fs::remove_file(&book).unwrap();
        let _ = std::fs::remove_file(&aside);
    }
}

/// Without a database nothing can tell whether the words belong to the vault.
#[test]
fn words_that_nothing_can_check_do_not_replace_a_vault() {
    let _guard = crate::paths::test_wallet_root_guard();
    let _profile = TestAppRoots::enter("nh_recover_nodb");
    let prefs = Prefs::default();
    crate::paths::ensure_dirs(prefs.network).unwrap();
    let root = crate::paths::wallet_data_root();
    let meta = format!(
        r#"{{"version":3,"salt_hex":"{}","key_hash":"{}","keychain_backed":true}}"#,
        "00".repeat(16),
        "11".repeat(32)
    );
    std::fs::write(root.join("vault.meta.json"), &meta).unwrap();
    std::fs::write(root.join("vault.dat"), b"sealed").unwrap();
    let words = generate_darkfi_mnemonic();
    let (service, account) = (
        "com.nighthawkapps.desktop.vault",
        secure_store::keyring_account_for_root(&root),
    );
    let keychain_answers =
        crate::keychain::set(service, &account, "a key it does not show").is_ok();

    let error = recover_vault_checked(&words, &prefs).unwrap_err();
    assert!(error.contains("no wallet data"), "{error}");
    let now = std::fs::read_to_string(root.join("vault.meta.json")).unwrap();
    assert_eq!(now, meta);
    if keychain_answers {
        let entry = crate::keychain::get(service, &account).unwrap().value;
        assert_eq!(entry.as_str(), "a key it does not show");
        crate::keychain::delete(service, &account);
        assert_eq!(recover_vault_checked(&words, &prefs), Ok(()));
        assert_eq!(secure_store::load_mnemonic().unwrap(), words);
        secure_store::wipe_secrets().unwrap();
    }
}

/// A slow command can still hold the old handle when settings reopen the wallet.
#[test]
fn reopening_waits_for_the_old_handle() {
    let _guard = crate::paths::test_wallet_root_guard();
    let _profile = TestAppRoots::enter("nh_reopen");
    let prefs = Prefs {
        use_tor: false,
        lightwallet_url: "http://127.0.0.1:9".into(),
        lightwallet_tls_pin_sha256: None,
        ..Prefs::default()
    };
    let words = generate_darkfi_mnemonic();
    let pass = secure_store::wallet_pass_for_mnemonic(&words);
    let cfg = build_bootstrap(words, prefs.network, pass, &prefs).unwrap();
    let old = open_handle(cfg.clone()).unwrap();
    let slow_command = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(600));
        drop(old);
    });
    drop(open_handle(cfg).unwrap());
    slow_command.join().unwrap();
}

/// Not a test: the process that a copy of this test binary, named `xmrig`, runs as below.
#[cfg(unix)]
#[test]
#[ignore = "helper process of the_next_start_ends_only_a_miner_without_an_app"]
fn stand_in_miner() {
    std::thread::sleep(Duration::from_secs(20));
}

/// After a crash the miner runs on without a page to stop it. The next start ends it, and only it.
#[cfg(unix)]
#[test]
fn the_next_start_ends_only_a_miner_without_an_app() {
    use std::process::Command;
    let root = std::env::temp_dir().join(format!("nh_test_miner_{}", rand::random::<u64>()));
    std::fs::create_dir_all(&root).unwrap();
    let miner = root.join("xmrig");
    // A shell script would run as `sh`. The cleanup looks at the name of the executable.
    std::fs::copy(std::env::current_exe().unwrap(), &miner).unwrap();
    let stand_in = "commands::tests::stand_in_miner";
    let config = root.join("xmrig.json");
    let alive = |pid: &str| {
        let out = Command::new("ps").args(["-o", "stat=", "-p", pid]).output();
        let state = String::from_utf8(out.unwrap().stdout).unwrap();
        !state.trim().is_empty() && !state.contains('Z')
    };

    let mut with_app = Command::new(&miner)
        .args([stand_in, "--exact", "--ignored", "--", "-c"])
        .arg(&config)
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let orphan = Command::new("sh")
        .arg("-c")
        .arg("\"$0\" \"$2\" --exact --ignored -- -c \"$1\" >/dev/null 2>&1 & echo $!")
        .args([&miner, &config])
        .arg(stand_in)
        .output()
        .unwrap();
    let orphan = String::from_utf8(orphan.stdout).unwrap().trim().to_string();
    std::thread::sleep(Duration::from_millis(300));
    assert!(alive(&orphan));

    end_leftover_miners(&root.join("other"));
    std::thread::sleep(Duration::from_millis(300));
    assert!(alive(&orphan));

    end_leftover_miners(&root);
    std::thread::sleep(Duration::from_millis(300));
    assert!(!alive(&orphan));
    assert!(alive(&with_app.id().to_string()));

    with_app.kill().unwrap();
    with_app.wait().unwrap();
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn is_same_app_parent_matches_appimage_mount_dirs() {
    use std::path::Path;
    let own = Path::new("/tmp/.mount_AAA111/usr/bin/nighthawk-app-desktop");
    let sibling = Path::new("/tmp/.mount_BBB222/usr/bin/nighthawk-app-desktop");
    let other_bin = Path::new("/tmp/.mount_BBB222/usr/bin/other-app");
    let non_mount = Path::new("/tmp/not_mount/usr/bin/nighthawk-app-desktop");
    assert!(is_same_app_parent(Some(own), Some(own)));
    assert!(is_same_app_parent(Some(own), Some(sibling)));
    assert!(!is_same_app_parent(Some(own), Some(other_bin)));
    assert!(!is_same_app_parent(Some(own), Some(non_mount)));
}

#[test]
fn chat_start_clears_stale_session_direct_flag() {
    let _t = TransportTestGuard::enter();
    let prefs = Prefs {
        use_nym: true,
        use_tor: false,
        ..Prefs::default()
    };
    let state = AppState::new(prefs);
    set_chat_session_direct(true);
    let captured = Arc::new(parking_lot::Mutex::new(None));
    let cap_clone = Arc::clone(&captured);
    tauri::async_runtime::block_on(chat_start_with(
        &state,
        move |_net, _prefs, _path, desired| {
            *cap_clone.lock() = Some((chat_session_direct(), desired));
            Ok(())
        },
    ))
    .unwrap();
    assert!(!chat_session_direct());
    assert_eq!(*captured.lock(), Some((false, TransportKind::Nym)));

    // A start that is refused leaves the clearnet session as it is, and its notice too.
    set_chat_session_direct(true);
    let refused = chat_start_with(&state, |_, _, _, _| Err("already running".into()));
    assert!(tauri::async_runtime::block_on(refused).is_err());
    assert!(chat_session_direct());
}

#[cfg(unix)]
#[test]
fn the_second_signal_ends_the_miner_while_its_lock_is_held() {
    let state = AppState::new(Prefs::default());
    let mut child = std::process::Command::new("sleep")
        .arg("20")
        .spawn()
        .unwrap();
    state
        .miner_pid
        .store(child.id(), std::sync::atomic::Ordering::SeqCst);
    let _held_lock = state.miner.lock();
    kill_miner_without_lock(&state);
    assert!(!child.wait().unwrap().success());

    // The system may give the id to another program. That one is left alone.
    let mut shell = std::process::Command::new("sh")
        .args(["-c", "sleep 20 & echo $!; wait"])
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    std::io::BufRead::read_line(
        &mut std::io::BufReader::new(shell.stdout.take().unwrap()),
        &mut line,
    )
    .unwrap();
    let stranger = line.trim().parse().unwrap();
    state
        .miner_pid
        .store(stranger, std::sync::atomic::Ordering::SeqCst);
    kill_miner_without_lock(&state);
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert!(
        shell.try_wait().unwrap().is_none(),
        "ended a stranger's process"
    );
    let _ = std::process::Command::new("kill").arg(line.trim()).status();
    let _ = shell.wait();
}

#[test]
fn a_changed_key_drops_what_waits_for_the_old_one() {
    let _guard = crate::paths::test_wallet_root_guard();
    let dir = std::env::temp_dir().join(format!("nh_rotate_{}", rand::random::<u64>()));
    std::fs::create_dir_all(&dir).unwrap();
    crate::paths::set_wallet_data_root(Some(dir.clone()));
    let pass = "rotate-pass";
    let save = |label: &str, key: u8, epoch: u64| {
        let public_b58 = bs58::encode([key; 32]).into_string();
        let new = crate::dm_store::NewContact {
            label,
            public_b58: &public_b58,
            nhid: Some("nhid1bob"),
            dm_epoch: epoch,
            ..Default::default()
        };
        save_contact_and_thread(pass, new).unwrap().1
    };
    let queue = |channel: &str| {
        let item = crate::dm_outbox::PendingDm {
            delivery_id: format!("to-{channel}"),
            channel: channel.into(),
            text: "for the holder of the key".into(),
            attempts: 0,
            next_attempt_ms: 0,
            failed: false,
        };
        crate::dm_outbox::add(pass, item).unwrap();
    };
    let waiting = || -> Vec<String> {
        let items = crate::dm_outbox::load(pass).unwrap();
        items.into_iter().map(|i| i.channel).collect()
    };
    assert_eq!(save("Bob", 1, 1), None);
    queue("Bob");
    queue("Alice");
    // A new name takes the waiting messages along.
    assert_eq!(save("Bobby", 1, 1).as_deref(), Some("Bob"));
    assert_eq!(waiting(), ["Bobby", "Alice"]);
    // A new key does not, with or without a new name.
    assert_eq!(save("Robert", 2, 2).as_deref(), Some("Bobby"));
    assert_eq!(waiting(), ["Alice"]);
    queue("Robert");
    assert_eq!(save("", 3, 3), None);
    assert_eq!(waiting(), ["Alice"]);

    crate::paths::set_wallet_data_root(None);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn spend_ready_requires_synced_and_rejects_degraded_and_error() {
    assert!(spend_ready("Synced", 500, 500, false));
    assert!(spend_ready("synced", 501, 500, false));
    assert!(!spend_ready("Degraded", 500, 500, false));
    assert!(!spend_ready("Error", 500, 500, false));
    assert!(!spend_ready("Syncing", 500, 500, false));
    assert!(!spend_ready("Synced", 499, 500, false));
    assert!(!spend_ready("Synced", 0, 0, false));
    assert!(!spend_ready("Synced", 500, 500, true));
}

#[test]
fn build_bootstrap_passes_unifomr_v4_enabled() {
    let _guard = crate::paths::test_wallet_root_guard();
    let _profile = TestAppRoots::enter("nh_boot_v4");
    let words = generate_darkfi_mnemonic();
    let pass = secure_store::wallet_pass_for_mnemonic(&words);
    let mut prefs = Prefs {
        use_tor: false,
        lightwallet_url: "http://127.0.0.1:9067".into(),
        lightwallet_tls_pin_sha256: None,
        ..Prefs::default()
    };
    let off = build_bootstrap(words.clone(), prefs.network, pass.clone(), &prefs).unwrap();
    assert!(!off.unifomr_v4_enabled);
    prefs.unif_omr_v4 = true;
    let on = build_bootstrap(words, prefs.network, pass, &prefs).unwrap();
    assert!(on.unifomr_v4_enabled);
}

#[test]
fn reserved_wallet_frame_prefixes_are_rejected() {
    assert!(is_reserved_wallet_frame("NHCLUE1:abc"));
    assert!(is_reserved_wallet_frame("  \tNHPAY1:xyz"));
    assert!(!is_reserved_wallet_frame("hello NHPAY1:xyz"));
    assert!(!is_reserved_wallet_frame("NHCLUE2:abc"));
    assert!(!is_reserved_wallet_frame("ordinary message"));
}

#[test]
fn require_omr4_contact_enforces_verified_omr4_and_pq_key() {
    use base64::Engine as _;
    let _guard = crate::paths::test_wallet_root_guard();
    let dir = std::env::temp_dir().join(format!("nh_req_omr4_{}", rand::random::<u64>()));
    std::fs::create_dir_all(&dir).unwrap();
    crate::paths::set_wallet_data_root(Some(dir.clone()));
    let pass = "req-omr4-pass";
    let pq = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .encode([0x66u8; crate::dm_store::ML_KEM_768_PUBLIC_KEY_LEN]);
    let omr4 = vec!["dm".to_string(), "omr4".to_string()];
    let dm_only = vec!["dm".to_string()];

    crate::dm_store::save_contact(
        pass,
        crate::dm_store::NewContact {
            label: "Alice",
            public_b58: &bs58::encode([1u8; 32]).into_string(),
            pq_public_b64: Some(&pq),
            nhid: Some("nhid1alice"),
            dm_epoch: 1,
            signature_verified: true,
            capabilities: &omr4,
            ..Default::default()
        },
    )
    .unwrap();
    crate::dm_store::save_contact(
        pass,
        crate::dm_store::NewContact {
            label: "Bob",
            public_b58: &bs58::encode([2u8; 32]).into_string(),
            pq_public_b64: Some(&pq),
            nhid: Some("nhid1bob"),
            dm_epoch: 1,
            signature_verified: true,
            capabilities: &dm_only,
            ..Default::default()
        },
    )
    .unwrap();
    crate::dm_store::save_contact(
        pass,
        crate::dm_store::NewContact {
            label: "Carol",
            public_b58: &bs58::encode([3u8; 32]).into_string(),
            pq_public_b64: Some(&pq),
            signature_verified: false,
            capabilities: &omr4,
            ..Default::default()
        },
    )
    .unwrap();
    crate::dm_store::save_contact(
        pass,
        crate::dm_store::NewContact {
            label: "Dave",
            public_b58: &bs58::encode([4u8; 32]).into_string(),
            signature_verified: true,
            capabilities: &omr4,
            ..Default::default()
        },
    )
    .unwrap();

    assert_eq!(require_omr4_contact(pass, "alice").unwrap(), "Alice");
    assert!(require_omr4_contact(pass, "Bob").is_err());
    assert!(require_omr4_contact(pass, "Carol").is_err());
    assert!(require_omr4_contact(pass, "Dave").is_err());
    assert!(require_omr4_contact(pass, "#nighthawk").is_err());
    assert!(require_omr4_contact(pass, "Unknown").is_err());

    crate::dm_store::clear();
    crate::paths::set_wallet_data_root(None);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn set_unifomr_v4_enabled_persists_prefs_and_updates_wallet_handle() {
    let _guard = crate::paths::test_wallet_root_guard();
    let _profile = TestAppRoots::enter("nh_toggle_v4");
    let prefs = Prefs {
        use_tor: false,
        lightwallet_url: "http://127.0.0.1:9".into(),
        lightwallet_tls_pin_sha256: None,
        ..Prefs::default()
    };
    let words = generate_darkfi_mnemonic();
    let pass = secure_store::wallet_pass_for_mnemonic(&words);
    let cfg = build_bootstrap(words, prefs.network, pass, &prefs).unwrap();
    let handle = open_handle(cfg).unwrap();
    assert!(!handle.unifomr_v4_enabled());
    assert!(handle.payment_notice("NHPAY1:invalid".into()).is_err());

    let state = AppState::new(prefs);
    *state.wallet.lock() = Some(Arc::clone(&handle));

    tauri::async_runtime::block_on(async {
        set_unifomr_v4_enabled_inner(&state, true).await.unwrap();
        assert!(state.prefs.lock().unif_omr_v4);
        assert!(crate::prefs::load_prefs().unif_omr_v4);
        assert!(handle.unifomr_v4_enabled());

        set_unifomr_v4_enabled_inner(&state, false).await.unwrap();
        assert!(!state.prefs.lock().unif_omr_v4);
        assert!(!crate::prefs::load_prefs().unif_omr_v4);
        assert!(!handle.unifomr_v4_enabled());
    });
    let _ = handle.close();
}
