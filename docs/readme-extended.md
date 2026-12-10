# Nighthawk Desktop — Extended Documentation

Detailed privacy architecture, product notes, workspace layout, mining sidecar, data paths, Windows runtime notes, and known issues moved out of [`README.md`](../README.md).

## Privacy architecture

- **Shielded-only ZK base layer (DarkFi Halo2):** Every transfer, custom token mint/send, and DAO governance action is shielded inside Halo2 zero-knowledge proofs against the global Merkle tree. Unlike Zcash, there are no transparent `t-addr` pools, no multi-pool value splits, and no TEX-style forced deshielding; unlike Monero (pre-FCMP++), anonymity sets are not limited to finite decoy ring signatures; unlike Namada/Penumbra/Pirate Chain, full-stack privacy spans wallet, DAO governance, and encrypted P2P chat.
- **Network privacy on by default:** Defaults to embedded **Arti (Tor)** (`use_tor = true`) with **Nym mixnet** switching, fail-closed leaf TLS pinning, private/link-local stratum host rejection (loopback allowed for local `darkfid`), and a persistent **Settings → Advanced → Disable Direct Connections** lock.
- **Private light-client sync:** Padded trial decryption runs by default; opt-in **UnifOMR v2 (Param2, ePrint 2026/910)** uses power-of-2 padded windows, a recipient-signed clue-key directory looked up by bucket, and fixed-shape message PIR (`FetchPirMessages`): one Round-2 request of the same size whether or not anything matched.
- **Encrypted P2P chat & vault hardening:** DarkIRC runs in-process with `ChaChaBox` DMs upgraded automatically for Nighthawk contacts via a wallet-level **Double Ratchet (`NHDR1:`)**; DM contacts register in-memory via `register_dm_contact` / `clear_dm_contacts` (no plaintext SQLite DM keys).

## Product & security notes

- **UI & theming:** Lit frontend (**Chat · Wallet · DEX · DAO · Mine · Settings**; wallet actions **Request · Receive · Send**). Cyberpunk is the default theme on light or dark systems (Void wallpaper anchored top-left); Paper matches Android/iOS Light graphite accents; typography uses DejaVu Sans Mono, Source Sans 3, Outfit, and IBM Plex Mono.
- **Shared `blackhawk` core:** Uses `../../blackhawk/crates/blackhawk` (`features = ["wallet", "darkirc", "nym"]`). Sent-tx session cache is FIFO-capped at 10,000; reorg `txs_affected` reflects wallet history rows (`block_height > rewind`). Light-sync polls continuously from `main-app`; **Send** reports **Broadcasted** only after `GetTransaction` confirms mempool inclusion.
- **Instant sync & proto lockstep:** Authenticated `TreeState` checkpoint restore, real birthday clamping, UnifOMR pipelining, and ZKAS caching ([`docs/instant-sync-strategy.md`](instant-sync-strategy.md)). Expects lightwalletd proto `2.2.0`; major-version mismatches surface a warning banner.
- **Vault & address book:** Local AES-256-GCM vault (`vault.dat`) and encrypted `address_book.db` (fails closed without plaintext fallback; preserves case-sensitive Base58 addresses), keyed via the OS keychain (macOS Keychain / Windows Credential Manager / Linux Secret Service). Auto-unlock without an app PIN is intentional — treat the OS user account and keychain as the unlock boundary.
- **Per-wallet isolation:** Separate data directories per `testnet` / `mainnet` and multi-wallet profiles; wallet, chat, and vault commands target the currently open wallet handle.

## Repository layout & build mirrors

Path dependencies in `src-tauri/Cargo.toml` expect sibling directory names (`../../blackhawk/crates/blackhawk`):

```text
parent/
  blackhawk/                  # standalone FFI + UnifOMR core + third_party/darkfi (required)
  nighthawk-desktop/          # this repo
  darkfi-lightwalletd/        # optional local lightwalletd
  nighthawk-android-wallet/
  nighthawk-ios-wallet/
  moonshine/
```

`src-tauri/Cargo.lock` is committed for reproducible release builds. Cargo git dependencies avoid `git.dark.fi` (HTTP 504):

