/*
 * Copyright (c) 2026 Nighthawk Apps
 * All rights reserved.
 */

/*
 * DAO hub → one DAO → one proposal, matching the Android and iOS apps. Every
 * transaction (start a DAO, propose, add funds, vote, pay out) opens the
 * stepped <dao-tx-flow>; token actions and imports use small dialogs.
 */

import { LitElement, html, css, nothing } from "lit";
import { customElement, state, property } from "lit/decorators.js";
import QRCode from "qrcode";
import { askConfirm } from "../lib/confirm";
import { addressLooksValid } from "../lib/payment-uri";
import {
  daoArtStyles,
  ownVoteText,
  proposalPath,
  standingText,
  starSignArt,
  voteBar,
  voteDial,
} from "./dao-art";
import { canPayOut, standing, waitsFor } from "../lib/dao-visuals";
import {
  api,
  formatInvokeError,
  type DaoProposalSummary,
  type DaoSummary,
  type LightSyncState,
  type MintAuthority,
} from "../lib/api";
import {
  isUnimported,
  parsePayment,
  parseTreasury,
  positiveAmount,
  proposalPhase,
  tokenAliasesFrom,
  tokenLabel,
  treasuryChoices,
  votingEndHeight,
  type DaoTreasury,
  type ProposalPhase,
  type TokenAliases,
} from "../lib/dao-governance";
import {
  backArrow,
  paymentTitle,
  phaseDetail,
  phaseTitle,
  roleSummary,
  rulesSummary,
  treasuryNoteText,
  windowsText,
} from "../lib/dao-text";
import { t } from "../i18n";
import "./dao-tx-flow";
import type { DaoFlowClosed, DaoFlowStart } from "./dao-tx-flow";

let roleClipClearTimer: number | undefined;

type ShareRole = "proposer" | "voter" | "executor" | "all";

const SHARE_ROLES: ShareRole[] = ["proposer", "voter", "executor", "all"];

type Dialog =
  | { kind: "import" }
  | { kind: "create-token" }
  | { kind: "issue"; authority: MintAuthority }
  | { kind: "share"; role: ShareRole; toml: string; qr: string };

type Phased = { p: DaoProposalSummary; phase: ProposalPhase };

const isLost = ({ p, phase }: Phased) => standing(phase, p.tally) === "failed";

const PHASE_GROUPS: { title: string; matches: (item: Phased) => boolean }[] = [
  { title: "dao.voting_now", matches: ({ phase }) => phase.kind === "voting" },
  { title: "dao.voting_ended", matches: (item) => item.phase.kind === "ended" && !isLost(item) },
  { title: "dao.waiting_network", matches: ({ phase }) => phase.kind === "pending" },
  { title: "dao.paid", matches: ({ phase }) => phase.kind === "paid" },
  { title: "dao.not_passed", matches: isLost },
];

@customElement("dao-screen")
export class DaoScreen extends LitElement {
  /** The user hid the balance. */
  @property({ type: Boolean }) discreet = false;
  @state() private loading = true;
  @state() private error = "";
  @state() private message = "";
  @state() private busy = false;
  @state() private daos: DaoSummary[] = [];
  @state() private allProposals: DaoProposalSummary[] = [];
  @state() private authorities: MintAuthority[] = [];
  @state() private aliases: TokenAliases = {};
  @state() private tip: number | null = null;
  @state() private selectedDao: string | null = null;
  @state() private proposals: DaoProposalSummary[] = [];
  @state() private treasury: DaoTreasury | null = null;
  @state() private selectedProposal: string | null = null;
  @state() private flow: DaoFlowStart | null = null;
  @state() private dialog: Dialog | null = null;
  @state() private form: Record<string, string> = {};
  @state() private localeTick = 0;
  @state() private shareCopied = false;

