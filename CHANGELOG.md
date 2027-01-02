# Changelog

Notes for releases before 3.4.1 are on the [releases page](https://github.com/nighthawk-apps/nighthawk-desktop/releases).

## 3.5.2 (2027-01-02)

- **TLS pin rotation:** Rotate the `testnet.lightwalletd.com` default leaf pin to `83d425ec…13b1` with the previous leaf (`92901360…`) as a backup pin, and automatically migrate saved retired default testnet pins in `prefs.json`.
- **Blackhawk pin:** Pin `blackhawk` `v0.4.16` (`00a00f48b3`) for the Nighthawk `3.5.2` train.

## 3.5.1 (2026-12-31)

- **Release workflow:** Publish desktop GitHub releases directly after verifying all platform assets and `SHA256SUMS.txt`, with prerelease, `make_latest`, and already-published version guards.
- **Blackhawk pin:** Pin `blackhawk` `v0.4.15` (`7526604833`) for the Nighthawk `3.5.1` train.

## 3.5.0 (2026-12-30)

- **UnifOMR v4 (proto `4.0.0`):** Replaced the old `strictOmrOnly` preference with `unifOmrV4` in `prefs.json` (default off; unknown legacy fields are ignored). Updated Settings copy to document the busy-chain ~31.1 MiB daily session-key upload, the 20-match window cap and observable halt on overflow, the temporary 512-entry directory limit, and that DarkFi payments are not post-quantum.
- **Sync recovery & directory status:** Removed the legacy `Degraded` spend-ready state; added an overflow recovery banner showing the paused block height (including block `0`) with a **Switch to trial decryption** button, plus a non-blocking notice when the clue-key directory is full. Added `wallet_rescan` and `set_unifomr_v4_enabled` commands.
- **Chat wallet frames (`omr4`):** Persisted `signature_verified` and `capabilities` strictly from verified signed contact cards. Added explicit **Share Private Pay Key** (`NHCLUE1:`) sharing with a privacy confirmation prompt, automatic `NHPAY1:` payment notices when paying an `omr4` Double Ratchet contact, local zero-RPC payment notice cards with `Sent` / `Pending` / `MaybeMissed` / `Verified` / `Expired` states, collapsed unverified `claimed_tx_hash`, blocking of reserved frame prefixes in manual chat sends, and an **Unverified chat status** badge on read-only legacy `nh-receipt:v1` messages.
- **Translations & docs:** Updated and translated all new and changed UnifOMR v4 and chat notice strings across all 37 locales, removed unused `sync.fallback`, and updated docs and `scripts/check-docs.py` for UnifOMR v4 and `docs/unifomr-v4.md`.

## 3.4.1 (2026-12-29)

- **Linux, mining:** starting to mine in one Nighthawk app no longer stops the miner of another one that is running. This affected 3.3.6 and 3.4.0.
- **Linux, wallet key:** when the key cannot be read back after it is moved to the system keychain, the copy in kernel memory is kept, as it may be the only good one left.
- **Mining:** with Nym, the miner uses the port that the Nym proxy really has. Before, the pool and the wallet address could go to another program on the configured port.
- **Linux and macOS, mining:** a second quit signal ends the miner before the app closes.
- **Chat:** a reconnect no longer starts another one while Nym or Tor is still opening.
- **Chat:** switching networks or turning direct connections off while chat connects no longer leaves chat on the old route.
- **Chat:** when a contact gets a new key, messages that waited for the old key are dropped. Renaming or removing a contact also moves or removes its unread count.
- **Payments:** a payment link that names an amount twice is refused, `darkfi:` links are read like `drk:` ones, and scanned codes that are not DarkFi addresses are ignored. A receipt goes only to the direct chat that asked for the payment.
- **DAO:** tokens with the same name are told apart. "1.000" is refused in languages where it means one thousand, and the treasury says why it shows no balance.
- **Wallet:** a token other than DRK can be sent and minted in amounts above 21 million. Hidden balances are also hidden from screen readers. Times in the history are in UTC.
- **Wallet:** a warning about the wallet file is shown after a change in the settings too. Erasing the wallet also removes the copies kept from a lost key.
- **Settings:** the language list shows the language in use, not always the first one. The token list of a DAO payment keeps the chosen token after going back a step.
- **Appearance:** the street fills the whole wallet summary, and right-to-left languages mirror more of the app.
- **Payments:** when the answer to a payment is lost, the form is cleared, no "failed" receipt goes to the chat, and a DAO transaction offers no "Retry". The payment may still go through, and a second one would pay twice.
- **Payments:** a payment link that asks for a token other than DRK is refused. It was paid in DRK.
- **Wallet:** one mint makes at most 92,233,720,368.54775807 tokens, the most a wallet can show.
- **Settings:** one unreadable field in the settings file no longer replaces the server and the network by the defaults.
- **Security:** `zbus` 5.19.1 on Linux, which a single malformed message can no longer cut off (RUSTSEC-2026-0724).
- **Security:** the bundled SQLite is updated (RUSTSEC-2026-0459).
