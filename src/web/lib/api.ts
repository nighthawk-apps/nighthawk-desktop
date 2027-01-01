import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { DaoTally } from "./dao-visuals";

export type Network = "testnet" | "mainnet";
export type FeeTier = "economy" | "normal" | "priority";

/** Prefer omitting undefined so optional Tauri args deserialize as None. */
function invokeCmd<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!args) return invoke<T>(cmd);
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (v !== undefined) cleaned[k] = v;
  }
  return invoke<T>(cmd, cleaned);
}

/** Tauri rejects with string | Error | { message } — never show "[object Object]". */
export function formatInvokeError(e: unknown): string {
  let raw: string;
  if (typeof e === "string") raw = e;
  else if (e instanceof Error) raw = e.message || String(e);
  else if (e && typeof e === "object") {
    const rec = e as Record<string, unknown>;
    if (typeof rec.message === "string") raw = rec.message;
    else if (typeof rec.error === "string") raw = rec.error;
    else {
      try {
        raw = JSON.stringify(e);
      } catch {
        raw = String(e);
      }
    }
  } else raw = String(e);
  return raw
    .replace(/https?:\/\/[^\s]+/gi, "[redacted-url]")
    .replace(/tcp(\+tls)?:\/\/[^\s]+/gi, "[redacted-url]")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "[redacted-addr]");
}

export interface Prefs {
  network: Network;
  lightwalletUrl: string;
  darkfidRpcUrl: string | null;
  stratumUrl: string;
  useTor: boolean;
  torSocksPort: number;
  useNym?: boolean;
  nymSocksPort?: number;
  mineThreads: number;
  chatNick: string;
  birthdayHeight: number;
  lightwalletTlsPinSha256: string | null;
  feeTier: FeeTier;
  activeWalletId: string;
  /** Opt-in UnifOMR v4 sync (never falls back to trial decryption). Default false. */
  unifOmrV4: boolean;
  /** Permanently disable Direct clearnet fallback under Settings → Advanced. Default false. */
  disableDirectConnection?: boolean;
  /** Optional SHA-256 fingerprint of the mining pool TLS certificate, passed to xmrig. */
  stratumTlsFingerprintSha256?: string | null;
}

/** Normalize fee tier from prefs (camelCase feeTier). */
export function prefsFeeTier(p: Prefs & { feeTier?: string }): FeeTier {
  const t = p.feeTier ?? "normal";
  if (t === "economy" || t === "priority") return t;
  return "normal";
}

export interface AppStatus {
  walletOpen: boolean;
  network: Network;
  hasPin: boolean;
}

export interface SyncSnapshot {
  scannedBlocks: number;
  chainTip: number;
}

export type ClueKeyStatus = "Unknown" | "Registered" | "DirectoryFull" | "Failed";
export type PaymentNoticeStatus = "Sent" | "Pending" | "MaybeMissed" | "Verified" | "Expired";

export interface PaymentNotice {
  isOutgoing: boolean;
  valueAtomic: string;
  tokenId: string;
  tokenLabel: string | null;
  recipientAddress: string;
  /** Sender's unverified claim. Never display as verified. */
  claimedTxHash: string;
  status: PaymentNoticeStatus;
  verifiedHeight: number | null;
}

export interface LightSyncState {
  status: string;
  syncType: string;
  statusMessage: string;
  syncTypeMessage: string;
  scannedHeight: number;
  chainTip: number;
  omrAvailable: boolean;
  syncMethod: string;
  fallbackReason: string;
  fallbackUserMessage: string;
  omrOverflowHeight: number | null;
  clueKeyStatus: string;
  protoVersionMismatch: boolean;
}

/** True for wallet history rows learned only from an `NHPAY1:` payment notice. */
export function isNoticeTxHash(txHash: string): boolean {
  return txHash.startsWith("notice:");
}

/** The wallet finished a block it has not shown yet: tokens, votes and
 *  confirmations can change without a change of the DRK balance. */
export function hasNewBlock(snap: LightSyncState, shownHeight: number): boolean {
  return snap.chainTip > 0 && snap.scannedHeight >= snap.chainTip && snap.scannedHeight !== shownHeight;
}

/** Spend proofs need the Money tree at the tip. Notes may appear before that. */
export function spendReady(snap: LightSyncState | null): boolean {
  if (!snap || snap.protoVersionMismatch) return false;
  if (snap.chainTip <= 0 || snap.scannedHeight < snap.chainTip) return false;
  return snap.status === "Synced";
}

export interface TxRecord {
  txHash: string;
  height: number;
  /** Unix time of the block in seconds, 0 when not known. */
  timestamp: number;
  status: string;
  summary: string;
  isSent?: boolean;
  /** DRK gained or paid, fee included, in atomic units; negative when paid. */
  netAtomic?: string;
}