  private onLocale = () => {
    this.localeTick++;
  };
  /** A token made here whose first issue did not go through yet. */
  private unissued: { alias: string; tokenId: string } | null = null;
  private scanned = 0;
  private following = false;
  private onSync = (e: Event) => {
    const snap = (e as CustomEvent<LightSyncState>).detail;
    if (snap?.chainTip > 0) this.tip = snap.chainTip;
    if (snap?.scannedHeight > this.scanned) {
      const first = this.scanned === 0;
      this.scanned = snap.scannedHeight;
      if (!first) void this.followChain();
    }
  };

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("nh-locale-changed", this.onLocale);
    window.addEventListener("nighthawk-sync-updated", this.onSync);
    void this.loadHub();
  }

  override disconnectedCallback() {
    window.removeEventListener("nh-locale-changed", this.onLocale);
    window.removeEventListener("nighthawk-sync-updated", this.onSync);
    this.dialog = null;
    super.disconnectedCallback();
  }

  override updated(changed: Map<string, unknown>) {
    // A newly opened dialog takes focus so Escape and Tab stay inside it.
    if (changed.has("dialog") && this.dialog && !changed.get("dialog")) {
      this.shadowRoot
        ?.querySelector<HTMLElement>(".modal input, .modal textarea:not([readonly]), .modal button")
        ?.focus();
    }
  }

  // ── Data ─────────────────────────────────────────────────────────────

  private get dao(): DaoSummary | null {
    return this.daos.find((d) => d.name === this.selectedDao) ?? null;
  }

  private get proposal(): DaoProposalSummary | null {
    return this.proposals.find((p) => p.proposalBullaB58 === this.selectedProposal) ?? null;
  }

  private phase(p: DaoProposalSummary): ProposalPhase {
    return proposalPhase(p, this.tip);
  }

  private async loadHub() {
    this.loading = true;
    this.error = "";
    try {
      const [daos, proposals, balances, authorities, sync] = await Promise.all([
        api.listDaos(),
        api.listProposals(),
        api.listTokenBalances().catch(() => []),
        api.listMintAuthorities().catch(() => []),
        api.walletLightSync().catch(() => null),
      ]);
      this.daos = daos;
      this.allProposals = proposals;
      this.authorities = authorities;
      this.aliases = tokenAliasesFrom(balances, authorities);
      if (sync && sync.chainTip > 0) this.tip = sync.chainTip;
      if (this.selectedDao) await this.loadDao(this.selectedDao);
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    } finally {
      this.loading = false;
    }
  }

  private async loadDao(name: string) {
    this.treasury = null;
    try {
      const [proposals, treasury] = await Promise.all([
        api.listProposals(name),
        api.daoTreasury(name).catch((e: unknown) => formatInvokeError(e)),
      ]);
      // The member may have opened another DAO meanwhile.
      if (this.selectedDao !== name) return;
      this.proposals = proposals;
      this.treasury = parseTreasury(treasury);
    } catch (e: unknown) {
      if (this.selectedDao === name) this.error = formatInvokeError(e);
    }
  }

  /**
   * A vote or pay-out confirms a block or more after its broadcast, and a DAO
   * or proposal waits for the network. Reload what is on screen as the wallet
   * scans new blocks, so the page follows the chain without a manual refresh.
   */
  private async followChain() {
    if (this.following || this.loading) return;
    const name = this.selectedDao;
    const waiting =
      this.daos.some((d) => d.mintHeight <= 0) ||
      this.allProposals.some((p) => p.mintHeight <= 0 && !p.isExecuted);
    if (!name && !waiting) return;
    this.following = true;
    try {
      if (!name) {
        const [daos, proposals] = await Promise.all([api.listDaos(), api.listProposals()]);
        this.daos = daos;
        this.allProposals = proposals;
        return;
      }
      const [proposals, treasury] = await Promise.all([
        api.listProposals(name),
        api.daoTreasury(name).catch(() => null),
      ]);
      if (this.selectedDao !== name) return;
      this.proposals = proposals;
      if (treasury !== null) this.treasury = parseTreasury(treasury);
    } catch {
      /* the next scanned block retries */
    } finally {
      this.following = false;
    }
  }

  /** Opens a DAO, or one of its proposals straight from the hub. */
  private openDao(name: string, proposal: DaoProposalSummary | null = null) {
    this.selectedDao = name;
    this.selectedProposal = proposal?.proposalBullaB58 ?? null;
    this.proposals = proposal ? [proposal] : [];
    this.message = "";
    this.error = "";
    void this.loadDao(name);
  }

  private goBack() {
    this.message = "";
    this.error = "";
    if (this.selectedProposal) this.selectedProposal = null;
    else this.selectedDao = null;
  }

  // ── Transactions ─────────────────────────────────────────────────────

  private openFlow(kind: DaoFlowStart["kind"], voteYes = true) {
    const dao = this.dao ?? undefined;
    this.flow = {
      kind,
      voteYes,
      dao,
      proposal: this.proposal ?? undefined,
      aliases: this.aliases,
      tokens: kind === "propose" ? treasuryChoices(this.treasury ?? { balances: [], note: null }, this.aliases) : undefined,
      treasuryNote: kind === "propose" ? (this.treasury?.note ?? null) : null,
      tip: this.tip,
    };
  }

  private onFlowClosed(e: CustomEvent<DaoFlowClosed>) {
    this.flow = null;
    if (e.detail.sent) void this.loadHub();
  }

  /** Imports and token actions: run, then report in the banner. */
  private async runAction(success: string, action: () => Promise<unknown>) {
    if (this.busy) return;
    this.busy = true;
    this.error = "";
    this.message = "";
    try {
      await action();
      this.message = success;
      this.dialog = null;
      this.form = {};
      await this.loadHub();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    } finally {
      this.busy = false;
    }
  }

  private async openDialog(dialog: Dialog) {
    this.error = "";
    this.form = {};
    this.dialog = dialog;
    if (dialog.kind === "create-token" || dialog.kind === "issue") {
      try {
        this.form = { ...this.form, recipient: await api.walletAddress() };
      } catch {
        /* the member types it */
      }
    }
  }

  private async share(role: ShareRole) {
    const dao = this.dao;
    if (!dao || this.busy) return;
    this.busy = true;
    this.error = "";
    try {
      const toml = await api.daoExportRole(dao.name, role);
      let qr = "";
      try {
        qr = await QRCode.toDataURL(toml, { margin: 1, width: 240, errorCorrectionLevel: "L" });
      } catch {
        /* too large for a QR code; the file can still be copied */
      }
      this.dialog = { kind: "share", role, toml, qr };
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    } finally {
      this.busy = false;
    }
  }

  private async copyRoleFile(toml: string) {
    try {
      await navigator.clipboard.writeText(toml);
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
      return;
    }
    this.shareCopied = true;
    window.setTimeout(() => (this.shareCopied = false), 1_500);
    if (roleClipClearTimer) clearTimeout(roleClipClearTimer);
    roleClipClearTimer = window.setTimeout(() => {
      roleClipClearTimer = undefined;
      void api.clearOsClipboard().catch(() => undefined);
      void navigator.clipboard?.writeText("").catch(() => undefined);
    }, 60_000);
  }

  private async freeze(authority: MintAuthority) {
    const token = tokenLabel(this.aliases, authority.tokenId);
    if (!(await askConfirm({ message: t("dao.freeze_confirm", { token }), action: t("dao.freeze_supply"), danger: true }))) return;
    await this.runAction(t("dao.supply_frozen"), () => api.tokenFreeze(authority.tokenId));
  }

  // ── Render ───────────────────────────────────────────────────────────

  render() {
    void this.localeTick;
    const dao = this.dao;
    const proposal = this.proposal;
    return html`
      ${proposal && dao ? this.renderProposal(dao, proposal) : dao ? this.renderDao(dao) : this.renderHub()}
      ${this.dialog ? this.renderDialog(this.dialog) : nothing}
      ${this.flow
        ? html`<dao-tx-flow
            .start=${this.flow}
            ?discreet=${this.discreet}
            @dao-flow-closed=${this.onFlowClosed}
          ></dao-tx-flow>`
        : nothing}
    `;
  }

  private banners() {
    return html`
      ${this.busy ? html`<p class="banner" role="status">${t("dao.working")}</p>` : nothing}
      ${this.message
        ? html`<p class="banner ok" role="status">
            ${this.message}
            <button class="link" @click=${() => (this.message = "")}>${t("dao.dismiss")}</button>
          </p>`
        : nothing}
      ${this.error ? html`<p class="banner err" role="alert">${this.error}</p>` : nothing}
    `;
  }

  private renderHub() {
    const imported = this.daos.filter((d) => !isUnimported(d));
    const seen = this.daos.filter((d) => isUnimported(d));
    return html`
      <div class="header-row">
        <h2 class="screen-title">${t("nav.dao")}</h2>
        <button class="secondary small" ?disabled=${this.loading} @click=${() => this.loadHub()}>
          ${this.loading ? t("common.refreshing") : t("common.refresh")}
        </button>
      </div>
      <p class="muted">${t("dao.intro")}</p>
      <div class="actions">
        <button ?disabled=${this.busy} @click=${() => this.openFlow("create")}>${t("dao.start")}</button>
        <button class="secondary" ?disabled=${this.busy} @click=${() => this.openDialog({ kind: "import" })}>
          ${t("dao.import")}
        </button>
      </div>
      ${this.banners()} ${this.renderNeedsYou(imported)}
      ${this.loading && !this.daos.length
        ? html`<p class="muted">${t("common.loading")}</p>`
        : html`
            <div class="list grid">
              ${imported.length
                ? imported.map((d) => this.renderDaoCard(d))
                : html`
                    <div class="card">
                      <svg class="empty-mark" viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="12" cy="6" r="2"></circle>
                        <circle cx="6.5" cy="17" r="2"></circle>
                        <circle cx="17.5" cy="17" r="2"></circle>
                        <path d="M12 8v2.5M10.4 12.2 7.8 15M13.6 12.2l2.6 2.8"></path>
                      </svg>
                      <h4>${t("dao.empty_title")}</h4>
                      <p class="muted">${t("dao.empty_body")}</p>
                    </div>
                  `}
            </div>
            ${seen.length
              ? html`
                  <h3 class="section">${t("dao.seen_on_chain")}</h3>
                  <p class="muted small">${t("dao.seen_on_chain_hint")}</p>
                  ${seen.map((d) => html`<p class="mono muted">${d.bullaB58}</p>`)}
                `
              : nothing}
          `}
      ${this.renderTokens()}
    `;
  }

  /** Votes and payouts that wait for this member, over all DAOs. */
  private renderNeedsYou(daos: DaoSummary[]) {
    const items = daos.flatMap((dao) =>
      this.allProposals
        .filter((p) => p.daoBullaB58 === dao.bullaB58)
        .map((p) => ({ dao, p, waits: waitsFor(dao, p, this.phase(p)) }))
        .filter((item) => item.waits !== null),
    );
    if (!items.length) return nothing;
    return html`
      <section class="needs">
        <h3>${t("dao.needs_you")}</h3>
        ${items.map(
          ({ dao, p, waits }) => html`
            <button @click=${() => this.openDao(dao.name, p)}>
              ${starSignArt(dao.bullaB58)}
              <span>
                <b>${paymentTitle(p, this.aliases)}</b>
                <small>${dao.name} · ${waits === "vote" ? t("dao.needs_vote") : t("dao.needs_payout")}</small>
              </span>
              <i aria-hidden="true">›</i>
            </button>
          `,
        )}
      </section>
    `;
  }

  private renderDaoCard(dao: DaoSummary) {
    const open = this.allProposals.filter(
      (p) => p.daoBullaB58 === dao.bullaB58 && this.phase(p).kind === "voting",
    ).length;
    return html`
      <button class="card clickable with-sign" @click=${() => this.openDao(dao.name)}>
        ${starSignArt(dao.bullaB58)}
        <span>
          <h4>${dao.name}</h4>
          <p>${roleSummary(dao)}</p>
          <p class="muted small">${rulesSummary(dao)}</p>
          ${open > 0
            ? html`<span class="pill on">
                ${open === 1 ? t("dao.open_votes_one") : t("dao.open_votes_many", { count: open })}
              </span>`
            : dao.mintHeight <= 0
              ? html`<span class="pill">${t("dao.waiting_network")}</span>`
              : nothing}
        </span>
      </button>
    `;
  }

  private renderTokens() {
    return html`
      <h3 class="section">${t("dao.gov_tokens")}</h3>
      <p class="muted small">${t("dao.gov_tokens_hint")}</p>
      <div class="list">
        ${this.authorities.map(
          (a) => html`
            <div class="card">
              <h4>${tokenLabel(this.aliases, a.tokenId)}</h4>
              <p class="muted small">${a.frozen ? t("dao.supply_frozen_short") : t("dao.can_issue")}</p>
              ${a.frozen
                ? nothing
                : html`
                    <div class="actions tight">
                      <button
                        class="secondary small"
                        ?disabled=${this.busy}
                        @click=${() => this.openDialog({ kind: "issue", authority: a })}
                      >
                        ${t("dao.issue_more")}
                      </button>
                      <button class="secondary small" ?disabled=${this.busy} @click=${() => this.freeze(a)}>
                        ${t("dao.freeze_supply")}
                      </button>
                    </div>
                  `}
            </div>
          `,
        )}
      </div>
      <button class="secondary" ?disabled=${this.busy} @click=${() => this.openDialog({ kind: "create-token" })}>
        ${t("dao.create_token")}
      </button>
    `;
  }

  private renderDao(dao: DaoSummary) {
    const confirmed = dao.mintHeight > 0;
    const treasury = this.treasury;
    const phased = this.proposals.map((p) => ({ p, phase: this.phase(p) }));
    const govLabel = tokenLabel(this.aliases, dao.govTokenId);
    return html`
      ${this.backHeader(dao.name)}
      <div class="intro">
        ${starSignArt(dao.bullaB58)}
        <div>
          <p>${roleSummary(dao)}</p>
          <p class="muted small">${rulesSummary(dao)}</p>
        </div>
      </div>
      ${this.banners()}
      <div class="card">
        <p class="muted small">${t("dao.treasury")}</p>
        ${treasury === null
          ? html`<p class="muted">${t("common.loading")}</p>`
          : html`
              ${treasury.balances.map(
                (b) => html`<p class="balance">${b.amount} ${tokenLabel(this.aliases, b.token)}</p>`,
              )}
              ${treasury.note ? html`<p>${treasuryNoteText(treasury.note)}</p>` : nothing}
            `}
        <div class="actions">
          ${dao.canPropose
            ? html`<button ?disabled=${!confirmed || treasury === null} @click=${() => this.openFlow("propose")}>
                ${t("dao.propose_payment")}
              </button>`
            : nothing}
          <button class="secondary" ?disabled=${!confirmed} @click=${() => this.openFlow("fund")}>
            ${t("dao.add_funds")}
          </button>
        </div>
        ${confirmed ? nothing : html`<p class="muted small">${t("dao.pending_hint")}</p>`}
      </div>

      <h3 class="section">${t("dao.proposals")}</h3>
      ${phased.length
        ? nothing
        : html`<p class="muted small">
            ${dao.canPropose ? t("dao.no_proposals_can_propose") : t("dao.no_proposals")}
          </p>`}
      ${PHASE_GROUPS.map(({ title, matches }) => {
        const items = phased.filter(matches);
        if (!items.length) return nothing;
        return html`
          <p class="group">${t(title)}</p>
          <div class="list">${items.map(({ p, phase }) => this.renderProposalCard(p, phase))}</div>
        `;
      })}

      <details>
        <summary>${t("dao.about")}</summary>
        <dl>
          <dt>${t("dao.passes_when")}</dt>
          <dd>${rulesSummary(dao)}</dd>
          <dt>${t("dao.proposer_minimum")}</dt>
          <dd>${dao.proposerLimitDisplay} ${govLabel}</dd>
          <dt>${t("dao.governance_token")}</dt>
          <dd>
            ${govLabel === dao.govTokenId ? nothing : html`${govLabel}<br />`}
            <span class="mono">${dao.govTokenId}</span>
          </dd>
          <dt>${t("dao.id")}</dt>
          <dd class="mono">${dao.bullaB58}</dd>
          ${confirmed
            ? html`<dt>${t("dao.on_chain_since")}</dt>
                <dd>${t("dao.block", { height: dao.mintHeight })}</dd>`
            : nothing}
        </dl>
      </details>

      <details>
        <summary>${t("dao.share_access")}</summary>
        <p class="muted small">${t("dao.share_hint")}</p>
        <div class="list">
          ${SHARE_ROLES.map(
            (role) => html`
              <button class="card clickable" ?disabled=${this.busy} @click=${() => this.share(role)}>
                <h4>${t(`dao.share_${role}`)}</h4>
                <p class="muted small">${t(`dao.share_${role}_hint`)}</p>
              </button>
            `,
          )}
        </div>
      </details>
    `;
  }

  private renderProposalCard(p: DaoProposalSummary, phase: ProposalPhase) {
    const pay = parsePayment(p.summaryLine);
    const state = standing(phase, p.tally);
    const own = ownVoteText(p.tally);
    return html`
      <button class="card clickable" @click=${() => (this.selectedProposal = p.proposalBullaB58)}>
        <h4>${paymentTitle(p, this.aliases)}</h4>
        ${pay
          ? html`<p class="muted small">${t("dao.to_recipient", { address: `${pay.recipientPrefix}…` })}</p>`
          : nothing}
        ${p.tally && state !== "none" ? voteBar(p.tally) : nothing}
        ${state === "none" ? nothing : html`<p class="small">${standingText(state, p.tally)}${own ? ` · ${own}` : nothing}</p>`}
        ${state === "passed" || state === "failed"
          ? nothing
          : html`<p class="small ${phase.kind === "voting" ? "accent" : "muted"}">${phaseDetail(phase)}</p>`}
      </button>
    `;
  }

  private renderResult(p: DaoProposalSummary, phase: ProposalPhase) {
    const tally = p.tally;
    const state = standing(phase, tally);
    const own = ownVoteText(tally);
    // Once voting is over, the result says more than "voting ended".
    const title = state === "passed" || state === "failed" ? standingText(state, tally) : phaseTitle(phase);
    return html`
      <div class="card">
        ${proposalPath(phase, tally)}
        <div class="result">
          ${state === "none" ? nothing : voteDial(phase, tally, p.durationBlockwindows)}
          <div>
            <h4>${title}</h4>
            ${state === "failed"
              ? nothing
              : html`<p class="muted">${state === "passed" ? t("dao.needs_payout") : phaseDetail(phase)}</p>`}
            ${phase.kind === "voting" ? html`<p>${standingText(state, tally)}</p>` : nothing}
            ${tally && state !== "none"
              ? html`
                  <dl class="votes">
                    <dt>${t("dao.vote_yes_label")}</dt>
                    <dd>${tally.yesDisplay}</dd>
                    <dt>${t("dao.vote_no_label")}</dt>
                    <dd>${tally.noDisplay}</dd>
                    <dt>${t("dao.quorum")}</dt>
                    <dd>${tally.quorumDisplay}</dd>
                  </dl>
                `
              : nothing}
            ${own ? html`<span class="pill on">${own}</span>` : nothing}
          </div>
        </div>
      </div>
    `;
  }

  private renderProposal(dao: DaoSummary, p: DaoProposalSummary) {
    const phase = this.phase(p);
    const pay = parsePayment(p.summaryLine);
    const voting = phase.kind === "voting";
    const ended = phase.kind === "ended";
    const mayVote = dao.canVote && voting && (!p.tally || p.tally.ownVote === null);
    const payable = canPayOut(dao, p, phase);
    return html`
      ${this.backHeader(t("dao.proposal"))}
      <div class="intro">
        ${starSignArt(dao.bullaB58)}
        <div>
          <p class="balance">${paymentTitle(p, this.aliases)}</p>
          <p class="muted small">
            ${dao.name}${pay ? html` · ${t("dao.to_recipient", { address: `${pay.recipientPrefix}…` })}` : nothing}
          </p>
        </div>
      </div>
      ${this.banners()} ${this.renderResult(p, phase)}
      ${mayVote
        ? html`
            <div class="actions">
              <button @click=${() => this.openFlow("vote", true)}>${t("dao.vote_yes")}</button>
              <button class="secondary" @click=${() => this.openFlow("vote", false)}>${t("dao.vote_no")}</button>
            </div>
            <p class="muted small">${t("dao.vote_hint")}</p>
          `
        : nothing}
      ${payable
        ? html`
            <div class="actions">
              <button class=${ended ? "" : "secondary"} @click=${() => this.openFlow("exec")}>
                ${ended ? t("dao.pay_out") : t("dao.pay_out_early")}
              </button>
            </div>
            ${ended ? nothing : html`<p class="muted small">${t("dao.pay_out_early_hint")}</p>`}
          `
        : dao.canExec && voting && !mayVote
          ? html`<p class="muted small">${t("dao.pay_after_pass")}</p>`
          : nothing}
      ${!dao.canVote && !dao.canExec && phase.kind !== "paid"
        ? html`<p class="muted small">${t("dao.follow_only")}</p>`
        : nothing}
      <details>
        <summary>${t("dao.details")}</summary>
        <dl>
          <dt>${t("dao.proposal_id")}</dt>
          <dd class="mono">${p.proposalBullaB58}</dd>
          <dt>${t("dao.voting_time")}</dt>
          <dd>${windowsText(p.durationBlockwindows)}</dd>
          ${p.mintHeight > 0
            ? html`<dt>${t("dao.proposed_at")}</dt>
                <dd>${t("dao.block", { height: p.mintHeight })}</dd>`
            : nothing}
          <dt>${t("dao.voting_closes")}</dt>
          <dd>${t("dao.block", { height: votingEndHeight(p) })}</dd>
          ${p.execHeight > 0
            ? html`<dt>${t("dao.paid_at")}</dt>
                <dd>${t("dao.block", { height: p.execHeight })}</dd>`
            : nothing}
        </dl>
      </details>
    `;
  }

  private backHeader(title: string) {
    return html`
      <div class="back-row">
        <button class="icon" aria-label=${t("common.back")} @click=${() => this.goBack()}>${backArrow()}</button>
        <h2 class="screen-title">${title}</h2>
      </div>
    `;
  }

  // ── Dialogs ──────────────────────────────────────────────────────────

  private field(key: string, label: string, opts: { placeholder?: string; multiline?: boolean; max?: number } = {}) {
    const value = this.form[key] ?? "";
    const onInput = (e: Event) => {
      this.form = { ...this.form, [key]: (e.target as HTMLInputElement | HTMLTextAreaElement).value };
    };
    return html`
      <label for=${`f-${key}`}>${label}</label>
      ${opts.multiline
        ? html`<textarea id=${`f-${key}`} rows="6" spellcheck="false" .value=${value} @input=${onInput}></textarea>`
        : html`<input
            id=${`f-${key}`}
            placeholder=${opts.placeholder ?? ""}
            maxlength=${opts.max ?? 512}
            spellcheck="false"
            autocomplete="off"
            .value=${value}
            @input=${onInput}
          />`}
    `;
  }

  private renderDialog(dialog: Dialog) {
    const close = () => {
      if (!this.busy) this.dialog = null;
    };
    const f = this.form;
    let title = "";
    let body = html``;
    let action: { label: string; enabled: boolean; run: () => void } | null = null;
    switch (dialog.kind) {
      case "import":
        title = t("dao.import");
        body = html`
          ${this.field("name", t("dao.local_name"))} ${this.field("toml", t("dao.import_file"), { multiline: true })}
          <p class="muted small">${t("dao.import_hint")}</p>
        `;
        action = {
          label: t("dao.import"),
          enabled: !!f.name?.trim() && !!f.toml?.trim(),
          run: () =>
            void this.runAction(t("dao.imported"), () => api.daoImport(f.name.trim(), f.toml.trim())),
        };
        break;
      case "create-token": {
        const amount = positiveAmount(f.amount ?? "");
        const alias = (f.alias ?? "").trim();
        title = t("dao.create_token");
        body = html`
          ${this.field("alias", t("dao.token_alias"), { max: 5 })} ${this.field("amount", t("wallet.amount"))}
          ${this.field("recipient", t("dao.recipient"))}
          <p class="muted small">${t("dao.issue_hint")}</p>
        `;
        action = {
          label: t("dao.create_token"),
          enabled: !!amount && addressLooksValid(f.recipient ?? ""),
          run: () =>
            void this.runAction(t("dao.token_issued"), async () => {
              // Issuing can fail after the token exists. Another try must not make a second token.
              const made = this.unissued;
              const tokenId = made?.alias === alias ? made.tokenId : await api.tokenGenerate(alias || undefined);
              this.unissued = { alias, tokenId };
              await api.tokenMint({ tokenId, amount: amount ?? "", recipientAddress: f.recipient.trim() });
              this.unissued = null;
            }),
        };
        break;
      }
      case "issue": {
        const amount = positiveAmount(f.amount ?? "");
        const token = tokenLabel(this.aliases, dialog.authority.tokenId);
        title = t("dao.issue_title", { token });
        body = html`
          ${this.field("amount", t("wallet.amount"))} ${this.field("recipient", t("dao.recipient"))}
          <p class="muted small">${t("dao.issue_hint")}</p>
        `;
        action = {
          label: t("dao.issue_more"),
          enabled: !!amount && addressLooksValid(f.recipient ?? ""),
          run: () =>
            void this.runAction(t("dao.token_issued"), () =>
              api.tokenMint({
                tokenId: dialog.authority.tokenId,
                amount: amount ?? "",
                recipientAddress: f.recipient.trim(),
              }),
            ),
        };
        break;
      }
      case "share":
        title = `${t("dao.share_access")} · ${t(`dao.share_${dialog.role}`)}`;
        body = html`
          <p class="muted small">${t("dao.share_secret_hint")}</p>
          ${dialog.qr
            ? html`<img class="qr" src=${dialog.qr} alt=${t("dao.share_access")} />`
            : html`<p class="muted small">${t("dao.qr_failed")}</p>`}
          <textarea rows="5" readonly .value=${dialog.toml}></textarea>
        `;
        action = {
          label: this.shareCopied ? t("common.copied") : t("common.copy"),
          enabled: true,
          run: () => void this.copyRoleFile(dialog.toml),
        };
        break;
    }
    return html`
      <div class="overlay" @click=${(e: Event) => e.target === e.currentTarget && close()}>
        <div
          class="modal"
          role="dialog"
          aria-modal="true"
          aria-label=${title}
          @keydown=${(e: KeyboardEvent) => e.key === "Escape" && close()}
        >
          <h3>${title}</h3>
          ${body} ${this.error ? html`<p class="banner err" role="alert">${this.error}</p>` : nothing}
          <div class="modal-actions">
            <button class="secondary" ?disabled=${this.busy} @click=${close}>
              ${dialog.kind === "share" ? t("common.close") : t("common.cancel")}
            </button>
            ${action
              ? html`<button ?disabled=${this.busy || !action.enabled} @click=${action.run}>
                  ${this.busy ? t("dao.working") : action.label}
                </button>`
              : nothing}
          </div>
        </div>
      </div>
    `;
  }

  static styles = [
    daoArtStyles,
    css`
    :host {
      display: block;
      padding: 20px;
      max-width: 960px;
    }
    .list.grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(min(100%, 380px), 1fr));
    }
    .card.with-sign,
    .intro,
    .result {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .card.with-sign {
      flex-direction: row;
      align-items: flex-start;
    }
    .with-sign > span,
    .intro > div,
    .result > div {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .result {
      flex-wrap: wrap;
      gap: 12px 28px;
    }
    .result > div {
      flex: 1 1 240px;
    }
    .votes {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 2px 16px;
      margin: 10px 0;
      font-variant-numeric: tabular-nums;
    }
    .votes dt,
    .votes dd {
      margin: 0;
    }
    .needs {
      margin: 18px 0;
      padding: 14px 8px 8px;
      border: 1px solid var(--color-accent-deep);
      border-radius: var(--border-radius-lg);
      background: var(--color-accent-subtle-container);
      border-image: var(--frame-accent-card);
    }
    .needs h3 {
      margin: 0 8px 6px;
      font-size: var(--font-size-md);
      color: var(--color-text-header);
    }
    .needs button {
      display: flex;
      align-items: center;
      gap: 14px;
      inline-size: 100%;
      padding: 8px;
      background: transparent;
      color: var(--color-text-header);
      font-weight: 400;
      text-align: start;
      border-image: none;
    }
    .needs button:hover {
      background: var(--color-row-hover);
    }
    .needs .sign {
      inline-size: 36px;
      block-size: 36px;
    }
    .needs button > span {
      flex: 1;
      min-width: 0;
    }
    .needs b,
    .needs small {
      display: block;
      overflow-wrap: anywhere;
    }
    .needs small {
      font-size: var(--font-size-xs);
      color: var(--color-callout-on);
    }
    .needs i {
      font-style: normal;
      font-size: 1.5rem;
      color: var(--color-accent-muted);
    }
    :host-context([dir="rtl"]) .needs i {
      transform: scaleX(-1);
    }
    .header-row,
    .back-row {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-bottom: 12px;
    }
    .header-row {
      justify-content: space-between;
    }
    /* Match settings-screen .screen-title (Dex/Settings hub title language). */
    h2.screen-title {
      margin: 0;
      font-family: var(--font-family-display);
      font-size: var(--font-size-xl);
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--color-text-header);
    }
    h3.section {
      margin: 24px 0 4px;
      color: var(--color-text-header);
      font-size: var(--font-size-lg);
    }
    h4 {
      margin: 0 0 4px;
      color: var(--color-text-header);
      font-size: var(--font-size-md, 1rem);
    }
    p {
      margin: 4px 0;
      color: var(--color-text-body);
      line-height: 1.5;
    }
    .muted {
      color: var(--color-text-muted);
    }
    .small {
      font-size: var(--font-size-xs);
    }
    .accent {
      color: var(--color-accent-muted);
    }
    .mono {
      font-family: var(--font-family-mono, monospace);
      font-size: var(--font-size-xs);
      word-break: break-all;
    }
    .balance {
      font-size: 1.5rem;
      font-weight: 700;
      color: var(--color-text-header);
    }
    .group {
      margin: 16px 0 8px;
      font-size: var(--font-size-xs);
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--color-text-muted);
    }
    .list {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin: 12px 0;
    }
    .empty-mark {
      width: 40px;
      height: 40px;
      margin-bottom: 8px;
      stroke: var(--color-accent);
      fill: none;
      stroke-width: 1.5;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .card {
      display: block;
      width: 100%;
      box-sizing: border-box;
      text-align: start;
      background: var(--color-charcoal-raised);
      border: 1px solid var(--color-steel-border-muted);
      border-radius: var(--border-radius-lg);
      padding: 14px 16px;
      margin: 12px 0;
      color: inherit;
      font: inherit;
      border-image: var(--frame-card);
    }
    .list .card {
      margin: 0;
    }
    .card.clickable {
      cursor: pointer;
      font-weight: normal;
    }
    .card.clickable:hover:not(:disabled) {
      border-color: var(--color-accent);
      border-image: var(--frame-accent-card);
    }
    .pill {
      display: inline-block;
      margin-top: 6px;
      padding: 2px 10px;
      border-radius: 999px;
      border: 1px solid var(--color-steel-border);
      font-size: var(--font-size-xs);
      color: var(--color-text-muted);
    }
    .pill.on {
      border-color: var(--color-accent);
      color: var(--color-accent-muted);
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin: 14px 0 6px;
    }
    .actions.tight {
      margin: 8px 0 0;
    }
    button {
      padding: 10px 16px;
      border: var(--frame-border);
      border-image: var(--frame-accent);
      border-radius: var(--border-radius-md);
      background: var(--fill-accent);
      color: var(--color-on-accent);
      font-weight: 600;
      font-size: var(--font-size-sm);
      cursor: pointer;
      font-family: inherit;
    }
    button:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }
    button:focus-visible,
    summary:focus-visible,
    input:focus-visible,
    textarea:focus-visible {
      outline: 2px solid var(--color-accent);
      outline-offset: 2px;
    }
    button.secondary {
      background: var(--color-secondary-fill);
      color: var(--color-text-header);
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
    }
    button.small {
      padding: 6px 12px;
      font-size: var(--font-size-xs);
    }
    button.icon {
      background: transparent;
      color: var(--color-text-header);
      font-size: 1.2rem;
      padding: 4px 8px;
      border-image: none;
    }
    button.link {
      background: transparent;
      color: inherit;
      text-decoration: underline;
      padding: 0 0 0 8px;
      font-weight: 500;
      border-image: none;
    }
    .banner {
      padding: 8px 12px;
      border-radius: var(--border-radius-md);
      border: 1px solid var(--color-steel-border);
      font-size: var(--font-size-sm);
      margin: 12px 0;
      word-break: break-word;
      border-image: var(--frame);
    }
    .banner.ok {
      border-color: color-mix(in srgb, var(--color-status-ok) 40%, transparent);
      color: var(--color-status-ok);
    }
    .banner.err {
      border-color: color-mix(in srgb, var(--color-dangerous) 40%, transparent);
      color: var(--color-dangerous);
      border-image: var(--frame-danger);
    }
    details {
      margin-top: 16px;
      border-top: 1px solid var(--color-steel-border-muted);
      border-image: var(--rule-top);
      padding-top: 12px;
    }
    summary {
      cursor: pointer;
      color: var(--color-text-header);
      font-weight: 600;
    }
    dl {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 8px 16px;
      font-size: var(--font-size-sm);
    }
    dt {
      color: var(--color-text-muted);
    }
    dd {
      margin: 0;
      color: var(--color-text-header);
    }
    .overlay {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.7);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 100;
      padding: 20px;
    }
    .modal {
      background: var(--color-charcoal-raised);
      border: 1px solid var(--color-steel-border);
      border-radius: var(--border-radius-lg);
      padding: 24px;
      max-width: 460px;
      width: 100%;
      max-height: calc(100vh - 40px);
      overflow-y: auto;
      box-sizing: border-box;
      border-image: var(--frame-card);
    }
    .modal h3 {
      margin: 0 0 12px;
      color: var(--color-text-header);
    }
    label {
      display: block;
      margin-top: 12px;
      font-size: var(--font-size-sm);
      color: var(--color-text-muted);
    }
    input,
    textarea {
      width: 100%;
      box-sizing: border-box;
      margin-top: 6px;
      padding: 10px 12px;
      border-radius: var(--border-radius-md);
      border: 1px solid var(--color-steel-border);
      background: var(--color-elevated);
      color: var(--color-text-header);
      font-family: inherit;
    }
    textarea {
      font-family: var(--font-family-mono, monospace);
      font-size: var(--font-size-xs);
    }
    .qr {
      display: block;
      margin: 12px auto;
      width: 240px;
      height: 240px;
      image-rendering: pixelated;
      background: #fff;
      border-radius: var(--border-radius-md);
    }
    .modal-actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin-top: 20px;
    }
  `,
  ];
}

declare global {
  interface HTMLElementTagNameMap {
    "dao-screen": DaoScreen;
  }
}
