# Nighthawk Desktop

<p align="center">
  <img src="docs/images/desktop-testnet.png" alt="Nighthawk Desktop wallet synced on DarkFi testnet" width="780">
</p>

Cross-platform desktop client for the **DarkFi** network — private wallet, encrypted DarkIRC chat, DAO governance, and Stratum mining built with **Lit** and **Tauri 2** on top of [`blackhawk`](https://github.com/nighthawk-apps/blackhawk).

**3.3.3** · `blackhawk` `0.4.8` @ `2339331` (proto `3.0.0`) · DarkFi pin `5d4ee050f` · Arti `0.49` · Aligns with Android `3.3.03`, iOS `3.3.03`, Moonshine `3.3.3`, and `darkfi-lightwalletd` `0.3.23`.

## Highlights

- **Full DarkFi surface:** **Chat · Wallet · DEX · DAO · Mine · Settings** — DRK and custom tokens, memos, DAO proposals/votes, verified in-chat payment receipts, and dotted `FlowSyncWave` progress.
- **Tor on by default:** Routes remote lightwalletd and DarkIRC traffic through embedded **Arti (Tor)** (Nym is the mobile default; its free quota is for small mobile transactions) with **Nym mixnet** switching, fail-closed leaf TLS pinning (`https://testnet.lightwalletd.com`, SHA-256 `929013608829dd48731021e49e08c09dfe8dbfed1d9022a14d4548799b6b2ff2`), and a persistent **Disable Direct Connections** lock.
- **Trial decryption default:** Compact-block scanning (`omit_omr_clues`, `1024`-block aligned buckets) runs by default; opt-in **UnifOMR v2** (recipient-signed clue directory, fixed-shape message PIR) is available in Settings. [`blackhawk`](https://github.com/nighthawk-apps/blackhawk#faster-trial-decryption) includes Zakura's [`zakura-pasta-curves`](https://crates.io/crates/zakura-pasta-curves) curve library for batched trial decryption (with AArch64 assembly on Apple Silicon), with a self-checked fallback to upstream `pasta_curves`.
- **Encrypted local vault:** AES-256-GCM vault (`vault.dat`) and encrypted address book backed by the OS keychain, separate testnet/mainnet data directories, and multi-wallet profiles.
- **Encrypted P2P chat:** In-process DarkIRC over Tor `.onion` or Nym with `ChaChaBox` DMs and optional **Double Ratchet (`NHDR1:`)** forward secrecy.
- **Phone-only for now:** **Nighthawk ID (`nhid1…`)** and **1:1 voice and video** ship in the Android and iOS wallets, not on desktop. Desktop verifies signed `nighthawk://card` contacts and hides call signaling from chat; when a phone contact calls, it shows a notice instead of ringing.

## Prerequisites

- **Rust** stable, **Node.js 22.6+**, and **`pnpm`**
- Sibling directory `../blackhawk` cloned with `--recursive` (provides `crates/blackhawk` and `third_party/darkfi` @ `5d4ee050f`)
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