| Crate | Mirror |
|---|---|
| `kvdb-overlay` `accd2689` | `https://gitlab.com/nighthawk24/kvdb-overlay` |
| RandomX `0e31d5a` | `https://codeberg.org/darkrenaissance/RandomX` |
| `rust-url` branch `v258` | `https://github.com/darkrenaissance/rust-url` |

Build notes:
- Without `CI=true`, `bundle_dmg.sh` drives Finder via AppleScript and fails in headless shells; use `CI=true pnpm tauri build` or `pnpm tauri build --bundles app`.
- Host checks after `blackhawk` FFI updates: `cargo test --manifest-path src-tauri/Cargo.toml --release && cargo build --manifest-path src-tauri/Cargo.toml --release`.

## `xmrig` sidecar & Mine tab

The app bundles its own build of [XMRig](https://github.com/xmrig/xmrig) 6.27.0 (GPL-3.0) for each platform under `src-tauri/binaries/`:
- `xmrig-aarch64-apple-darwin`
- `xmrig-x86_64-apple-darwin`
- `xmrig-x86_64-unknown-linux-gnu`
- `xmrig-x86_64-pc-windows-msvc.exe`

`scripts/build-xmrig.sh` builds them from the upstream release source. Each sidecar runs on a stock macOS 11+, Linux x86_64 or Windows 10+ system with nothing else installed:
- Donation is compiled out. Upstream release binaries always donate at least 1% (`kMinimumDonateLevel = 1`) and ignore the app's `donate-level: 0`, which opens a second connection to the XMRig pool.
- libuv, hwloc and OpenSSL are built from pinned, SHA-256-checked sources and linked statically. The Linux sidecar is fully static (musl); the Windows sidecar only loads system DLLs.
- The OpenCL and CUDA backends and the MSR driver are left out. The Mine tab mines on the CPU only.

```bash
./scripts/build-xmrig.sh                  # macOS host: both Mac sidecars
./scripts/build-xmrig.sh x86_64-unknown-linux-gnu x86_64-pc-windows-msvc   # needs podman or docker
```

The script checks each sidecar's linked libraries and, where the host can run it, that it reports `DONATE 0%`. The `xmrig sidecars` workflow runs the same script on GitHub and lists each rebuilt hash next to the committed one. The committed sidecars are that workflow's artifacts, so their hashes match its run summary.

The Mine tab verifies every binary against the SHA-256 allowlist in `src-tauri/src/commands/mining.rs` and never falls back to a system `xmrig`. After a rebuild, update that list with the hashes the script prints, including the universal macOS one. Payouts go to `primary_deposit_address`; Stratum URL is configurable in Settings (`:18347` testnet / `:8347` mainnet).

## Data paths (macOS)

`~/Library/Application Support/nighthawk-app-desktop/`:
- `prefs.json`
- `{testnet,mainnet}/wallet.db` (turso + aegis256; wipe after DarkFi pin bumps that change wallet format)
- `{testnet,mainnet}/cache/`
- `{testnet,mainnet}/darkirc_db/`
- `vault.meta.json` + `vault.dat` (AES-256-GCM; master key in OS keychain)

Changing lightwalletd URL, TLS pin, Tor/Nym mode, or network closes the open wallet handle — reopen the wallet after Save.

## Windows runtime notes

Desktop invokes only outbound client paths in `blackhawk` (gRPC lightwallet sync + outbound DarkIRC P2P). Server-side POSIX `libc::E*` accept loops in upstream `darkfi` are unreachable. Outbound TCP `connect()` handles both `EINPROGRESS` and `WouldBlock` (`WSAEWOULDBLOCK`). On IPv4-only Windows hosts in clearnet Direct mode, IPv6 seed addresses fall back cleanly to IPv4 (Tor and Nym modes dial local IPv4 `127.0.0.1` SOCKS5 proxies directly).

## Known issues

1. Experimental UnifOMR is **off** by default (padded trial decryption). Clue-less payments from `drk` or Moonshine sync via trial decrypt; enabling UnifOMR requires both wallets registered on the same lightwalletd.
2. git.dark.fi does not publish the Nighthawk DarkFi pin — use the `blackhawk` submodule pin (`8d2a24c48`, `nighthawk24/darkfi` `nighthawk-testnet`) and the mirrors listed above.
