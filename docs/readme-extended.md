# Nighthawk Desktop — extended documentation

Privacy design, build notes, the bundled miner, data folders, Windows notes and known issues that do not fit in the [`README.md`](../README.md).

## Privacy architecture

- **Shielded-only ZK base layer (DarkFi Halo2):** Every transfer, custom token mint/send, and DAO governance action is shielded inside Halo2 zero-knowledge proofs against the global Merkle tree. Unlike Zcash, there are no transparent `t-addr` pools, no multi-pool value splits, and no TEX-style forced deshielding; unlike Monero (pre-FCMP++), anonymity sets are not limited to finite decoy ring signatures; unlike Namada/Penumbra/Pirate Chain, full-stack privacy spans wallet, DAO governance, and encrypted P2P chat.
- **Network privacy on by default:** Defaults to embedded **Arti (Tor)** (`use_tor = true`) with **Nym mixnet** switching, fail-closed leaf TLS pinning, private/link-local stratum host rejection (loopback allowed for local `darkfid`), and a persistent **Settings → Advanced → Disable Direct Connections** lock. Android and iOS default to Nym; desktop defaults to Tor because a desktop session stays open longer than a phone session and is not sized around Nym's free mobile quota. Both routes remain selectable in Settings.
- **Private light-client sync:** Padded trial decryption runs by default; opt-in **UnifOMR v4** (`unifomr-v4`, Param2 + compact packed-payload BFV PIR) is built for busy chains. It uses aligned closed windows with at least 2,560 clue outputs (downloading ~0.90 MiB per 4,096-output window vs 1.9 MB normal sync), uploads ~31.1 MiB of session keys daily (quiet chains cost more total traffic than normal sync), returns up to 20 matches per window with an observable pause and trial-decryption recovery prompt on overflow, and uses a full-snapshot clue-key directory temporarily capped at 512 entries (with chat-shared clue keys working beyond that limit). DarkFi payments themselves use Pasta elliptic curves and are **not** post-quantum.
- **Encrypted P2P chat & vault hardening:** DarkIRC runs in-process with `ChaChaBox` DMs upgraded automatically for Nighthawk contacts via a wallet-level **Double Ratchet (`NHDR1:`)**; verified `omr4` contacts support core-managed `NHCLUE1:` clue-key sharing (only on explicit user action or payment request) and `NHPAY1:` payment notices verified locally against normal sync with zero targeted RPCs. DM contacts register in-memory via `register_dm_contact` / `clear_dm_contacts` (no plaintext SQLite DM keys).

## Product & security notes

- **UI & theming:** Lit frontend (**Wallet · Chat · DEX · DAO · Mine · Settings**; wallet actions **Send · Receive · Request**). Cyberpunk, neon chalk on a blackboard, is the default theme on light or dark systems; the canonical dark theme is **Stealth**; Paper is the same colors in pencil on a warm sheet; typography uses DejaVu Sans Mono, Source Sans 3, Outfit, and IBM Plex Mono.
- **Shared `blackhawk` core:** Uses `../../blackhawk/crates/blackhawk` (`features = ["wallet", "darkirc", "nym"]`). Sent-tx session cache is FIFO-capped at 10,000; reorg `txs_affected` reflects wallet history rows (`block_height > rewind`). Light-sync polls continuously from `main-app`; **Send** reports **Broadcasted** only after `GetTransaction` confirms mempool inclusion.
- **Instant sync & proto lockstep:** A new wallet starts at a recent checkpoint instead of block 0, and a restored one at its birthday height. Expects lightwalletd proto `4.0.0`; major-version mismatches surface a warning banner.
- **Vault & address book:** Local AES-256-GCM vault (`vault.dat`) and encrypted `address_book.db` (fails closed without plaintext fallback; preserves case-sensitive Base58 addresses), keyed via the system keychain (macOS Keychain, Windows Credential Manager, or the Secret Service on Linux, which GNOME Keyring, KWallet and KeePassXC provide). Auto-unlock without an app PIN is intentional — treat the OS user account and keychain as the unlock boundary.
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

`src-tauri/Cargo.lock` is committed for reproducible release builds. Cargo git dependencies use mirrors instead of `git.dark.fi`:

| Crate | Mirror |
|---|---|
| `kvdb-overlay` `accd2689` | `https://gitlab.com/nighthawk24/kvdb-overlay` |
| `rust-url` branch `v258` | `https://github.com/darkrenaissance/rust-url` |

Build notes:
- Without `CI=true`, `bundle_dmg.sh` drives Finder via AppleScript and fails in headless shells; use `CI=true pnpm tauri build` or `pnpm tauri build --bundles app`.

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

## Data folders

| System | Folder |
|---|---|
| macOS | `~/Library/Application Support/nighthawk-app-desktop/` |
| Linux | `~/.local/share/nighthawk-app-desktop/` |
| Windows | `%APPDATA%\nighthawk-app-desktop\` |

| File | Contents |
|---|---|
| `prefs.json`, `wallets.json` | Settings and the list of wallet profiles. No secrets |
| `vault.dat`, `vault.meta.json` | Recovery phrase, AES-256-GCM. The key is in the system keychain |
| `{testnet,mainnet}/wallet.db` | Wallet database (turso, AEGIS-256) |
| `{testnet,mainnet}/cache/`, `{testnet,mainnet}/darkirc_db/` | Block cache and public chat messages |
| `address_book.db`, `dm_*.sealed`, `nhid.sealed` | Saved addresses, chat keys and contacts, private messages (the last 200 per contact, and unsent ones). All encrypted |
| `wallets/<id>/` | The same files for every further wallet profile |
| `*.lost-key` | Files from before a recovery, which their lost key would be needed for |

## When the key of the wallet is lost

The app then says so and offers **Restore from seed**. Enter the 22 words of that wallet: the app checks that they open the existing database, and keeps history and settings. Saved addresses cannot be recovered, because their key is lost too.

This affected every Linux user up to 3.3.4. Those versions kept the key in the kernel keyring, which is empty after a restart. A newer version moves a key that is still there to the keyring service.

Changing lightwalletd URL, TLS pin, Tor/Nym mode, or network closes the open wallet handle — reopen the wallet after Save.

## Windows runtime notes

Desktop invokes only outbound client paths in `blackhawk` (gRPC lightwallet sync + outbound DarkIRC P2P). Server-side POSIX `libc::E*` accept loops in upstream `darkfi` are unreachable. Outbound TCP `connect()` handles both `EINPROGRESS` and `WouldBlock` (`WSAEWOULDBLOCK`). On IPv4-only Windows hosts in clearnet Direct mode, IPv6 seed addresses fall back cleanly to IPv4 (Tor and Nym modes dial local IPv4 `127.0.0.1` SOCKS5 proxies directly).

## Known issues

1. UnifOMR v4 is **off** by default. It targets busy chains (~31.1 MiB daily session-key upload, so quiet chains cost more total traffic than normal sync), returns up to 20 matches per window and pauses visibly on overflow (observable by the server, as is a recovery download), and uses a clue-key directory temporarily capped at 512 entries. Payments from `drk`, senders without clues, or another server stay invisible until a sync with trial decryption. DarkFi payments are not post-quantum.
2. git.dark.fi does not publish the Nighthawk DarkFi pin — use the `blackhawk` submodule pin (`5d4ee050f`, `nighthawk24/darkfi` `nighthawk-testnet`) and the mirrors listed above.
