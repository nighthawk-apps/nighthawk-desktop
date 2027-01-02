use crate::commands::validate_prefs_for_save;
use crate::paths::{Network, prefs_path};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prefs {
    pub network: Network,
    pub lightwallet_url: String,
    pub darkfid_rpc_url: Option<String>,
    pub stratum_url: String,
    /// Route wallet sync + chat through the embedded arti Tor client.
    /// Default ON (privacy-first production default); localhost endpoints
    /// always connect directly.
    pub use_tor: bool,
    pub tor_socks_port: u16,
    #[serde(default)]
    pub use_nym: bool,
    #[serde(default = "default_nym_socks_port")]
    pub nym_socks_port: u16,
    pub mine_threads: u32,
    pub chat_nick: String,
    pub birthday_height: i64,
    /// Hex-encoded SHA-256 of LWD leaf cert DER (required for remote HTTPS).
    #[serde(default)]
    pub lightwallet_tls_pin_sha256: Option<String>,
    /// Fee preference: economy | normal | priority (UI multiplier; protocol fee is authoritative).
    #[serde(default = "default_fee_tier")]
    pub fee_tier: String,
    /// Active multi-wallet profile id (`default` lives at the app root).
    #[serde(default = "default_wallet_id")]
    pub active_wallet_id: String,
    /// Opt-in UnifOMR v4 sync (never falls back to trial decryption).
    /// Default false: padded trial decryption.
    #[serde(default)]
    pub unif_omr_v4: bool,
    /// Optional SHA-256 fingerprint (64 hex chars) of the mining pool's TLS
    /// certificate. When set, xmrig refuses a pool whose certificate differs.
    #[serde(default)]
    pub stratum_tls_fingerprint_sha256: Option<String>,
    /// Permanently disable clearnet Direct fallback in Settings -> Advanced. Default false.
    #[serde(default)]
    pub disable_direct_connection: bool,
}

fn default_fee_tier() -> String {
    "normal".into()
}

fn default_nym_socks_port() -> u16 {
    1080
}

fn default_wallet_id() -> String {
    "default".into()
}

impl Default for Prefs {
    fn default() -> Self {
        let network = Network::Testnet;
        Self {
            network,
            lightwallet_url: network.default_lwd().to_string(),
            darkfid_rpc_url: None,
            stratum_url: network.default_stratum().to_string(),
            // Privacy-first: Tor on by default. Loopback LWD still connects directly.
            use_tor: true,
            tor_socks_port: 9150,
            use_nym: false,
            nym_socks_port: default_nym_socks_port(),
            mine_threads: 12,
            chat_nick: "nighthawk".to_string(),
            birthday_height: 0,
            lightwallet_tls_pin_sha256: network.default_lwd_tls_pin().map(str::to_string),
            fee_tier: default_fee_tier(),
            active_wallet_id: default_wallet_id(),
            unif_omr_v4: false,
            disable_direct_connection: false,
            stratum_tls_fingerprint_sha256: None,
        }
    }
}

/// Retired single testnet pins for `testnet.lightwalletd.com`: the Cloudflare edge
/// leaf replaced on 2027-01-01, and the older previous-slot pin.
const RETIRED_TESTNET_TLS_PINS: [&str; 2] = [
    "929013608829dd48731021e49e08c09dfe8dbfed1d9022a14d4548799b6b2ff2",
    "d8163009e3bb0bac39adbbfeb227827a91a590b96ec33f72576278c492be628e",
];

/// A saved pin that is exactly one retired single testnet pin, for the default
/// public testnet server, becomes the current default pin list (current +
/// backup). A custom server or a custom pin is left as saved.
fn migrate_retired_testnet_pin(prefs: &mut Prefs) {
    if prefs.network != Network::Testnet {
        return;
    }
    let Some(pin) = prefs.lightwallet_tls_pin_sha256.as_deref() else {
        return;
    };
    let pin = pin.trim();
    if !RETIRED_TESTNET_TLS_PINS
        .iter()
        .any(|retired| pin.eq_ignore_ascii_case(retired))
    {
        return;
    }
    let url = prefs
        .lightwallet_url
        .trim()
        .trim_end_matches('/')
        .trim_end_matches(":443");
    if !url.eq_ignore_ascii_case(Network::Testnet.default_lwd()) {
        return;
    }
    prefs.lightwallet_tls_pin_sha256 = Network::Testnet.default_lwd_tls_pin().map(str::to_string);
}

