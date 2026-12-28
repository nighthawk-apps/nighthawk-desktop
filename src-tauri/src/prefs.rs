use crate::paths::{Network, prefs_path};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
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
    /// Experimental UnifOMR. Default false: padded trial decryption.
    /// Not maintained until DarkFi mainnet contracts are live.
    #[serde(default = "default_strict_omr_only")]
    pub strict_omr_only: bool,
    /// Permanently disable clearnet Direct fallback in Settings -> Advanced. Default false.
    #[serde(default)]
    pub disable_direct_connection: bool,
}

fn default_strict_omr_only() -> bool {
    false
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
            strict_omr_only: default_strict_omr_only(),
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

/// The fields of a damaged file that can still be read, and defaults for the rest.
/// Above all the server: the default one is public, and the user may run their own.
fn readable_prefs(damaged: &str) -> Prefs {
    let mut prefs = Prefs::default();
    let Ok(serde_json::Value::Object(fields)) = serde_json::from_str(damaged) else {
        return prefs;
    };
    for (name, value) in fields {
        let Ok(serde_json::Value::Object(mut candidate)) = serde_json::to_value(&prefs) else {
            return prefs;
        };
        candidate.insert(name, value);
        if let Ok(accepted) = serde_json::from_value(candidate.into()) {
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
                let prefs = Prefs {
                    disable_direct_connection: true,
                    use_tor: true,
                    use_nym: false,
                    ..readable_prefs(&s)
                };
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
                Prefs {
                    disable_direct_connection: true,
                    use_tor: true,
                    use_nym: false,
                    ..Prefs::default()
                },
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

    #[test]
    fn one_unreadable_field_does_not_replace_the_server() {
        let damaged = r#"{"network":"mainnet","lightwalletUrl":"https://own.example","lightwalletTlsPinSha256":"ab","mineThreads":"many","chatNick":"n"}"#;
        assert!(serde_json::from_str::<Prefs>(damaged).is_err());
        let prefs = readable_prefs(damaged);
        assert_eq!(prefs.network, Network::Mainnet);
        assert_eq!(prefs.lightwallet_url, "https://own.example");
        assert_eq!(prefs.lightwallet_tls_pin_sha256.as_deref(), Some("ab"));
        assert_eq!(prefs.mine_threads, Prefs::default().mine_threads);
        assert_eq!(readable_prefs("{").network, Prefs::default().network);
    }

    /// The app reads the settings twice at its start, and the second time got the defaults.
    #[test]
    fn a_repaired_file_is_read_again() {
        let _guard = crate::paths::test_wallet_root_guard();
        let root = std::env::temp_dir().join(format!("nh-prefs-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        crate::paths::set_app_root_override(Some(root.clone()));
        fs::create_dir_all(prefs_path().parent().unwrap()).unwrap();
        fs::write(
            prefs_path(),
            r#"{"lightwalletUrl":"https://own.example","mineThreads":"many"}"#,
        )
        .unwrap();
        let first = load_prefs_checked();
        let second = load_prefs_checked();
        crate::paths::set_app_root_override(None);
        let _ = fs::remove_dir_all(&root);
        assert!(first.1 && !second.1);
        for (prefs, _) in [first, second] {
            assert_eq!(prefs.lightwallet_url, "https://own.example");
            assert!(prefs.use_tor && !prefs.use_nym && prefs.disable_direct_connection);
        }
    }

    #[test]
    fn default_strict_omr_only_is_off() {
        assert!(!default_strict_omr_only());
        assert!(!Prefs::default().strict_omr_only);
        assert!(!Prefs::default().disable_direct_connection);
        assert!(Prefs::default().use_tor);
        let parsed: Prefs = serde_json::from_str(
            r#"{"network":"testnet","lightwalletUrl":"http://127.0.0.1:9067","stratumUrl":"x","useTor":true,"torSocksPort":9150,"mineThreads":1,"chatNick":"n","birthdayHeight":0}"#,
        )
        .unwrap();
        assert!(!parsed.strict_omr_only);
        assert!(!parsed.disable_direct_connection);
    }
}
