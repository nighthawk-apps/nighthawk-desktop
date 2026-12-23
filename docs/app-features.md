# What the desktop app does

Everything here is in the app unless it says otherwise. It runs on macOS, Windows 10 or newer, and Linux. The tabs are **Wallet · Chat · DEX · DAO · Mine · Settings**, and the app reopens on the last one used.

## Wallet

| Feature | Notes |
|---|---|
| Create or restore | 22-word DarkFi recovery phrase, with an optional birthday height when restoring |
| Several wallets | Profiles with separate data, vaults and keys |
| Send | DRK or a custom token, to an address, a `drk:` link or a QR image. The fee is shown first |
| Request and receive | A QR code and a `drk:<address>?amount=&memo=` link, and new addresses for the same wallet |
| Address book | Encrypted, up to 50 entries |
| Tokens | Create a token, mint more, freeze the supply |
| History and memos | Status, amount, memo and recipient |
| Hide balance | One click in the wallet header |

Sync uses trial decryption by default. **UnifOMR v3** is opt-in under Settings → Advanced, and finds only payments from senders that also use it on that server. Read the [limits](https://github.com/nighthawk-apps/darkfi-lightwalletd/blob/main/docs/unifomr_mvp_limits.md) first.

## Chat

- Public DarkIRC channels, starting with `#nighthawk`. Channel text is public.
- Encrypted direct messages, with the Double Ratchet between Nighthawk contacts. Contacts are added with a signed `nighthawk://card` link or a plain DarkIRC key.
- Payment requests and receipts in a conversation.
- Messages written offline are kept encrypted and sent later.
- Commands: `/nick`, `/join`, `/part`, `/me`, `/msg`, `/clear`, `/whoami`, `/channels`, `/help`.

Chat runs while the app is open.

## DAO

Create or import a DAO, share access by role, fund the treasury, propose a payment, vote, and pay out, including early pay-out once the early quorum is met.

- Each DAO has a **star sign**, a small constellation computed from its id. It is the same in every member's app, so two DAOs with one name can be told apart.
- **Needs you** on the DAO tab lists votes you have not cast and passed proposals you can pay out.
- A proposal shows how the vote stands: yes share against the share it needs, votes still missing for the quorum, voting time left, and how you voted. Reading the votes takes the DAO's votes key; without it the app says so. The pay-out button appears only when the network would accept the payment.

## Mining

Mines DRK with the bundled XMRig on the CPU, to your own wallet address. It needs a DarkFi node with Stratum, on this computer or remote; a remote one is reached through Tor or Nym.

## Privacy and security

- Tor (Arti) by default, or Nym, or a direct connection. **Disable direct connections** blocks the last one.
- Remote servers must match a pinned TLS certificate.
- The app opens without a PIN. The recovery phrase is encrypted with a key in the system keychain, so your computer account protects it.
- A new wallet is made after you type back 3 of its 22 words.
- When the keychain loses that key, the 22 words open the wallet again.
- No analytics or crash reporting.

## Not available

| Missing | State |
|---|---|
| Voice and video calls | Android and iOS only. A call from a phone shows a notice here |
| Atomic swaps and the DEX | The DEX tab is a placeholder |
| Nearby mesh over Bluetooth | Android and iOS only |
| Fiat prices | Android and iOS only |
| PIN or password for the app | The computer account is the lock |

When a feature moves between these lists, change this file in the same commit.