pub(crate) fn normalize_loaded_prefs(mut prefs: Prefs) -> Prefs {
    if prefs.disable_direct_connection && !prefs.use_tor && !prefs.use_nym {
        prefs.use_tor = true;
    }
    migrate_retired_testnet_pin(&mut prefs);
    prefs
}

/// Tor on, Nym off, and Direct disabled. A damaged or unreadable prefs file
/// must not reopen a clearnet path.
fn fail_closed(prefs: Prefs) -> Prefs {
    Prefs {
        disable_direct_connection: true,
        use_tor: true,
        use_nym: false,
        ..prefs
    }
}

/// `prefs` with these fields of a damaged file, if the result can be read and saved.
fn with_fields(prefs: &Prefs, fields: impl IntoIterator<Item = (String, Value)>) -> Option<Prefs> {
    let Ok(Value::Object(mut candidate)) = serde_json::to_value(prefs) else {
        return None;
    };
    candidate.extend(fields);
    let accepted = fail_closed(serde_json::from_value(candidate.into()).ok()?);
    validate_prefs_for_save(&accepted).ok()?;
    Some(accepted)
}

/// The fields of a damaged file that can still be read, and defaults for the rest.
/// Above all the server: the default one is public, and the user may run their own.
/// Always fails closed with Tor, and always passes `validate_prefs_for_save`.
/// UnifOMR v4 stays at its safe default (false) unless the file opts in.
fn readable_prefs(damaged: &str) -> Prefs {
    let mut prefs = fail_closed(Prefs::default());
    let Ok(Value::Object(mut fields)) = serde_json::from_str(damaged) else {
        return prefs;
    };
    // The network, server and pin belong together: all from the file, or all defaults.
    // A missing one becomes null, which only the pin accepts.
    let server = ["network", "lightwalletUrl", "lightwalletTlsPinSha256"]
        .map(|name| (name.to_string(), fields.remove(name).unwrap_or_default()));
    if let Some(accepted) = with_fields(&prefs, server) {
        prefs = accepted;
        prefs.stratum_url = prefs.network.default_stratum().to_string();
    }
    if let Some(v4) = fields.remove("unifOmrV4") {
        prefs.unif_omr_v4 = v4.as_bool().unwrap_or(false);
    }
    for field in fields {
        if let Some(accepted) = with_fields(&prefs, [field]) {
            prefs = accepted;
        }
    }
    prefs
}

/// Back up a damaged `prefs.json`, salvage fields that still pass save-time
/// checks, and fail closed with Tor.
fn repair_prefs_file(path: &std::path::Path, contents: &str, reason: &str) -> Prefs {
    tracing::warn!("{reason}; backing up and failing closed with Tor");
    let bak = path.with_extension("json.corrupt.bak");
    let _ = fs::rename(path, &bak);
    let prefs = readable_prefs(contents);
    // The start of the app reads the file more than once.
    if let Err(e) = save_prefs(&prefs) {
        tracing::warn!("could not save the repaired prefs.json: {e}");
    }
    prefs
}

