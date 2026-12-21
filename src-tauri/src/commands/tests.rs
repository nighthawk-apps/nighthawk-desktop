use super::{
    XMRIG_SHA256_ALLOWLIST, call_reject_for_offer, darkirc_transport_for_prefs,
    dm_contact_card_verify, file_sha256_hex, known_xmrig_hashes, miner_socks5_proxy,
    parse_contact_card_input, parse_hashrate, resolve_xmrig_candidate, sanitize_nickname,
    transport_kind_for_prefs, validate_host_port, validate_lwd_url, validate_prefs_for_save,
    validate_socks_port, verify_sha256_allowlist, verify_xmrig_hash, xmrig_sidecar_filename,
    xmrig_triple_filename,
};
use crate::prefs::Prefs;
use blackhawk::{DarkircTransport, transport_manager::TransportKind};

#[test]
fn transport_selection_prefers_nym_then_tor_then_direct() {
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

#[test]
fn miner_socks5_proxy_routes_nym_and_tor_for_remote_stratum() {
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
    prefs.lightwallet_tls_pin_sha256 = Some("abcd".into());
    let bad_pin = validate_prefs_for_save(&prefs).unwrap_err();
    assert!(bad_pin.contains("TLS pin"));

    prefs.lightwallet_tls_pin_sha256 = None;
    prefs.birthday_height = -1;
    assert!(validate_prefs_for_save(&prefs).is_err());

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
    let android = parse_contact_card_input("", "nighthawk://contact?k=PkTest123&name=Alice&dr=1");
    assert!(android.is_err(), "{android:?}");
    let ios = parse_contact_card_input("", "nighthawk://contact?nick=Alice&dm=PkIos123&dr=1");
    assert!(ios.is_err(), "{ios:?}");
    let err = android.unwrap_err();
    assert!(err.contains("nighthawk://card?"), "{err}");
    assert!(err.contains("base58"), "{err}");

    let (lbl2, pk2, pq2) = parse_contact_card_input("Bob", "PkRawLegacy").unwrap();
    assert_eq!(lbl2, "Bob");
    assert_eq!(pk2, "PkRawLegacy");
    assert_eq!(pq2, None);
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

    let (lbl, pk, pq) = parse_contact_card_input("", &card.uri).expect("valid card");
    assert_eq!(lbl, "Alice");
    assert_eq!(pk, card.dm_public_b58);
    assert_eq!(pq.as_deref(), Some(card.pq_public_b64.as_str()));
    let (_, pk_json, pq_json) = parse_contact_card_input("", &card.json).expect("json card");
    assert_eq!(pk_json, card.dm_public_b58);
    assert_eq!(pq_json, pq);

    // A card whose `k=` was swapped for an attacker key must be refused, not saved.
    let other = blackhawk::format_contact_card(vec![9u8; 32], 0, 0, None, Vec::new(), 1)
        .expect("other card");
    let forged = card.uri.replace(
        &format!("k={}", card.dm_public_b58),
        &format!("k={}", other.dm_public_b58),
    );
    assert_ne!(forged, card.uri);
    assert!(parse_contact_card_input("", &forged).is_err());
    assert!(dm_contact_card_verify(forged).is_err());
    assert_eq!(dm_contact_card_verify("PkRawLegacy".into()), Ok(None));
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
    let (lbl, pk, pq) = parse_contact_card_input("", &card.uri).expect("valid card");
    let saved = crate::dm_store::upsert_contact(pass, &lbl, &pk, pq.as_deref()).unwrap();
    assert_eq!(
        saved[0].pq_public_b64.as_deref(),
        Some(card.pq_public_b64.as_str())
    );

    // Rename using the raw DM key (what chat-screen.ts sends on Save Contact).
    let (new_lbl, same_pk, no_pq) = parse_contact_card_input("Alice Work", &pk).unwrap();
    assert_eq!(no_pq, None);
    let renamed =
        crate::dm_store::upsert_contact(pass, &new_lbl, &same_pk, no_pq.as_deref()).unwrap();
    assert_eq!(renamed[0].label, "Alice Work");
    assert_eq!(
        renamed[0].pq_public_b64.as_deref(),
        Some(card.pq_public_b64.as_str())
    );

    // Unsigned contact link carrying the same key is refused outright.
    assert!(
        parse_contact_card_input("", &format!("nighthawk://contact?k={pk}&name=Alice")).is_err()
    );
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
fn fresh_call_offer_is_declined_once_and_stale_or_other_frames_are_not() {
    let now = 1_800_000_000;
    let offer = format!(
        "O|aabbccddeeff0011|{}|1|Ab12cd34|{}",
        now - 3,
        "ab".repeat(32)
    );
    assert_eq!(
        call_reject_for_offer(&offer, now).as_deref(),
        Some("NHCALL1:X|aabbccddeeff0011|1800000000|0|-|-")
    );
    // Re-delivered by the DAG: no second reject.
    assert_eq!(call_reject_for_offer(&offer, now), None);
    // History replay of an old offer, other frame kinds, and junk ids are ignored.
    let stale = format!("O|0011223344556677|{}|0|-|-", now - 600);
    assert_eq!(call_reject_for_offer(&stale, now), None);
    assert_eq!(
        call_reject_for_offer("H|8899aabbccddeeff|1800000000|0|-|-", now),
        None
    );
    assert_eq!(
        call_reject_for_offer("O|NOT-HEX-ID-0000|1800000000|0|-|-", now),
        None
    );
}
