# Nighthawk Desktop

<p align="center">
  <img src="docs/images/desktop-testnet.png" alt="Nighthawk Desktop wallet synced on DarkFi testnet" width="780">
</p>

Cross-platform desktop client for the **DarkFi** network — private wallet, encrypted DarkIRC chat, DAO governance, and Stratum mining built with **Lit** and **Tauri 2** on top of [`blackhawk`](https://github.com/nighthawk-apps/blackhawk).

**3.5.1** · `blackhawk` `0.4.15` @ `7526604833` (proto `4.0.0`) · DarkFi pin `5d4ee050f` · Arti `0.49` · Aligns with Android `3.5.01`, iOS `3.5.01`, Moonshine `3.5.1`, and `darkfi-lightwalletd` `0.3.29`.

**Current status (2026-12-31):** GitHub release [`v3.5.1`](https://github.com/nighthawk-apps/nighthawk-desktop/releases/tag/v3.5.1) is the current desktop build. DarkFi is still testnet. The DEX tab is a placeholder. Desktop has no Nighthawk ID calls.

**Security review (2026-12-29):** a local review checked secret history, `cargo deny` advisories, CSP, and JIT entitlements. Mobile clients use [OWASP MASVS](https://mas.owasp.org/MASVS/); this desktop review used the same storage, crypto, network, and platform questions. This is not an OWASP certification.

## Highlights

- **Full DarkFi surface:** **Wallet · Chat · DEX · DAO · Mine · Settings** — DRK and custom tokens, memos, DAO proposals/votes, in-chat payment requests and receipts, and dotted `FlowSyncWave` progress. The DEX tab is a placeholder.
- **Tor on by default:** Routes remote lightwalletd and DarkIRC traffic through embedded **Arti (Tor)**. Android and iOS default to **Nym** because phone sessions are short and sized for Nym's free mixnet quota; desktop sessions stay open longer, keep syncing, and may mine, so Tor is the desktop default. Nym remains selectable in Settings. Fail-closed leaf TLS pinning (`https://testnet.lightwalletd.com`, SHA-256 `83d425ec954124cfc9e52e4d81068f63a696c817e591cae7361ef8d07f3513b1`) and a persistent **Disable Direct Connections** lock still apply.
- **Trial decryption default:** Compact-block scanning (`omit_omr_clues`, `1024`-block aligned buckets) runs by default; opt-in **UnifOMR v4** (`unifomr-v4`, designed for busy chains) is available in Settings. It uses a ~31.1 MiB daily session-key upload (quiet chains cost more total traffic than normal sync), returns up to 20 matches per window with an observable pause and trial-decryption recovery prompt on overflow, and uses a full-snapshot clue-key directory capped temporarily at 512 entries. DarkFi payments are **not** post-quantum. [`blackhawk`](https://github.com/nighthawk-apps/blackhawk#faster-trial-decryption) includes Zakura's [`zakura-pasta-curves`](https://crates.io/crates/zakura-pasta-curves) curve library for batched trial decryption (with AArch64 assembly on Apple Silicon), with a self-checked fallback to upstream `pasta_curves`.
- **Encrypted local vault:** AES-256-GCM vault (`vault.dat`) and encrypted address book backed by the system keychain, separate testnet/mainnet data directories, and multi-wallet profiles.
- **Encrypted P2P chat:** In-process DarkIRC over Tor `.onion` or Nym with `ChaChaBox` DMs and optional **Double Ratchet (`NHDR1:`)** forward secrecy. For verified `omr4` contacts, chat supports explicit clue-key sharing (`NHCLUE1:`, linking chat identity to the payment address) and locally verified payment notices (`NHPAY1:`) with zero targeted server requests.
- **Phone-only for now:** **Nighthawk ID (`nhid1…`)** and **1:1 voice and video** ship in the Android and iOS wallets, not on desktop. Desktop verifies signed `nighthawk://card` contacts and hides call signaling from chat; when a phone contact calls, it shows a notice instead of ringing.

## Prerequisites

- **Rust** stable, **Node.js 22.6+**, and **`pnpm`**
- Sibling directory `../blackhawk` cloned with `--recursive` (provides `crates/blackhawk` and `third_party/darkfi` @ `5d4ee050f`)
- macOS: Xcode 15+ / Command Line Tools
- Linux: the development packages listed in [`ci.yml`](.github/workflows/ci.yml), such as `libwebkit2gtk-4.1-dev` and `libdbus-1-dev`

On Linux the app needs a running keyring service: GNOME Keyring, KWallet or KeePassXC. It holds the key of the wallet.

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
cargo test --manifest-path src-tauri/Cargo.toml --lib
python3 scripts/check-docs.py
```

## Documentation

- [All documents](docs/README.md) · [Features](docs/app-features.md) · [Architecture](docs/Architecture.md) · [Security model](docs/security-threat-model.md)
- [Extended README](docs/readme-extended.md) — privacy design, build notes, bundled miner, data folders, Windows notes, and known issues
- [UnifOMR v4 spec](https://github.com/nighthawk-apps/darkfi-lightwalletd/blob/main/docs/unifomr-v4.md) · [DarkIRC testing](docs/darkirc-testing.md) · [Contributing](CONTRIBUTING.md)

## Related projects

[`blackhawk`](https://github.com/nighthawk-apps/blackhawk) · [`darkfi-lightwalletd`](https://github.com/nighthawk-apps/darkfi-lightwalletd) · [`moonshine`](https://github.com/nighthawk-apps/moonshine) · [`nighthawk-android-wallet`](https://github.com/nighthawk-apps/nighthawk-android-wallet) · [`nighthawk-ios-wallet`](https://github.com/nighthawk-apps/nighthawk-ios-wallet)

## License

See [`LICENSE`](LICENSE).