export interface TokenBalance {
  tokenId: string;
  displayLabel: string | null;
  /** Atomic units as a decimal string (may exceed Number.MAX_SAFE_INTEGER). */
  balanceAtomic: string;
}

export interface MintAuthority {
  tokenId: string;
  alias: string | null;
  frozen: boolean;
}

export interface MineStatus {
  running: boolean;
  threads: number;
  stratumUrl: string;
  address: string;
  hashrateHs: number | null;
  lastLog: string;
}

export interface ChatMessage {
  eventId: string;
  channel: string;
  nick: string;
  message: string;
  timestamp: number;
  isOutgoing?: boolean;
}

export interface ReorgEvent {
  detectedAtHeight: number;
  rewoundTo: number;
  blocksInvalidated: number;
  txsAffected: number;
  summaryMessage: string;
}

export interface DaoSummary {
  name: string;
  bullaB58: string;
  govTokenId: string;
  quorumDisplay: string;
  proposerLimitDisplay: string;
  approvalRatioPercent: number;
  mintHeight: number;
  canPropose: boolean;
  canVote: boolean;
  canExec: boolean;
}

export interface DaoProposalSummary {
  proposalBullaB58: string;
  daoName: string;
  daoBullaB58: string;
  authCallCount: number;
  durationBlockwindows: number;
  creationBlockwindow: number;
  mintHeight: number;
  execHeight: number;
  isExecuted: boolean;
  summaryLine: string;
  /** Votes so far; null when the wallet does not hold the key that reads them. */
  tally: DaoTally | null;
}

export interface DmKeypair {
  publicB58: string;
}

export interface DmContactRecord {
  id: string;
  label: string;
  publicB58: string;
  lastSeenAt: number;
  unread: number;
  /** ML-KEM-768 key from the contact's signed card; absent for stock DarkIRC contacts. */
  pqPublicB64?: string | null;
  /** True only when imported from an Ed25519-verified signed contact card. */
  signatureVerified?: boolean;
  /** Capabilities advertised on the verified signed contact card (e.g. "omr4"). */
  capabilities?: string[];
}

export interface AddressBookEntry {
  id: string;
  label: string;
  address: string;
  notes: string;
}

export interface WalletProfile {
  id: string;
  label: string;
  createdAt: number;
}

export interface WalletProfiles {
  activeId: string;
  wallets: WalletProfile[];
}

