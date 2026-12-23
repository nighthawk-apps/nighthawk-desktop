# Architecture

Nighthawk Desktop is a [Tauri 2](https://tauri.app) app: a web interface made with [Lit](https://lit.dev), and a Rust backend. The backend links [Blackhawk](https://github.com/nighthawk-apps/blackhawk) directly as a Rust crate, without the UniFFI bindings that the phones use. Blackhawk contains the wallet (DarkFi's `drk`), sync, DAO, DarkIRC, Nym and Tor.

```mermaid
flowchart LR
    UI["Web interface<br/>src/web (Lit)"] -->|Tauri commands| BE["Backend<br/>src-tauri/src"]
    BE --> BH["Blackhawk crate<br/>wallet · darkirc · nym"]
    BE --> KC[("System keychain")]
    BE --> XM["xmrig<br/>separate process"]
    BH -->|gRPC over Tor or Nym| LWD["darkfi-lightwalletd → darkfid"]
    BH --> P2P["DarkIRC peers"]
    XM -->|Stratum| NODE["darkfid or a pool"]
```

## Web interface

| Path in `src/web` | Contents |
|---|---|
| `components/main-app.ts` | Start-up, opening the wallet, navigation, sync polling every 4 seconds |
| `components/onboarding-flow.ts` | Create, restore, and recover with the 22 words |
| `components/*-screen.ts`, `*-flow.ts` | Wallet, Chat, DEX, DAO, Mine and Settings |
| `lib/api.ts` | The only place that calls the backend |
| `lib/*.ts` | Logic without a user interface, each with a `*.test.ts` beside it |
| `i18n/locales` | English and 36 translations |
| `styles/theme.css` | Colours, fonts and themes |

The interface has no network access of its own; the content security policy allows only the app's own files.

## Backend

| File in `src-tauri/src` | Contents |
|---|---|
| `lib.rs` | List of commands, start and exit |
| `commands/` | One file per topic: wallet, chat, DAO, mining, settings |
| `secure_store.rs` | The vault with the recovery phrase |
| `keychain.rs` | macOS Keychain, Windows Credential Manager, or Secret Service on Linux |
| `address_book.rs`, `dm_store.rs`, `dm_outbox.rs`, `dm_history.rs` | Saved addresses, chat keys and contacts, unsent and kept private messages |
| `prefs.rs`, `wallets.rs`, `paths.rs` | Settings, wallet profiles, folders |

Commands that can take long run on a worker thread. Opening, closing and switching wallets, networks and routes take one lock, so they cannot overlap.

## Networks and profiles

Testnet and mainnet have separate data folders. A wallet profile has its own folder, vault and keychain entries. [readme-extended.md](readme-extended.md#data-folders) lists the files.

## Mining

The Mine tab starts the bundled `xmrig` after checking its signature or hash, with the wallet's deposit address as the payout address. It never uses an `xmrig` from the system. [How the miner is built and checked](readme-extended.md#xmrig-sidecar--mine-tab).

## Versions

`src-tauri/Cargo.toml` uses the sibling checkout `../blackhawk`. Release builds use the Blackhawk commit that `.github/workflows/release.yml` names. The normal checks use Blackhawk's `main` branch, so they show early when a change there breaks the app.
