# Nighthawk Desktop

<p align="center">
  <img src="docs/images/desktop-testnet.png" alt="Nighthawk Desktop wallet synced on DarkFi testnet" width="780">
</p>

Cross-platform desktop client for the **DarkFi** network — private wallet, encrypted DarkIRC chat, DAO governance, and Stratum mining built with **Lit** and **Tauri 2** on top of [`blackhawk`](https://github.com/nighthawk-apps/blackhawk).

**3.2.9** · `blackhawk` `0.4.4` (proto `2.2.0`) · DarkFi pin `b87318e80` · Arti `0.48` · Aligns with Android `3.2.06`, iOS `3.2.06`, Moonshine `3.2.6`, and `darkfi-lightwalletd` `0.3.18`.

## Highlights

- **Full DarkFi surface:** **Chat · Wallet · DEX · DAO · Mine · Settings** — DRK and custom tokens, memos, DAO proposals/votes, verified in-chat payment receipts, and dotted `FlowSyncWave` progress.
- **Tor on by default:** Routes remote lightwalletd and DarkIRC traffic through embedded **Arti (Tor)** with **Nym mixnet** switching, fail-closed leaf TLS pinning (`https://testnet.lightwalletd.com`, SHA-256 `929013608829dd48731021e49e08c09dfe8dbfed1d9022a14d4548799b6b2ff2`), and a persistent **Disable Direct Connections** lock.
- **Trial decryption default:** Compact-block scanning (`omit_omr_clues`, `1024`-block aligned buckets) runs by default; opt-in **UnifOMR v2 + streaming Batch PIR** is available in Settings.
- **Encrypted local vault:** AES-256-GCM vault (`vault.dat`) and encrypted address book backed by the OS keychain, separate testnet/mainnet data directories, and multi-wallet profiles.
- **Encrypted P2P chat:** In-process DarkIRC over Tor `.onion` or Nym with `ChaChaBox` DMs and optional **Double Ratchet (`NHDR1:`)** forward secrecy.
- **Experimental (test builds):** **Nighthawk ID (`nhid1…`)** and **1:1 voice and video**, same design as the phone wallets. The ID is derived from the wallet seed and is separate from spend keys. Call setup rides an encrypted DarkIRC DM. Audio and video are encrypted on the two ends and use a TURN relay by default. Direct media is opt-in and shows your IP to the peer. Device media is not verified yet.

## Prerequisites

- **Rust** stable, **Node.js 22.6+**, and **`pnpm`**
- Sibling directory `../blackhawk` cloned with `--recursive` (provides `crates/blackhawk` and `third_party/darkfi` @ `b87318e80`)
- macOS: Xcode 15+ / Command Line Tools

## Quick start

```bash
# One-time on a fresh blackhawk checkout: compile DarkFi event_graph .zk.bin proofs
(cd ../blackhawk/third_party/darkfi && cargo build --release -p zkas && for zk in src/event_graph/proof/*.zk; do ./target/release/zkas "$zk" -o "${zk}.bin"; done)

pnpm install
pnpm tauri dev

# Build .app bundle without Finder DMG scripting (CI / headless shells)
CI=true pnpm tauri build

# Checks & tests
npx tsc --noEmit && pnpm test && pnpm build
cargo test --manifest-path src-tauri/Cargo.toml
```

## Documentation

- [Extended README](docs/readme-extended.md) — privacy architecture, vault & security details, repo layout, DarkFi git mirrors, `xmrig` sidecar, data paths, Windows notes, and known issues
- [Instant sync checkpoints](docs/instant-sync-strategy.md) · [UnifOMR limits](docs/unifomr_mvp_limits.md) · [DarkIRC testing](docs/darkirc-testing.md) · [Contributing](CONTRIBUTING.md)

## Related projects

[`blackhawk`](../blackhawk) · [`darkfi-lightwalletd`](../darkfi-lightwalletd) · [`moonshine`](../moonshine) · [`nighthawk-android-wallet`](../nighthawk-android-wallet) · [`nighthawk-ios-wallet`](../nighthawk-ios-wallet)

## License

See [`LICENSE`](LICENSE).