pub(crate) fn load_prefs_checked() -> (Prefs, bool) {
    let path = prefs_path();
    match fs::read_to_string(&path) {
        Ok(s) => match serde_json::from_str::<Prefs>(&s) {
            Ok(p) => {
                let p = normalize_loaded_prefs(p);
                // Well-formed JSON is not enough: a tampered file must pass the
                // same URL, pin, height, and transport checks as a save.
                if validate_prefs_for_save(&p).is_ok() {
                    // Keep the migrated pin list in the file, so the next start reads it directly.
                    if let Ok(saved) = serde_json::from_str::<Prefs>(&s)
                        && saved.lightwallet_tls_pin_sha256 != p.lightwallet_tls_pin_sha256
                        && let Err(e) = save_prefs(&p)
                    {
                        tracing::warn!("could not save the migrated TLS pin: {e}");
                    }
                    (p, false)
                } else {
                    (
                        repair_prefs_file(&path, &s, "prefs.json failed save-time validation"),
                        true,
                    )
                }
            }
            Err(e) => (
                repair_prefs_file(&path, &s, &format!("prefs.json corrupt ({e})")),
                true,
            ),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (Prefs::default(), false),
        Err(e) => {
            tracing::warn!("failed reading prefs.json ({e}); failing closed with Tor");
            (fail_closed(Prefs::default()), true)
        }
    }
}

pub fn load_prefs() -> Prefs {
    load_prefs_checked().0
}

pub fn save_prefs(prefs: &Prefs) -> Result<()> {
    let s = serde_json::to_string_pretty(prefs)?;
    crate::paths::write_atomic(&prefs_path(), s.as_bytes(), true).context("write prefs")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Reads a prefs.json with these contents twice, as the start of the app does.
    fn load_twice(contents: impl AsRef<[u8]>) -> [(Prefs, bool); 2] {
        let _guard = crate::paths::test_wallet_root_guard();
        let root = std::env::temp_dir().join(format!("nh-prefs-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        crate::paths::set_app_root_override(Some(root.clone()));
        fs::write(prefs_path(), contents).unwrap();
        let loaded = [load_prefs_checked(), load_prefs_checked()];
        crate::paths::set_app_root_override(None);
        let _ = fs::remove_dir_all(&root);
        loaded
    }

    /// Repairs a damaged file, and checks that what was saved is valid and the same.
    fn repair(contents: &str) -> Prefs {
        let [(prefs, damaged), (saved, still_damaged)] = load_twice(contents);
        assert!(damaged && !still_damaged, "{contents}");
        assert_eq!(
            serde_json::to_value(&prefs).unwrap(),
            serde_json::to_value(&saved).unwrap(),
            "{contents}"
        );
        assert_eq!(validate_prefs_for_save(&saved), Ok(()), "{contents}");
        assert!(prefs.use_tor && !prefs.use_nym && prefs.disable_direct_connection);
        prefs
    }

    #[test]
    fn migrates_retired_single_testnet_pin_only_for_default_server() {
        for retired in RETIRED_TESTNET_TLS_PINS {
            let p = Prefs {
                lightwallet_url: "https://testnet.lightwalletd.com:443".to_string(),
                lightwallet_tls_pin_sha256: Some(retired.to_uppercase()),
                ..Prefs::default()
            };
            let migrated = normalize_loaded_prefs(p);
            assert_eq!(
                migrated.lightwallet_tls_pin_sha256.as_deref(),
                Network::Testnet.default_lwd_tls_pin()
            );
            assert_eq!(
                migrated.lightwallet_tls_pin_sha256.as_deref().map(str::len),
                Some(128)
            );
        }
        // A custom server that carries a retired pin is not touched.
        let custom_srv = Prefs {
            lightwallet_url: "https://custom.example:9067".to_string(),
            lightwallet_tls_pin_sha256: Some(RETIRED_TESTNET_TLS_PINS[0].to_string()),
            ..Prefs::default()
        };
        let kept = normalize_loaded_prefs(custom_srv);
        assert_eq!(
            kept.lightwallet_tls_pin_sha256.as_deref(),
            Some(RETIRED_TESTNET_TLS_PINS[0])
        );
        // A custom pin on the default server is not touched.
        let custom = "ab".repeat(32);
        let custom_pin = Prefs {
            lightwallet_tls_pin_sha256: Some(custom.clone()),
            ..Prefs::default()
        };
        assert_eq!(
            normalize_loaded_prefs(custom_pin).lightwallet_tls_pin_sha256,
            Some(custom)
        );
    }

    #[test]
    fn loaded_retired_pin_is_migrated_and_saved() {
        let retired = RETIRED_TESTNET_TLS_PINS[0];
        let contents = format!(
            r#"{{"network":"testnet","lightwalletUrl":"https://testnet.lightwalletd.com","lightwalletTlsPinSha256":"{retired}","stratumUrl":"127.0.0.1:18347","useTor":true,"torSocksPort":9150,"mineThreads":1,"chatNick":"nighthawk","birthdayHeight":0}}"#
        );
        let _guard = crate::paths::test_wallet_root_guard();
        let root = std::env::temp_dir().join(format!("nh-prefs-migrate-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        crate::paths::set_app_root_override(Some(root.clone()));
        fs::write(prefs_path(), &contents).unwrap();
        let (loaded, damaged) = load_prefs_checked();
        let saved = fs::read_to_string(prefs_path()).unwrap();
        crate::paths::set_app_root_override(None);
        let _ = fs::remove_dir_all(&root);
        assert!(!damaged);
        let default = Network::Testnet.default_lwd_tls_pin().unwrap();
        assert_eq!(loaded.lightwallet_tls_pin_sha256.as_deref(), Some(default));
        let saved: Prefs = serde_json::from_str(&saved).unwrap();
        assert_eq!(saved.lightwallet_tls_pin_sha256.as_deref(), Some(default));
    }

    #[test]
    fn one_unreadable_field_does_not_replace_the_server() {
        let pin = "ab".repeat(32);
        let damaged = format!(
            r#"{{"network":"mainnet","lightwalletUrl":"https://own.example","lightwalletTlsPinSha256":"{pin}","mineThreads":"many","chatNick":"n"}}"#
        );
        assert!(serde_json::from_str::<Prefs>(&damaged).is_err());
        let prefs = readable_prefs(&damaged);
        assert_eq!(prefs.network, Network::Mainnet);
        assert_eq!(prefs.lightwallet_url, "https://own.example");
        assert_eq!(prefs.lightwallet_tls_pin_sha256, Some(pin));
        assert_eq!(prefs.mine_threads, Prefs::default().mine_threads);
        assert_eq!(readable_prefs("{").network, Prefs::default().network);
    }

    /// The app reads the settings twice at its start, and the second time got the defaults.
    #[test]
    fn a_repaired_file_is_read_again() {
        let pin = "ab".repeat(32);
        let prefs = repair(&format!(
            r#"{{"network":"testnet","lightwalletUrl":"https://own.example","lightwalletTlsPinSha256":"{pin}","mineThreads":"many"}}"#
        ));
        assert_eq!(prefs.lightwallet_url, "https://own.example");
        assert_eq!(prefs.lightwallet_tls_pin_sha256, Some(pin));
    }

    #[test]
    fn a_damaged_server_group_is_replaced_as_a_whole() {
        let pin = "ab".repeat(32);
        for group in [
            r#""network":"mainnet","lightwalletUrl":"https://own.example","lightwalletTlsPinSha256":7"#.to_string(),
            r#""network":"mainnet","lightwalletUrl":"https://own.example","lightwalletTlsPinSha256":"ab""#.into(),
            r#""network":"mainnet","lightwalletUrl":"https://own.example""#.into(),
            format!(r#""network":"testnet","lightwalletUrl":7,"lightwalletTlsPinSha256":"{pin}""#),
            format!(r#""network":"mainnet","lightwalletTlsPinSha256":"{pin}""#),
            format!(r#""network":"other","lightwalletUrl":"https://own.example","lightwalletTlsPinSha256":"{pin}""#),
            format!(r#""lightwalletUrl":"https://own.example","lightwalletTlsPinSha256":"{pin}""#),
        ] {
            let prefs = repair(&format!(r#"{{{group},"chatNick":"n"}}"#));
            let default = Prefs::default();
            assert_eq!(prefs.network, default.network, "{group}");
            assert_eq!(prefs.lightwallet_url, default.lightwallet_url, "{group}");
            assert_eq!(
                prefs.lightwallet_tls_pin_sha256, default.lightwallet_tls_pin_sha256,
                "{group}"
            );
            assert_eq!(prefs.chat_nick, "n", "{group}");
        }
    }

    #[test]
    fn a_server_without_a_pin_does_not_get_the_default_pin() {
        for pin in ["", r#","lightwalletTlsPinSha256":null"#] {
            let prefs = repair(&format!(
                r#"{{"network":"mainnet","lightwalletUrl":"http://127.0.0.1:9067"{pin},"mineThreads":"many"}}"#
            ));
            assert_eq!(prefs.network, Network::Mainnet);
            assert_eq!(prefs.lightwallet_url, "http://127.0.0.1:9067");
            assert_eq!(prefs.lightwallet_tls_pin_sha256, None);
            assert_eq!(prefs.stratum_url, Network::Mainnet.default_stratum());
        }
    }

    #[test]
    fn an_invalid_field_does_not_replace_the_server() {
        let pin = "ab".repeat(32);
        let prefs = repair(&format!(
            r#"{{"network":"mainnet","lightwalletUrl":"https://own.example","lightwalletTlsPinSha256":"{pin}","torSocksPort":0,"stratumUrl":"10.0.0.5:1","birthdayHeight":-2,"useTor":false,"mineThreads":3}}"#
        ));
        assert_eq!(prefs.lightwallet_url, "https://own.example");
        assert_eq!(prefs.lightwallet_tls_pin_sha256, Some(pin));
        assert_eq!(prefs.tor_socks_port, Prefs::default().tor_socks_port);
        assert_eq!(prefs.stratum_url, Network::Mainnet.default_stratum());
        assert_eq!(prefs.birthday_height, Prefs::default().birthday_height);
        assert_eq!(prefs.mine_threads, 3);
    }

    #[test]
    fn an_unreadable_unif_omr_v4_choice_stays_off() {
        for (contents, v4) in [
            (r#"{"unifOmrV4":"yes"}"#, false),
            (r#"{"unifOmrV4":null}"#, false),
            (r#"{"unifOmrV4":true}"#, true),
            (r#"{"unifOmrV4":false}"#, false),
            (r#"{"chatNick":"n"}"#, false),
            (r#"{"strictOmrOnly":true}"#, false),
            ("{", false),
            ("[]", false),
        ] {
            assert_eq!(repair(contents).unif_omr_v4, v4, "{contents}");
        }
    }

    #[test]
    fn a_file_that_cannot_be_read_leaves_unif_omr_v4_off() {
        // Not UTF-8, so reading it is an IO error.
        for (prefs, damaged) in load_twice([0xff]) {
            assert!(damaged && !prefs.unif_omr_v4);
            assert!(prefs.use_tor && !prefs.use_nym && prefs.disable_direct_connection);
        }
    }

    #[test]
    fn default_unif_omr_v4_is_off_and_ignores_legacy_strict_omr_only() {
        assert!(!Prefs::default().unif_omr_v4);
        assert!(!Prefs::default().disable_direct_connection);
        assert!(Prefs::default().use_tor);
        let serialized = serde_json::to_value(Prefs::default()).unwrap();
        assert_eq!(serialized.get("unifOmrV4"), Some(&serde_json::json!(false)));
        assert!(serialized.get("strictOmrOnly").is_none());
        let parsed_legacy: Prefs = serde_json::from_str(
            r#"{"network":"testnet","lightwalletUrl":"http://127.0.0.1:9067","stratumUrl":"x","useTor":true,"torSocksPort":9150,"mineThreads":1,"chatNick":"n","birthdayHeight":0,"strictOmrOnly":true}"#,
        )
        .unwrap();
        assert!(!parsed_legacy.unif_omr_v4);
        assert!(!parsed_legacy.disable_direct_connection);
        let parsed_v4: Prefs = serde_json::from_str(
            r#"{"network":"testnet","lightwalletUrl":"http://127.0.0.1:9067","stratumUrl":"x","useTor":true,"torSocksPort":9150,"mineThreads":1,"chatNick":"n","birthdayHeight":0,"unifOmrV4":true}"#,
        )
        .unwrap();
        assert!(parsed_v4.unif_omr_v4);
    }

    /// A well-formed file that skips save-time URL, pin, and birthday checks
    /// must not load as-is: tampered prefs cannot bypass those rules.
    #[test]
    fn well_formed_prefs_that_fail_save_validation_are_repaired_on_load() {
        let tampered = Prefs {
            lightwallet_url: "https://example.com".into(),
            lightwallet_tls_pin_sha256: None,
            birthday_height: -2,
            stratum_url: "10.0.0.5:18347".into(),
            ..Default::default()
        };
        let json = serde_json::to_vec(&tampered).unwrap();
        assert!(serde_json::from_slice::<Prefs>(&json).is_ok());
        assert!(validate_prefs_for_save(&tampered).is_err());

        let [(loaded, damaged), (saved, still_damaged)] = load_twice(json);
        assert!(damaged && !still_damaged);
        assert_eq!(validate_prefs_for_save(&loaded), Ok(()));
        assert_eq!(validate_prefs_for_save(&saved), Ok(()));
        assert_ne!(loaded.lightwallet_url, "https://example.com");
        assert!(loaded.birthday_height >= -1);
        assert_ne!(loaded.stratum_url, "10.0.0.5:18347");
        assert!(loaded.use_tor && !loaded.use_nym && loaded.disable_direct_connection);
        assert_eq!(
            serde_json::to_value(&loaded).unwrap(),
            serde_json::to_value(&saved).unwrap()
        );
    }

    /// Load a prefs file and return whether `prefs.json` was left in place.
    fn load_keeping_file(contents: impl AsRef<[u8]>) -> (Prefs, bool, bool, bool) {
        let _guard = crate::paths::test_wallet_root_guard();
        let root = std::env::temp_dir().join(format!("nh-prefs-dns-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        crate::paths::set_app_root_override(Some(root.clone()));
        fs::write(prefs_path(), contents).unwrap();
        let (prefs, damaged) = load_prefs_checked();
        let kept = prefs_path().is_file();
        let backed_up = prefs_path().with_extension("json.corrupt.bak").is_file();
        crate::paths::set_app_root_override(None);
        let _ = fs::remove_dir_all(&root);
        (prefs, damaged, kept, backed_up)
    }

    /// A well-formed hostname URL must load even when DNS is down or currently
    /// answers with loopback. A live resolver result is not file corruption.
    #[test]
    fn load_does_not_rewrite_prefs_for_a_live_dns_answer() {
        let pin = "ab".repeat(32);
        let unresolved = Prefs {
            lightwallet_url: "https://no-such-lwd-host.invalid:443".into(),
            lightwallet_tls_pin_sha256: Some(pin.clone()),
            stratum_url: "no-such-ssrf-host.invalid:18347".into(),
            ..Default::default()
        };
        assert_eq!(validate_prefs_for_save(&unresolved), Ok(()));
        let (loaded, damaged, kept, backed_up) =
            load_keeping_file(serde_json::to_vec(&unresolved).unwrap());
        assert!(!damaged && kept && !backed_up);
        assert_eq!(loaded.lightwallet_url, unresolved.lightwallet_url);
        assert_eq!(loaded.stratum_url, unresolved.stratum_url);
        assert!(loaded.use_tor);

        let rebound = Prefs {
            lightwallet_url: "https://rebind.example:443".into(),
            lightwallet_tls_pin_sha256: Some(pin),
            ..Default::default()
        };
        assert_eq!(validate_prefs_for_save(&rebound), Ok(()));
        let (loaded, damaged, kept, backed_up) =
            load_keeping_file(serde_json::to_vec(&rebound).unwrap());
        assert!(!damaged && kept && !backed_up);
        assert_eq!(loaded.lightwallet_url, "https://rebind.example:443");
        assert_eq!(
            loaded.lightwallet_tls_pin_sha256,
            rebound.lightwallet_tls_pin_sha256
        );
        assert!(loaded.use_tor);
    }
}
