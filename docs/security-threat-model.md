# Nighthawk Desktop — Security Threat Model

This document describes the security architecture, trust boundaries, concrete mitigations, known tradeoffs, and non-goals of **Nighthawk Desktop** (`nighthawk-app-desktop`).

## 1. Architecture & Trust Boundaries

Nighthawk Desktop is a **Tauri 2** application consisting of:

- **WebView UI (`src/web/`):** Lit TypeScript frontend bundled by Vite. `withGlobalTauri` is disabled (`src-tauri/tauri.conf.json`), and all privileged operations cross the explicit Tauri IPC command boundary (`src-tauri/src/lib.rs`).
- **Rust Backend (`src-tauri/src/`):** Manages local encrypted storage, preferences, multi-wallet profiles, IPC validation, `xmrig` sidecar verification/lifecycle, and calls into the shared [`blackhawk`](https://github.com/nighthawk-apps/blackhawk) core (`wallet`, `darkirc`, `nym` features) and `blackhawk-pq` (ML-KEM-768).
- **WebView CSP (`src-tauri/tauri.conf.json`):**
  ```text
  default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'
  ```
  Remote scripts, object embeds, and direct WebView network egress (`connect-src 'self'`) are blocked; all remote network I/O is mediated by Rust (`blackhawk`) or the verified `xmrig` sidecar.
- **Local Unlock Boundary:** Desktop intentionally auto-unlocks the vault on launch without an app-level PIN (`has_pin` is always `false`). The OS user session and OS keychain are the local unlock boundary.

## 2. At-Rest Storage & OS Keychain Isolation

Sensitive files are written atomically with mode `0600` on Unix (`src-tauri/src/paths.rs:write_atomic`) and isolated per wallet profile (`wallets.rs`) and per network (`testnet` / `mainnet`):

- **Wallet Vault (`src-tauri/src/secure_store.rs`):**
  - `vault.dat` stores the wallet mnemonic and deterministic `wallet_pass` of the wallet database encrypted with AES-256-GCM.
  - The 32-byte master key lives in the OS keychain (`keychain.rs`: macOS Keychain, Windows Credential Manager, or the Secret Service on Linux) under a profile-scoped account (`com.nighthawkapps.desktop.vault` / `master_key:<hash>`), verified via read-back on creation.
  - Creating or updating a vault **requires** the OS keychain (refusing plaintext `vault.key` fallback beside ciphertext). Legacy PBKDF2 vaults migrate atomically to the keychain on unlock, restoring original bytes on failure.
  - Missing or locked keychain keys fail closed on read rather than minting a replacement key. The app tells the two apart: a locked keychain asks to be unlocked, a lost key asks for the 22 words.
  - Recovery with the 22 words changes nothing unless they open the wallet database that is already there, and keeps the old vault files as `*.lost-key`. Without a database it runs only when the keychain answers that the key is gone. A keychain entry that this build may not read is replaced only when the keychain takes a new entry, never while it is locked.
  - Linux versions up to 3.3.4 kept the key in kernel memory, where a restart erased it. Such a key is moved to the Secret Service when it is read, and deleting a wallet removes both copies.
  - In-memory session secrets and mnemonic/passphrase buffers use `ZeroizeOnDrop`.
- **Address Book (`src-tauri/src/address_book.rs`):**
  - `address_book.db` is AES-256-GCM encrypted under a profile-scoped OS keychain key (`com.nighthawkapps.desktop.addressbook`).
  - Reads never create or overwrite keychain entries; locked or missing keychain state fails closed without plaintext fallback.
- **DM Keys, Contacts, Outbox & History (`src-tauri/src/dm_store.rs`, `src-tauri/src/dm_outbox.rs`, `src-tauri/src/dm_history.rs`):**
  - `dm_keypair.sealed`, `dm_contacts.sealed`, `nhid.sealed`, `dm_legacy.sealed`, `dm_outbox.sealed` and `dm_history.sealed` are AES-256-GCM encrypted under domain-separated SHA-256 keys derived from the unlocked `wallet_pass`.
  - DM contacts are registered in-memory via `register_dm_contact` and cleared on wallet close/switch/wipe (`clear_dm_contacts`).
- **Multi-Wallet Profiles (`src-tauri/src/wallets.rs`):**
  - Profile IDs are strictly validated (`default` or `w<digits>[_<hex>]`); profile removal canonicalizes paths and verifies containment under `wallets/` before deleting profile directories and profile-scoped keychain entries.
- **WebView `localStorage`:**
  - Holds only non-secret UI preferences (theme, locale, sounds, FUD offer queue, and random DM delivery ack IDs under `nh.chat.deliveredIds`). Wallet wipe (`settings-screen.ts:wipe`) removes `nighthawk-fud-queue` and `nh.chat.deliveredIds` alongside backend `wipe_wallet`.

## 3. Network Privacy & Clearnet Fail-Closed Guarantees

- **Private Transport Default:** Embedded **Arti (Tor)** is enabled by default (`use_tor = true`); **Nym mixnet** is selectable in Settings. If `prefs.json` is corrupt or unreadable (`prefs.rs:load_prefs_checked`), the app backs it up and fails closed to Tor with `disable_direct_connection = true`.
- **Why Desktop defaults to Tor while mobile defaults to Nym:** Android and iOS default to Nym because a phone session is typically short, on a metered radio, and sized around small wallet and chat transactions that fit Nym's free mixnet quota. Desktop stays on longer, syncs continuously, and can run remote Stratum mining and DarkIRC at the same time, so Tor is the default private route that does not depend on that mobile quota. Both Tor and Nym remain selectable in Settings on every client; neither default is a lock. Direct clearnet stays off unless the user chooses it, and **Disable Direct Connections** still blocks it.
- **UnifOMR v4 Sync & Tradeoffs (`prefs.unif_omr_v4`, `wallet-screen.ts`):**
  - Padded trial decryption is the default and recovery path; UnifOMR v4 (`unifomr-v4`, proto `4.0.0`) is opt-in and never falls back to trial decryption automatically (errors and overflows halt with `status == "Error"`).
  - UnifOMR v4 returns up to **20 matches per window** (`PIR_MATCH_CAP = 20`). When more arrive or placement fails, the wallet credits only complete blocks below `omr_overflow_height`, halts visibly, and prompts the user to switch to padded trial decryption. The pause and any subsequent recovery download are **observable** by the server.
  - Session keys add **~31.1 MiB/day** of upload over Nym or Tor, so quiet chains cost more total traffic than normal sync. The full-snapshot clue-key directory is temporarily capped at **512 entries**; chat-shared clue keys keep working when the directory is full.
  - **Not post-quantum payments:** DarkFi's Money contract uses Pasta elliptic curves (ECDLP) for payment keys, note encryption, Schnorr signatures, and Halo2 proofs. UnifOMR v4 (RLWE) and Double Ratchet/TLS (ML-KEM-768 hybrid) provide lattice-based privacy for detection and transport, **not** post-quantum payment security.
- **`Disable Direct Connections` Lock (`prefs.disable_direct_connection`):**
  - Synchronized to `blackhawk::transport_manager::set_direct_disabled` at startup (`lib.rs`) and on `set_prefs`, serialized with wallet, chat, and mining transitions via `AppState.lifecycle_lock`.
  - Blocks clearnet `Direct` mode across lightwallet sync, `chat_start`, `chat_retry_direct` (re-checked before and after stopping DarkIRC, clearing `CHAT_SESSION_DIRECT`), remote Stratum mining, and `open_external_url` (refusing to launch an external clearnet browser).
  - Clearnet chat fallback (`chat_retry_direct`) is never triggered automatically by a timer — it requires explicit user action and is refused whenever direct connections are disabled.
- **Endpoint Validation & SSRF Defenses (`settings.rs`, `mining.rs`, `mod.rs`):**
  - Remote lightwalletd URLs must use `https://` on allowlisted ports (`9067`, `9068`, `443`), reject private/link-local/RFC 1918/ULA addresses (loopback cleartext is permitted for local `lightwalletd`), and support fail-closed SHA-256 leaf TLS pinning (`lightwallet_tls_pin_sha256`).
  - `darkfid_rpc_url` is restricted strictly to loopback addresses.
  - Stratum mining hosts reject private/link-local/ULA targets while allowing loopback for local `darkfid` mining.
  - **Direct lightwalletd dials are pinned at connect time (`commands/direct_pin.rs`):** opening a wallet, recovering it, and saving settings never query DNS, so a Direct wallet opens offline. When blackhawk dials a remote hostname directly, desktop routes it through a loopback SOCKS5 proxy that resolves the name once, refuses a failed lookup or any loopback, private, link-local, or unspecified answer, and connects to one of the checked addresses. The hostname stays in the URL, so TLS SNI and the certificate pin still use it, and a later DNS answer cannot redirect the connection (DNS rebinding).
  - **Mining pool TLS (`prefs.stratum_tls_fingerprint_sha256`):** before starting `xmrig` for a Direct pool, desktop resolves the pool hostname and refuses a blocked answer. `xmrig` then resolves the name again itself. Setting the optional pool TLS fingerprint passes it to `xmrig` as `tls-fingerprint`, so a pool whose certificate differs is refused. **Remaining risk:** when no fingerprint is set, `xmrig` accepts any pool certificate, so a DNS answer that changes after desktop's check can still steer the miner to another host. Mining sends the wallet address and shares, not keys.

## 4. `xmrig` Sidecar Verification & Entitlement Isolation

- **Source-Built Sidecars:** Bundled XMRig 6.27.0 binaries under `src-tauri/binaries/` are built from pinned upstream sources via `scripts/build-xmrig.sh` with the developer donation compiled out (`DONATE 0%`), CPU-only backends, and static dependencies. `mining.rs` never falls back to a system `xmrig` in `$PATH`.
- **Pre-Spawn Integrity Check (`src-tauri/src/commands/mining.rs`):**
  - On macOS signed releases, `macos_codesign_verify_strict` verifies the resolved sidecar against the running app's Apple Team ID (`codesign --verify --strict -R ...`).
  - On Linux, Windows, and unsigned/ad-hoc macOS builds, `verify_xmrig_hash` compares the exact resolved binary's SHA-256 against `XMRIG_SHA256_ALLOWLIST` (plus compile-time `NIGHTHAWK_XMRIG_SHA256` for ad-hoc macOS release builds).
- **Isolated macOS JIT Entitlement:**
  - `src-tauri/Entitlements.plist` (main Nighthawk app) contains **no** `com.apple.security.cs.allow-jit`.
  - RandomX JIT requires `com.apple.security.cs.allow-jit`, which is placed **only** in `src-tauri/Entitlements-xmrig.plist`. `.github/workflows/release.yml` re-signs the `xmrig` sidecar with `Entitlements-xmrig.plist`, re-seals the `.app` without `--deep`, and fails the build if `allow-jit` appears on the main binary.
- **Process Lifecycle:** `mine_start` and `mine_stop` serialize through `AppState.lifecycle_lock` (with `mine_stop` killing any active `xmrig` child immediately before acquiring the lock to finalize cleanup); `xmrig` is terminated on `mine_stop`, transport/stratum/network/profile changes, wallet wipe, and `RunEvent::Exit`.

## 5. `ALLOW_UNAUTH_SOCKS_FOR_MINER` Local-Process Tradeoff

- By default, `blackhawk`'s in-process Tor/Nym local SOCKS5 proxy enforces strict **RFC 1929 (`0x02`)** username/password authentication (`socks_method_strict`) so unrelated local processes cannot silently ride the wallet's SOCKS5 port.
- Because XMRig's Stratum SOCKS5 client does not implement RFC 1929 authentication, `mine_start` enables `blackhawk::transport_manager::set_allow_unauth_socks_for_miner(true)` (allowing `0x00` NO_AUTH fallback on `127.0.0.1`) **only** right before spawning `xmrig` for a remote Stratum pool, and resets it to `false` on spawn failure, unexpected slot collision, when the miner stops (`mine_stop`, preference/network/profile changes, wipe, or app exit), or when `mine_status` observes and reaps an exited child (`try_wait()` / `MinerHandle::drop`).
- **Security Tradeoff:** While remote-pool mining is active (and, if `xmrig` exits unexpectedly, until `mine_status` observes the exit or the miner is stopped), another process running on the same local machine can connect to Nighthawk's loopback Tor/Nym SOCKS5 proxy without RFC 1929 credentials. This does **not** expose wallet secrets, keys, or RPC access, and loopback Stratum mining never enables the flag.

## 6. Chat Cryptography & Signed Contact Cards

- **Encrypted DMs:** DarkIRC DMs use `ChaChaBox` upgraded automatically for Nighthawk contacts to a post-quantum **Double Ratchet (`NHDR1:`)** with ML-KEM-768 (`blackhawk-pq`).
- **Signed Contact Card Verification (`src-tauri/src/commands/chat.rs`, `dm_store.rs`):**
  - Pasted `nighthawk://card?` URIs and JSON cards are verified via `blackhawk::parse_contact_card` (Ed25519 signature check) and fail closed on missing or invalid signatures.
  - Unsigned `nighthawk://contact?` links are rejected. Raw 32-byte Base58 keys remain supported only for plain stock DarkIRC contacts.
  - Same-key renames preserve verified ML-KEM-768 keys; a corrupted stored ML-KEM key refuses registration rather than silently downgrading to non-PQ saltbox.
  - Incoming mobile call signaling frames (`NHCALL<version>:`) are stripped from chat display; a fresh offer is declined once, in the caller's version.
- **Verified Card Metadata & Wallet Frames (`NHCLUE1:`, `NHPAY1:`):**
  - Desktop persists `nhid`, `dm_epoch`, `signature_verified`, and `capabilities` (including `"omr4"`) only from Ed25519-verified signed contact cards. Unsigned imports never receive `"omr4"`, `"pq"`, `nhid`, or `pq_public_b64`, and key rotation replaces those fields outright.
  - `NHCLUE1:` clue-key sharing links a chat identity (`NHID` / DM key) to a DarkFi payment address, so desktop calls `share_clue_key` only when the user sends a payment request inside an `omr4` Double Ratchet DM or clicks **Share Private Pay Key** after confirming the privacy note. Raw `NHCLUE1:` strings are dropped in `TauriChatCb` and never stored in `dm_history.sealed` or emitted to the WebView.
  - User-entered messages (and `/msg` bodies) starting with `NHCLUE1:` or `NHPAY1:` are refused in both `chat_send` and `chat-screen.ts`.
  - `NHPAY1:` payment notices are verified strictly locally via `payment_notice` against normal sync state (zero targeted RPCs); `claimed_tx_hash` is kept collapsed and explicitly labeled unverified. History rows learned solely from a notice use `tx_hash = "notice:<coin>"` and are never shown as DarkFi transaction IDs or passed to memo/recipient lookups. Legacy `nh-receipt:v1` messages remain read-only and carry the **Unverified chat status** badge.

## 7. Non-Goals & Out-of-Scope Threats

Nighthawk Desktop does **not** defend against:

- **Compromised Host or Local OS User Account:** Malware, debuggers, keyloggers, or malicious processes running as the same desktop user or with root/administrator privileges can read process memory, unlock the OS keychain, or access local sockets.
- **Unlocked Physical Access:** Because desktop auto-unlocks using the OS keychain without an app PIN, physical access to an unlocked OS session grants access to the wallet.
- **Global Passive Network Adversaries:** Traffic correlation beyond the anonymity properties provided by Tor (Arti) or Nym mixnet.
- **Upstream Consensus / Circuit / Pool Bugs:** DarkFi L1 consensus and Halo2 circuit soundness are tracked in `blackhawk` / `darkfi`; third-party Stratum pool operators are untrusted beyond payout accounting.
- **User-Volunteered Secrets:** Seed phrases pasted into untrusted apps or disclosed by the user.

## 8. Vulnerability Disclosure

**Nighthawk does not operate a bug bounty program.** Report vulnerabilities privately to Nighthawk only — see [`SECURITY.md`](../SECURITY.md). The active primary reporting channel is `nighthawkwallet@protonmail.com` (PGP fingerprint `8c07e1261c5d9330287f4ec35aff0fd018b01972`); GitHub Private Vulnerability Reporting will also be available once enabled on this repository.
