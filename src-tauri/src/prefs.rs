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
        }
    }
}

pub(crate) fn normalize_loaded_prefs(mut prefs: Prefs) -> Prefs {
    if prefs.disable_direct_connection && !prefs.use_tor && !prefs.use_nym {
        prefs.use_tor = true;
    }
    prefs
}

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
fn readable_prefs(damaged: &str) -> Prefs {
    let mut prefs = fail_closed(Prefs::default());
    let Ok(Value::Object(mut fields)) = serde_json::from_str(damaged) else {
        // The choice is unknown.
        prefs.strict_omr_only = true;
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
    if let Some(strict) = fields.remove("strictOmrOnly") {
        prefs.strict_omr_only = strict.as_bool().unwrap_or(true);
    }
    for field in fields {
        if let Some(accepted) = with_fields(&prefs, [field]) {
            prefs = accepted;
        }
    }
    prefs
}

pub(crate) fn load_prefs_checked() -> (Prefs, bool) {
    let path = prefs_path();
    match fs::read_to_string(&path) {
        Ok(s) => match serde_json::from_str::<Prefs>(&s) {
            Ok(p) => (normalize_loaded_prefs(p), false),
            Err(e) => {
                tracing::warn!("prefs.json corrupt ({e}); backing up and failing closed with Tor");
                let bak = path.with_extension("json.corrupt.bak");
                let _ = fs::rename(&path, &bak);
                let prefs = readable_prefs(&s);
                // The start of the app reads the file more than once.
                if let Err(e) = save_prefs(&prefs) {
                    tracing::warn!("could not save the repaired prefs.json: {e}");
                }
                (prefs, true)
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (Prefs::default(), false),
        Err(e) => {
            tracing::warn!("failed reading prefs.json ({e}); failing closed with Tor");
            (
                fail_closed(Prefs {
                    // The choice is unknown.
                    strict_omr_only: true,
                    ..Prefs::default()
                }),
                true,
            )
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
    fn an_unreadable_strict_omr_choice_is_strict() {
        for (contents, strict) in [
            (r#"{"strictOmrOnly":"yes"}"#, true),
            (r#"{"strictOmrOnly":null}"#, true),
            (r#"{"strictOmrOnly":true}"#, true),
            (r#"{"strictOmrOnly":false}"#, false),
            (r#"{"chatNick":"n"}"#, false),
            ("{", true),
            ("[]", true),
        ] {
            assert_eq!(repair(contents).strict_omr_only, strict, "{contents}");
        }
    }

    #[test]
    fn a_file_that_cannot_be_read_is_strict() {
        // Not UTF-8, so reading it is an IO error.
        for (prefs, damaged) in load_twice([0xff]) {
            assert!(damaged && prefs.strict_omr_only);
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
}
