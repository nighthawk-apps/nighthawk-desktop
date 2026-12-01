use crate::paths::{Network, prefs_path};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prefs {
    pub network: Network,
    /// Alias keeps older on-disk `prefs.json` (snake_case) loadable.
    #[serde(alias = "lightwallet_url")]
    pub lightwallet_url: String,
    #[serde(alias = "darkfid_rpc_url")]
    pub darkfid_rpc_url: Option<String>,
    #[serde(alias = "stratum_url")]
    pub stratum_url: String,
    #[serde(alias = "use_tor")]
    /// Route wallet sync + chat through the embedded arti Tor client.
    /// Default ON (privacy-first production default); localhost endpoints
    /// always connect directly.
    pub use_tor: bool,
    #[serde(alias = "tor_socks_port")]
    pub tor_socks_port: u16,
    #[serde(default, alias = "use_nym")]
    pub use_nym: bool,
    #[serde(default = "default_nym_socks_port", alias = "nym_socks_port")]
    pub nym_socks_port: u16,
    #[serde(alias = "mine_threads")]
    pub mine_threads: u32,
    #[serde(alias = "chat_nick")]
    pub chat_nick: String,
    #[serde(alias = "birthday_height")]
    pub birthday_height: i64,
    /// Hex-encoded SHA-256 of LWD leaf cert DER (required for remote HTTPS).
    #[serde(default, alias = "lightwallet_tls_pin_sha256")]
    pub lightwallet_tls_pin_sha256: Option<String>,
    /// Fee preference: economy | normal | priority (UI multiplier; protocol fee is authoritative).
    #[serde(default = "default_fee_tier", alias = "fee_tier")]
    pub fee_tier: String,
    /// Active multi-wallet profile id (`default` = legacy app-root layout).
    #[serde(default = "default_wallet_id", alias = "active_wallet_id")]
    pub active_wallet_id: String,
    /// Experimental UnifOMR. Default false: padded trial decryption.
    /// Not maintained until DarkFi mainnet contracts are live.
    #[serde(default = "default_strict_omr_only", alias = "strict_omr_only")]
    pub strict_omr_only: bool,
    /// Permanently disable clearnet Direct fallback in Settings -> Advanced. Default false.
    #[serde(default, alias = "disable_direct_connection")]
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

/// Retired Mac Studio ngrok preset. A saved copy is rewritten to the Cloudflare testnet.
const RETIRED_NGROK_LWD: &str = "https://epidermis-sandbox-marshland.ngrok-free.dev";

pub(crate) fn normalize_loaded_prefs(mut prefs: Prefs) -> Prefs {
    migrate_retired_ngrok_endpoint(&mut prefs);
    if prefs.disable_direct_connection && !prefs.use_tor && !prefs.use_nym {
        prefs.use_tor = true;
    }
    prefs
}

fn migrate_retired_ngrok_endpoint(prefs: &mut Prefs) {
    let trimmed = prefs.lightwallet_url.trim().trim_end_matches('/');
    let host_only = trimmed.strip_suffix(":443").unwrap_or(trimmed);
    if !host_only.eq_ignore_ascii_case(RETIRED_NGROK_LWD) {
        return;
    }
    let testnet = Network::Testnet;
    prefs.lightwallet_url = testnet.default_lwd().to_string();
    prefs.lightwallet_tls_pin_sha256 = testnet.default_lwd_tls_pin().map(str::to_string);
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

    #[test]
    fn retired_ngrok_endpoint_migrates_to_cloudflare_testnet() {
        for raw in [
            format!("{RETIRED_NGROK_LWD}/"),
            "HTTPS://EPIDERMIS-SANDBOX-MARSHLAND.NGROK-FREE.DEV:443/".to_string(),
        ] {
            let prefs = Prefs {
                lightwallet_url: raw,
                lightwallet_tls_pin_sha256: Some("d8163009deadbeef".into()),
                ..Default::default()
            };
            let loaded = normalize_loaded_prefs(prefs);
            assert_eq!(loaded.lightwallet_url, Network::Testnet.default_lwd());
            assert_eq!(
                loaded.lightwallet_tls_pin_sha256.as_deref(),
                Network::Testnet.default_lwd_tls_pin()
            );
        }

        let custom = Prefs {
            lightwallet_url: "https://example.test:9067".into(),
            lightwallet_tls_pin_sha256: Some("deadbeef".into()),
            ..Default::default()
        };
        let loaded_custom = normalize_loaded_prefs(custom);
        assert_eq!(loaded_custom.lightwallet_url, "https://example.test:9067");
        assert_eq!(
            loaded_custom.lightwallet_tls_pin_sha256.as_deref(),
            Some("deadbeef")
        );
    }
}