export const api = {
  appStatus: () => invokeCmd<AppStatus>("app_status"),
  getPrefs: () => invokeCmd<Prefs>("get_prefs"),
  /** A returned text is a warning to show; the preferences are saved. */
  setPrefs: (prefs: Prefs) => invokeCmd<string | null>("set_prefs", { prefs }),
  setUnifomrV4Enabled: (enabled: boolean) =>
    invokeCmd<void>("set_unifomr_v4_enabled", { enabled }),

  walletExists: () => invokeCmd<boolean>("wallet_exists"),
  generateMnemonic: () => invokeCmd<string[]>("generate_mnemonic"),
  newWalletBirthday: (network: Network) =>
    invokeCmd<number>("new_wallet_birthday", { network }),
  createWallet: (args: {
    mnemonic: string[];
    network: Network;
    birthdayHeight: number;
    lightwalletUrl?: string;
  }) =>
    invokeCmd<void>("create_wallet", {
      mnemonic: args.mnemonic,
      network: args.network,
      birthdayHeight: args.birthdayHeight,
      lightwalletUrl: args.lightwalletUrl ?? null,
    }),
  restoreWallet: (args: {
    mnemonic: string[];
    network: Network;
    birthdayHeight: number;
    lightwalletUrl?: string;
  }) =>
    invokeCmd<void>("restore_wallet", {
      mnemonic: args.mnemonic,
      network: args.network,
      birthdayHeight: args.birthdayHeight,
      lightwalletUrl: args.lightwalletUrl ?? null,
    }),
  /** Open existing vault (no PIN). */
  /** A returned text is a warning to show; the wallet is open. */
  openWallet: () => invokeCmd<string | null>("open_wallet"),
  /** Open this wallet from its 22 words after the keychain lost its key. */
  recoverWallet: (mnemonic: string[]) => invokeCmd<string | null>("recover_wallet", { mnemonic }),

  walletBalance: () => invokeCmd<string>("wallet_balance"),
  walletAddress: () => invokeCmd<string>("wallet_address"),
  walletAddresses: () => invokeCmd<string[]>("wallet_addresses"),
  walletRefresh: () => invokeCmd<SyncSnapshot>("wallet_refresh"),
  walletLightSync: () => invokeCmd<LightSyncState>("wallet_light_sync"),
  walletRescan: () => invokeCmd<void>("wallet_rescan"),
  walletListTxs: () => invokeCmd<TxRecord[]>("wallet_list_txs"),
  listTokenBalances: () => invokeCmd<TokenBalance[]>("list_token_balances"),
  tokenGenerate: (alias?: string) =>
    invokeCmd<string>("token_generate", { alias: alias?.trim() || null }),
  tokenMint: (args: {
    tokenId: string;
    amount: string;
    recipientAddress: string;
  }) => invokeCmd<string>("token_mint", { ...args }),
  tokenFreeze: (tokenId: string) =>
    invokeCmd<string>("token_freeze", { tokenId }),
  listMintAuthorities: () =>
    invokeCmd<MintAuthority[]>("list_mint_authorities"),
  transactionPaymentMemo: (txHash: string) =>
    invokeCmd<string | null>("transaction_payment_memo", { txHash }),
  transactionRecipient: (txHash: string) =>
    invokeCmd<string | null>("transaction_recipient", { txHash }),
  estimateFee: (args: {
    recipient: string;
    amount: string;
    memo?: string;
    tokenId?: string;
  }) => invokeCmd<number>("estimate_fee", { ...args }),
  sendDrk: (args: {
    recipient: string;
    amount: string;
    memo?: string;
    tokenId?: string;
  }) => invokeCmd<string>("send_drk", { ...args }),
  generateAddress: () => invokeCmd<string>("generate_address"),

  listDaos: () => invokeCmd<DaoSummary[]>("list_daos"),
  listProposals: (daoName?: string) =>
    invokeCmd<DaoProposalSummary[]>("list_proposals", {
      daoName: daoName ?? null,
    }),
  daoCreate: (args: {
    name: string;
    proposerLimit: string;
    quorum: string;
    earlyExecQuorum: string;
    approvalRatio: number;
    govTokenId: string;
  }) => invokeCmd<string>("dao_create", { ...args }),
  daoImport: (name: string, toml: string) =>
    invokeCmd<string>("dao_import", { name, toml }),
  daoExportRole: (daoName: string, role: string) =>
    invokeCmd<string>("dao_export_role", { daoName, role }),
  daoFund: (args: { daoName: string; amount: string; tokenId?: string }) =>
    invokeCmd<string>("dao_fund", { ...args }),
  daoTreasury: (daoName: string) =>
    invokeCmd<string>("dao_treasury", { daoName }),
  daoProposeTransfer: (args: {
    daoName: string;
    durationBlockwindows: number;
    amount: string;
    tokenId?: string;
    recipientAddress: string;
  }) => invokeCmd<string>("dao_propose_transfer", { ...args }),
  daoVote: (proposalBullaB58: string, voteYes: boolean) =>
    invokeCmd<string>("dao_vote", { proposalBullaB58, voteYes }),
  daoExecProposal: (proposalBullaB58: string) =>
    invokeCmd<string>("dao_exec_proposal", { proposalBullaB58 }),
  onReorg: (cb: (e: ReorgEvent) => void): Promise<UnlistenFn> =>
    listen<ReorgEvent>("wallet://reorg", (e) => cb(e.payload)),

  artiStart: () => invokeCmd<boolean>("arti_start"),
  artiStop: () => invokeCmd<void>("arti_stop"),
  artiStatus: () => invokeCmd<boolean>("arti_status"),

  dmGenerateKeypair: () => invokeCmd<DmKeypair>("dm_generate_keypair"),
  dmLoadKeypair: () => invokeCmd<DmKeypair | null>("dm_load_keypair"),
  /** Signed `nighthawk://card?` for this wallet's nhid-derived DM key. */
  dmMyContactCard: (nick?: string | null) =>
    invokeCmd<{
      uri: string;
      json: string;
      publicB58: string;
      pqPublicB64: string;
      nhid: string;
    }>("dm_my_contact_card", { nick: nick ?? null }),
  dmContactsList: () => invokeCmd<DmContactRecord[]>("dm_contacts_list"),
  /** Verify a signed contact card's signature; `null` for a raw key or legacy URI. */
  dmContactCardVerify: (raw: string) =>
    invokeCmd<{
      publicB58: string;
      nick: string | null;
      pqPublicB64: string | null;
      nhid: string | null;
      signatureVerified?: boolean;
      capabilities?: string[];
    } | null>("dm_contact_card_verify", { raw }),
  /** Private messages kept on this computer, oldest first. */
  dmHistory: () => invokeCmd<ChatMessage[]>("dm_history"),
  dmHistoryClear: (contact: string) =>
    invokeCmd<void>("dm_history_clear", { contact }),
  /** `publicB58` may be the raw key or the whole card: blackhawk verifies a signed card and keeps its ML-KEM key. */
  dmContactsUpsert: (label: string, publicB58: string) =>
    invokeCmd<DmContactRecord[]>("dm_contacts_upsert", { label, publicB58 }),
  dmContactsRemove: (id: string) =>
    invokeCmd<DmContactRecord[]>("dm_contacts_remove", { id }),
  dmContactsClearUnread: (publicB58: string) =>
    invokeCmd<DmContactRecord[]>("dm_contacts_clear_unread", { publicB58 }),
  dmContactsBumpUnread: (publicB58: string) =>
    invokeCmd<DmContactRecord[]>("dm_contacts_bump_unread", { publicB58 }),

  addressBookList: () => invokeCmd<AddressBookEntry[]>("address_book_list"),
  addressBookUpsert: (entry: AddressBookEntry) =>
    invokeCmd<AddressBookEntry[]>("address_book_upsert", { entry }),
  addressBookRemove: (id: string) =>
    invokeCmd<AddressBookEntry[]>("address_book_remove", { id }),

  walletsList: () => invokeCmd<WalletProfiles>("wallets_list"),
  walletsCreate: (label: string) =>
    invokeCmd<WalletProfile>("wallets_create", { label }),
  walletsSwitch: (walletId: string) =>
    invokeCmd<void>("wallets_switch", { walletId }),
  walletsRename: (walletId: string, label: string) =>
    invokeCmd<WalletProfile[]>("wallets_rename", { walletId, label }),
  walletsRemove: (walletId: string) =>
    invokeCmd<WalletProfile[]>("wallets_remove", { walletId }),

  chatStart: () => invokeCmd<void>("chat_start"),
  chatRetryDirect: () => invokeCmd<void>("chat_retry_direct"),
  chatStop: () => invokeCmd<void>("chat_stop"),
  chatSessionIsDirect: () => invokeCmd<boolean>("chat_session_is_direct"),
  chatStatus: () => invokeCmd<string>("chat_status"),
  /** Returns the delivery id of a DM to a Nighthawk contact, otherwise "". */
  chatSend: (channel: string, message: string) =>
    invokeCmd<string>("chat_send", { channel, message }),
  shareClueKey: (contact: string, paymentAddress: string) =>
    invokeCmd<boolean>("chat_share_clue_key", { contact, paymentAddress }),
  sendPaymentNotice: (contact: string, txHash: string) =>
    invokeCmd<void>("chat_send_payment_notice", { contact, txHash }),
  paymentNotice: (message: string) =>
    invokeCmd<PaymentNotice>("chat_payment_notice", { message }),
  getChatNick: () => invokeCmd<string>("get_chat_nick"),
  setChatNick: (nickname: string) =>
    invokeCmd<void>("set_chat_nick", { nickname }),
  onChatMessage: (cb: (m: ChatMessage) => void): Promise<UnlistenFn> =>
    listen<ChatMessage>("chat://message", (e) => cb(e.payload)),
  /** A contact acknowledged the DM `chatSend` returned this id for. */
  onChatDelivered: (cb: (d: { channel: string; messageId: string }) => void): Promise<UnlistenFn> =>
    listen<{ channel: string; messageId: string }>("chat://delivered", (e) => cb(e.payload)),
  /** A DM went unacknowledged for a week; it is no longer resent. */
  onChatDeliveryFailed: (
    cb: (d: { channel: string; messageId: string }) => void,
  ): Promise<UnlistenFn> =>
    listen<{ channel: string; messageId: string }>("chat://delivery_failed", (e) =>
      cb(e.payload),
    ),
  /** A mobile contact started a call; desktop cannot answer it. */
  onChatCallUnsupported: (
    cb: (n: { channel: string; nick: string }) => void,
  ): Promise<UnlistenFn> =>
    listen<{ channel: string; nick: string }>("chat://call_unsupported", (e) =>
      cb(e.payload),
    ),

  mineStatus: () => invokeCmd<MineStatus>("mine_status"),
  mineStart: (threads?: number) =>
    invokeCmd<void>(
      "mine_start",
      threads === undefined ? {} : { threads },
    ),
  mineStop: () => invokeCmd<void>("mine_stop"),

  /** A returned text is a warning to show; the network is set. */
  setNetwork: (network: Network) => invokeCmd<string | null>("set_network", { network }),
  backupMnemonic: () => invokeCmd<string[]>("backup_mnemonic"),
  wipeWallet: () => invokeCmd<void>("wipe_wallet"),
  openExternalUrl: (url: string) =>
    invokeCmd<void>("open_external_url", { url }),
  clearOsClipboard: () => invokeCmd<void>("clear_os_clipboard"),
};
