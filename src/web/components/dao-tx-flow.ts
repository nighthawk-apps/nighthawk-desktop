/*
 * Copyright (c) 2026 Nighthawk Apps
 * All rights reserved.
 */

/*
 * Every DAO transaction runs through this modal, shaped like the mobile send
 * flow: inputs one step at a time → review of everything that will happen →
 * broadcast with progress → result with the ID. Nothing is broadcast before the
 * review step's confirm button.
 */

import { LitElement, html, css, nothing } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import {
  api,
  formatInvokeError,
  spendReady,
  type DaoProposalSummary,
  type DaoSummary,
  type LightSyncState,
} from "../lib/api";
import { formatDrkAtomic, isNativeTokenId, parseAtomicDecimal } from "../lib/amount";
import { addressLooksValid } from "../lib/payment-uri";
import {
  DURATION_PRESETS,
  MAX_WINDOWS,
  NATIVE,
  amountExceedsAvailable,
  canContinue,
  earlyValue,
  isFirstStep,
  newFlow,
  nextStep,
  parsePayment,
  positiveAmount,
  previousStep,
  proposalPhase,
  proposerValue,
  quorumValue,
  selectedToken,
  tokenAliasesFrom,
  tokenLabel,
  yesShare,
  type DaoTxFlowState,
  type DaoTxKind,
  type TokenAliases,
  type TokenChoice,
  type TreasuryNote,
} from "../lib/dao-governance";
import { backArrow, closesText, paymentTitle, phaseDetail, rulesSummary, windowsText } from "../lib/dao-text";
import { mayStillLand } from "../lib/failed-sends";
import { playNighthawkSound } from "../lib/sounds";
import { paymentArt, paymentArtStyles } from "./payment-art";
import { t } from "../i18n";

/** What the DAO screen hands the flow when it opens. */
export interface DaoFlowStart {
  kind: DaoTxKind;
  voteYes?: boolean;
  dao?: DaoSummary;
  proposal?: DaoProposalSummary;
  aliases: TokenAliases;
  /** Proposal tokens (what the treasury holds); fund and create load their own. */
  tokens?: TokenChoice[];
  treasuryNote?: TreasuryNote | null;
  tip: number | null;
}

export interface DaoFlowClosed {
  /** True when a transaction went out, so the screen reloads. */
  sent: boolean;
}

@customElement("dao-tx-flow")
export class DaoTxFlow extends LitElement {
  /** The user hid the balance. */
  @property({ type: Boolean }) discreet = false;
  @property({ attribute: false }) start!: DaoFlowStart;

  @state() private flow: DaoTxFlowState = newFlow("fund");
  @state() private aliases: TokenAliases = {};
  @state() private knownTokens: TokenChoice[] = [];
  @state() private sync: LightSyncState | null = null;
  @state() private resultId = "";
  @state() private error = "";
  @state() private copied = false;
  @state() private customDuration = false;
  @state() private localeTick = 0;
  private sent = false;
  private focusedStep: DaoTxFlowState["step"] | null = null;

  private onLocale = () => {
    this.localeTick++;
  };
  private onSync = (e: Event) => {
    const snap = (e as CustomEvent<LightSyncState>).detail;
    if (snap) this.sync = snap;
  };
  private onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    if (this.flow.step === "success") this.close();
    else this.back();
  };

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener("nh-locale-changed", this.onLocale);
    window.addEventListener("nighthawk-sync-updated", this.onSync);
    window.addEventListener("keydown", this.onKey);
    void api
      .walletLightSync()
      .then((s) => (this.sync = s))
      .catch(() => undefined);
  }

  override disconnectedCallback() {
    window.removeEventListener("nh-locale-changed", this.onLocale);
    window.removeEventListener("nighthawk-sync-updated", this.onSync);
    window.removeEventListener("keydown", this.onKey);
    super.disconnectedCallback();
  }

  override willUpdate(changed: Map<string, unknown>) {
    if (changed.has("start") && this.start) {
      this.aliases = this.start.aliases;
      this.flow = newFlow(this.start.kind, {
        voteYes: this.start.voteYes ?? true,
        tokens: this.start.tokens ?? [],
        treasuryNote: this.start.treasuryNote ?? null,
      });
      this.customDuration = false;
      this.resultId = "";
      this.error = "";
      this.sent = false;
      if (this.start.kind === "fund" || this.start.kind === "create") void this.loadTokens();
    }
  }

  override updated() {
    // Each new step puts keyboard focus on its first field, or on the step's main button.
    if (this.flow.step === this.focusedStep) return;
    this.focusedStep = this.flow.step;
    const target =
      this.shadowRoot?.querySelector<HTMLElement>("[data-autofocus]") ??
      this.shadowRoot?.querySelector<HTMLElement>("button.primary:not(:disabled)");
    target?.focus();
  }

  /** Fund: DRK plus every other token the wallet holds. Create: tokens the wallet knows. */
  private async loadTokens() {
    const started = this.start;
    const kind = this.flow.kind;
    try {
      const [balances, authorities, drkAtomic] = await Promise.all([
        api.listTokenBalances(),
        api.listMintAuthorities().catch(() => []),
        api.walletBalance().catch(() => null),
      ]);
      if (this.start !== started || this.flow.kind !== kind) return;
      const aliases = { ...this.aliases, ...tokenAliasesFrom(balances, authorities) };
      this.aliases = aliases;
      if (kind === "fund") {
        const drk = drkAtomic === null ? null : parseAtomicDecimal(drkAtomic);
        const others = balances
          .filter((b) => !isNativeTokenId(b.tokenId) && (parseAtomicDecimal(b.balanceAtomic) ?? 0n) > 0n)
          .map((b) => ({
            tokenArg: b.tokenId,
            label: tokenLabel(aliases, b.tokenId),
            available: formatDrkAtomic(parseAtomicDecimal(b.balanceAtomic) ?? 0n),
          }));
        const native = { tokenArg: null, label: NATIVE, available: drk === null ? null : formatDrkAtomic(drk) };
        this.flow = { ...this.flow, tokens: [native, ...others] };
      } else {
        const ids = [...new Set([...authorities.map((a) => a.tokenId), ...balances.map((b) => b.tokenId)])];
        this.knownTokens = ids
          .filter((id) => !isNativeTokenId(id))
          .map((id) => ({ tokenArg: id, label: tokenLabel(aliases, id), available: null }));
      }
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    }
  }

  private edit(patch: Partial<DaoTxFlowState>) {
    this.flow = { ...this.flow, ...patch };
  }

  private next() {
    this.flow = nextStep(this.flow);
  }

  private back() {
    const previous = previousStep(this.flow);
    if (previous === null) this.close();
    else this.flow = previous;
  }

  private close() {
    if (this.flow.step === "sending") return;
    this.dispatchEvent(
      new CustomEvent<DaoFlowClosed>("dao-flow-closed", {
        detail: { sent: this.sent },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private async confirm() {
    if (this.flow.step !== "review" || !spendReady(this.sync)) return;
    this.flow = { ...this.flow, step: "sending" };
    this.error = "";
    try {
      this.resultId = await this.broadcast();
      this.sent = true;
      this.flow = { ...this.flow, step: "success" };
      playNighthawkSound("sent");
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
      this.flow = { ...this.flow, step: "failed" };
    }
  }

  private broadcast(): Promise<string> {
    const f = this.flow;
    const daoName = this.start.dao?.name ?? "";
    const proposalId = this.start.proposal?.proposalBullaB58 ?? "";
    const tokenArg = selectedToken(f)?.tokenArg ?? undefined;
    switch (f.kind) {
      case "propose":
        return api.daoProposeTransfer({
          daoName,
          durationBlockwindows: f.durationWindows,
          amount: positiveAmount(f.amountInput) ?? "",
          tokenId: tokenArg,
          recipientAddress: f.recipient.trim(),
        });
      case "fund":
        return api.daoFund({ daoName, amount: positiveAmount(f.amountInput) ?? "", tokenId: tokenArg });
      case "vote":
        return api.daoVote(proposalId, f.voteYes);
      case "exec":
        return api.daoExecProposal(proposalId);
      case "create":
        return api.daoCreate({
          name: f.name.trim(),
          proposerLimit: proposerValue(f) ?? "",
          quorum: quorumValue(f) ?? "",
          earlyExecQuorum: earlyValue(f) ?? "",
          approvalRatio: yesShare(f) ?? 0,
          govTokenId: f.governanceToken.trim(),
        });
    }
  }

  /** Failed → review → broadcast again with the same inputs. */
  private retry() {
    this.flow = { ...this.flow, step: "review" };
    void this.confirm();
  }

  private async copyResult() {
    try {
      await navigator.clipboard.writeText(this.resultId);
      this.copied = true;
      window.setTimeout(() => (this.copied = false), 1_500);
    } catch {
      /* clipboard refused; the ID stays selectable */
    }
  }

  private async pasteRecipient() {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) this.edit({ recipient: text });
    } catch {
      /* clipboard refused */
    }
  }

  // ── Copy ─────────────────────────────────────────────────────────────

  private flowTitle(): string {
    switch (this.flow.kind) {
      case "propose":
        return t("dao.propose_payment");
      case "fund":
        return t("dao.add_funds");
      case "vote":
        return this.flow.voteYes ? t("dao.vote_yes") : t("dao.vote_no");
      case "exec":
        return t("dao.pay_out");
      case "create":
        return t("dao.start");
    }
  }

  private subtitle(): string {
    const name = this.start.dao?.name;
    return name ? `${this.flowTitle()} · ${name}` : this.flowTitle();
  }

  private stepTitle(): string {
    switch (this.flow.step) {
      case "amount":
        return this.flow.kind === "fund" ? t("dao.how_much_add") : t("dao.how_much_pay");
      case "recipient":
        return t("dao.who_paid");
      case "duration":
        return t("dao.how_long");
      case "details":
        return t("dao.name_and_token");
      case "rules":
        return t("dao.voting_rules");
      default:
        return t("dao.review");
    }
  }

  private confirmLabel(): string {
    if (this.flow.kind === "propose") return t("dao.confirm_propose");
    if (this.flow.kind === "create") return t("dao.create_dao");
    return this.flowTitle();
  }

  private proposalTitle(): string {
    const p = this.start.proposal;
    return p ? paymentTitle(p, this.aliases) : t("dao.one_payment");
  }

  // ── Render ───────────────────────────────────────────────────────────

  render() {
    void this.localeTick;
    const f = this.flow;
    const result = f.step === "sending" || f.step === "success" || f.step === "failed";
    return html`
      <div
        class="overlay"
        @click=${(e: Event) => {
          if (e.target === e.currentTarget && f.step !== "sending") this.close();
        }}
      >
        <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="flow-title">
          <div class="top">
            ${result
              ? html`<span></span>`
              : html`
                  <button
                    class="icon"
                    aria-label=${isFirstStep(f) ? t("common.close") : t("common.back")}
                    @click=${() => this.back()}
                  >
                    ${isFirstStep(f) ? "✕" : backArrow()}
                  </button>
                `}
            <span class="subtitle">${this.subtitle()}</span>
          </div>
          ${result ? this.renderResult() : this.renderInput()}
        </div>
      </div>
    `;
  }

  private renderInput() {
    const f = this.flow;
    const review = f.step === "review";
    const ready = spendReady(this.sync);
    return html`
      <h3 id="flow-title">${this.stepTitle()}</h3>
      <div class="body">${this.renderStep()}</div>
      ${this.error && !review ? html`<p class="err">${this.error}</p>` : nothing}
      ${review && !ready ? html`<p class="hint center">${t("dao.wait_sync")}</p>` : nothing}
      <button
        class="primary"
        ?disabled=${review ? !ready : !canContinue(f)}
        @click=${() => (review ? this.confirm() : this.next())}
      >
        ${review ? this.confirmLabel() : t("dao.continue")}
      </button>
    `;
  }

  private renderStep() {
    switch (this.flow.step) {
      case "amount":
        return this.renderAmount();
      case "recipient":
        return this.renderRecipient();
      case "duration":
        return this.renderDuration();
      case "details":
        return this.renderDetails();
      case "rules":
        return this.renderRules();
      default:
        return this.renderReview();
    }
  }

  private renderAmount() {
    const f = this.flow;
    const token = selectedToken(f);
    const over = amountExceedsAvailable(f);
    let balance = "";
    if (f.kind === "propose") {
      if (token?.available) {
        balance = t("dao.treasury_holds", { amount: token.available, token: f.tokenLabel });
      } else if (f.treasuryNote && f.treasuryNote.kind !== "empty") {
        balance =
          f.treasuryNote.kind === "noKey"
            ? t("dao.treasury_no_key")
            : f.treasuryNote.kind === "pending"
              ? t("dao.treasury_pending")
              : f.treasuryNote.text;
      } else {
        balance = t("dao.treasury_holds_none", { token: f.tokenLabel });
      }
    } else if (token?.available && !this.discreet) {
      balance = t("dao.you_have", { amount: token.available, token: f.tokenLabel });
    }
    return html`
      ${f.tokens.length > 1
        ? html`
            <label for="token">${t("dao.token")}</label>
            <select
              id="token"
              @change=${(e: Event) => {
                const value = (e.target as HTMLSelectElement).value;
                const choice = f.tokens.find((c) => (c.tokenArg ?? "") === value);
                this.edit({
                  tokenArg: value,
                  tokenLabel: choice?.label ?? NATIVE,
                });
              }}
            >
              ${f.tokens.map(
                (c) =>
                  html`<option value=${c.tokenArg ?? ""} .selected=${(c.tokenArg ?? "") === f.tokenArg}>${c.label}</option>`,
              )}
            </select>
          `
        : nothing}
      <div class="amount-row">
        <input
          class="amount ${over ? "invalid" : ""}"
          inputmode="decimal"
          placeholder="0"
          aria-label=${t("wallet.amount")}
          data-autofocus
          .value=${f.amountInput}
          @input=${(e: Event) => this.edit({ amountInput: (e.target as HTMLInputElement).value })}
          @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.next()}
        />
        <span class="unit">${f.tokenLabel}</span>
      </div>
      ${balance ? html`<p class="${over && f.kind === "propose" ? "err" : "hint"} center">${balance}</p>` : nothing}
      ${over && f.kind === "fund" ? html`<p class="err center">${t("dao.more_than_you_have")}</p>` : nothing}
      ${f.kind === "fund" ? html`<p class="hint">${t("dao.fund_hint")}</p>` : nothing}
    `;
  }

  private renderRecipient() {
    const f = this.flow;
    const invalid = f.recipient.trim() !== "" && !addressLooksValid(f.recipient);
    return html`
      <div class="field-row">
        <input
          class=${invalid ? "invalid" : ""}
          placeholder=${t("dao.recipient_placeholder")}
          aria-label=${t("dao.recipient_placeholder")}
          aria-invalid=${invalid ? "true" : "false"}
          spellcheck="false"
          autocomplete="off"
          data-autofocus
          .value=${f.recipient}
          @input=${(e: Event) => this.edit({ recipient: (e.target as HTMLInputElement).value })}
          @keydown=${(e: KeyboardEvent) => e.key === "Enter" && this.next()}
        />
        <button class="secondary" @click=${() => this.pasteRecipient()}>${t("dao.paste")}</button>
      </div>
      ${invalid ? html`<p class="err">${t("dao.recipient_invalid")}</p>` : nothing}
      <p class="hint">${t("dao.recipient_hint")}</p>
    `;
  }

  private renderDuration() {
    const f = this.flow;
    const preset = !this.customDuration && (DURATION_PRESETS as readonly number[]).includes(f.durationWindows);
    return html`
      <div class="choices" role="radiogroup" aria-labelledby="flow-title">
        ${DURATION_PRESETS.map(
          (w) => html`
            <button
              role="radio"
              aria-checked=${preset && f.durationWindows === w ? "true" : "false"}
              class="choice ${preset && f.durationWindows === w ? "on" : ""}"
              @click=${() => {
                this.customDuration = false;
                this.edit({ durationWindows: w });
              }}
            >
              ${windowsText(w)}
              ${this.closesLine(w)}
            </button>
          `,
        )}
        <button
          role="radio"
          aria-checked=${preset ? "false" : "true"}
          class="choice ${preset ? "" : "on"}"
          @click=${() => (this.customDuration = true)}
        >
          ${t("dao.custom")}
        </button>
      </div>
      ${preset
        ? nothing
        : html`
            <input
              type="range"
              min="1"
              max=${MAX_WINDOWS}
              aria-label=${t("dao.voting_time")}
              .value=${String(f.durationWindows)}
              @input=${(e: Event) => this.edit({ durationWindows: Number((e.target as HTMLInputElement).value) })}
            />
            <p class="center strong">${windowsText(f.durationWindows)}</p>
            ${this.closesLine(f.durationWindows)}
          `}
      <p class="hint">${t("dao.duration_hint")}</p>
    `;
  }

  /** When a proposal sent now would really close; the chain rounds to the current window. */
  private closesLine(windows: number) {
    const text = closesText(this.start.tip, windows);
    return text ? html`<span class="closes">${text}</span>` : nothing;
  }

  private renderDetails() {
    const f = this.flow;
    return html`
      <label for="dao-name">${t("dao.name")}</label>
      <input
        id="dao-name"
        placeholder=${t("dao.name_placeholder")}
        data-autofocus
        .value=${f.name}
        @input=${(e: Event) => this.edit({ name: (e.target as HTMLInputElement).value })}
      />
      <label for="gov-token">${t("dao.governance_token")}</label>
      <input
        id="gov-token"
        list="known-tokens"
        placeholder=${t("dao.token_id")}
        spellcheck="false"
        autocomplete="off"
        .value=${f.governanceToken}
        @input=${(e: Event) => this.edit({ governanceToken: (e.target as HTMLInputElement).value })}
      />
      <datalist id="known-tokens">
        ${this.knownTokens.map((c) => html`<option value=${c.tokenArg ?? ""}>${c.label}</option>`)}
      </datalist>
      <p class="hint">${t("dao.governance_token_hint")}</p>
    `;
  }

  private renderRules() {
    const f = this.flow;
    const field = (
      id: string,
      label: string,
      hint: string,
      value: string,
      invalid: boolean,
      key: "yesSharePercent" | "quorum" | "proposerMinimum" | "earlyQuorum",
      autofocus = false,
    ) => html`
      <label for=${id}>${label}</label>
      <input
        id=${id}
        inputmode="decimal"
        class=${invalid ? "invalid" : ""}
        aria-invalid=${invalid ? "true" : "false"}
        ?data-autofocus=${autofocus}
        .value=${value}
        @input=${(e: Event) => {
          const patch: Partial<DaoTxFlowState> = {};
          patch[key] = (e.target as HTMLInputElement).value;
          this.edit(patch);
        }}
      />
      <p class="hint">${hint}</p>
    `;
    return html`
      ${field(
        "yes",
        t("dao.yes_share"),
        t("dao.yes_share_hint"),
        f.yesSharePercent,
        yesShare(f) === null,
        "yesSharePercent",
        true,
      )}
      ${field("quorum", t("dao.quorum"), t("dao.quorum_hint"), f.quorum, quorumValue(f) === null, "quorum")}
      ${field(
        "proposer",
        t("dao.proposer_minimum"),
        t("dao.proposer_minimum_hint"),
        f.proposerMinimum,
        proposerValue(f) === null,
        "proposerMinimum",
      )}
      ${field(
        "early",
        t("dao.early_quorum"),
        t("dao.early_quorum_hint"),
        f.earlyQuorum,
        f.earlyQuorum.trim() !== "" && earlyValue(f) === null,
        "earlyQuorum",
      )}
    `;
  }

  private reviewHeadline(): string {
    const f = this.flow;
    switch (f.kind) {
      case "propose":
      case "fund":
        return `${positiveAmount(f.amountInput) ?? f.amountInput} ${f.tokenLabel}`;
      case "vote":
        return f.voteYes ? t("dao.vote_yes") : t("dao.vote_no");
      case "exec":
        return this.proposalTitle();
      case "create":
        return f.name.trim();
    }
  }

  private reviewLines(): [string, string][] {
    const f = this.flow;
    const dao = this.start.dao;
    const daoName = dao?.name ?? "";
    const fee: [string, string] = [t("dao.network_fee"), t("dao.network_fee_value")];
    const treasuryOf = t("dao.treasury_of", { name: daoName });
    const proposal = this.start.proposal;
    const payment = proposal ? parsePayment(proposal.summaryLine) : null;
    const payTo: [string, string] | null = payment ? [t("dao.pay_to"), `${payment.recipientPrefix}…`] : null;
    const phase: [string, string] | null = proposal
      ? [t("dao.voting"), phaseDetail(proposalPhase(proposal, this.start.tip))]
      : null;
    const lines: ([string, string] | null)[] = (() => {
      switch (f.kind) {
        case "propose":
          return [
            [t("dao.dao"), daoName],
            [t("dao.pay_to"), f.recipient.trim()],
            [
              t("dao.voting_time"),
              [windowsText(f.durationWindows), closesText(this.start.tip, f.durationWindows)]
                .filter(Boolean)
                .join(" · "),
            ],
            dao ? [t("dao.passes_when"), rulesSummary(dao)] : null,
            fee,
          ];
        case "fund":
          return [[t("dao.to"), treasuryOf], fee];
        case "vote":
          return [
            [t("dao.proposal"), this.proposalTitle()],
            payTo,
            [t("dao.dao"), daoName],
            phase,
            dao
              ? [t("dao.vote_weight"), t("dao.vote_weight_value", { token: tokenLabel(this.aliases, dao.govTokenId) })]
              : null,
            fee,
          ];
        case "exec":
          return [payTo, [t("dao.from"), treasuryOf], phase, fee];
        case "create":
          return [
            [t("dao.governance_token"), tokenLabel(this.aliases, f.governanceToken)],
            [t("dao.yes_share"), `${positiveAmount(f.yesSharePercent) ?? f.yesSharePercent}%`],
            [t("dao.quorum"), quorumValue(f) ?? ""],
            [t("dao.proposer_minimum"), proposerValue(f) ?? ""],
            [t("dao.early_quorum"), earlyValue(f) ?? ""],
            fee,
          ];
      }
    })();
    return lines.filter((l): l is [string, string] => l !== null);
  }

  private reviewNotes(): string[] {
    const f = this.flow;
    switch (f.kind) {
      case "propose":
        return [t("dao.propose_note")];
      case "fund":
        return [t("dao.fund_note")];
      case "vote":
        return [t("dao.vote_note")];
      case "exec": {
        const voting = this.start.proposal
          ? proposalPhase(this.start.proposal, this.start.tip).kind === "voting"
          : false;
        return [voting ? t("dao.exec_early_note") : t("dao.exec_note")];
      }
      case "create":
        return [t("dao.create_note")];
    }
  }

  private renderReview() {
    return html`
      <p class="headline">${this.reviewHeadline()}</p>
      <dl class="review">
        ${this.reviewLines().map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}
      </dl>
      ${this.reviewNotes().map((n) => html`<p class="hint">${n}</p>`)}
    `;
  }

  private renderResult() {
    const f = this.flow;
    const kind = f.kind;
    if (f.step === "sending") {
      return html`
        <div class="result" role="status" aria-live="polite">
          <div class="spinner" aria-hidden="true"></div>
          ${paymentArt("sending")}
          <h3 id="flow-title">${t(`dao.sending_${kind}`)}</h3>
          <p class="hint center">${t("dao.proving_hint")}</p>
        </div>
      `;
    }
    if (f.step === "success") {
      const idLabel = kind === "propose" ? t("dao.result_proposal") : t("dao.result_tx");
      return html`
        <div class="result" role="status" aria-live="polite">
          <div class="badge ok" aria-hidden="true">✓</div>
          ${paymentArt("sent")}
          <h3 id="flow-title">${t(`dao.success_${kind}`)}</h3>
          <p class="center">${t(`dao.success_${kind}_body`)}</p>
          ${kind !== "create" && this.resultId
            ? html`
                <div class="id-row">
                  <span class="id-label">${idLabel}</span>
                  <code>${this.resultId}</code>
                  <button class="secondary small" @click=${() => this.copyResult()}>
                    ${this.copied ? t("common.copied") : t("common.copy")}
                  </button>
                </div>
              `
            : nothing}
        </div>
        <button class="primary" @click=${() => this.close()}>${t("common.done")}</button>
      `;
    }
    const lost = mayStillLand(this.error);
    return html`
      <div class="result" role="alert">
        <div class="badge fail" aria-hidden="true">✕</div>
        ${paymentArt("failed")}
        <h3 id="flow-title">${t("dao.failed_title")}</h3>
        ${this.error ? html`<p class="err center">${this.error}</p>` : nothing}
        ${lost ? nothing : html`<p class="hint center">${t("dao.failed_hint")}</p>`}
      </div>
      ${lost ? nothing : html`<button class="primary" @click=${() => this.retry()}>${t("common.retry")}</button>`}
      <button class="link" @click=${() => this.close()}>${t("common.close")}</button>
    `;
  }

  static styles = [
    paymentArtStyles,
    css`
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
    .sheet {
      background: var(--color-charcoal-raised);
      border: 1px solid var(--color-steel-border);
      border-radius: var(--border-radius-lg);
      padding: 20px 24px 24px;
      width: 100%;
      max-width: 460px;
      max-height: calc(100vh - 40px);
      overflow-y: auto;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      border-image: var(--frame-card);
    }
    .top {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 32px;
    }
    .subtitle {
      font-size: var(--font-size-sm);
      color: var(--color-text-muted);
    }
    h3 {
      margin: 12px 0 16px;
      text-align: center;
      color: var(--color-text-header);
      font-size: var(--font-size-lg);
    }
    .body {
      min-height: 140px;
    }
    label {
      display: block;
      margin-top: 12px;
      font-size: var(--font-size-sm);
      color: var(--color-text-muted);
    }
    input,
    select {
      width: 100%;
      box-sizing: border-box;
      margin-top: 6px;
      padding: 10px 12px;
      border-radius: var(--border-radius-md);
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
      background: var(--color-elevated);
      color: var(--color-text-header);
      font-family: inherit;
      font-size: var(--font-size-sm);
    }
    input:focus,
    select:focus {
      border-image: var(--frame-accent);
    }
    input:focus-visible,
    select:focus-visible,
    button:focus-visible {
      outline: 2px solid var(--color-accent);
      outline-offset: 2px;
    }
    input.invalid {
      border-color: var(--color-dangerous);
      border-image: var(--frame-danger);
    }
    input[type="range"] {
      padding: 0;
      border: none;
      border-image: none;
      background: transparent;
      accent-color: var(--color-accent);
    }
    .amount-row {
      display: flex;
      align-items: baseline;
      justify-content: center;
      gap: 8px;
      margin-top: 8px;
    }
    input.amount {
      font-size: 2rem;
      text-align: center;
      max-width: 260px;
    }
    .unit {
      font-size: var(--font-size-lg);
      color: var(--color-text-muted);
    }
    .field-row {
      display: flex;
      gap: 8px;
      align-items: flex-end;
    }
    .field-row button {
      flex: 0 0 auto;
    }
    .choices {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
      gap: 8px;
      margin-bottom: 12px;
    }
    .choice {
      background: var(--color-elevated);
      color: var(--color-text-header);
      border: 1px solid var(--color-steel-border);
      font-weight: 500;
      border-image: var(--frame);
    }
    .choice.on {
      border-color: var(--color-accent);
      background: var(--fill-choice);
      border-image: var(--frame-accent);
    }
    .closes {
      display: block;
      color: var(--color-text-muted);
      font-size: var(--font-size-xs);
      font-weight: 400;
      margin-top: 2px;
    }
    p + .closes {
      text-align: center;
    }
    .hint {
      color: var(--color-text-muted);
      font-size: var(--font-size-xs);
      margin: 8px 0 0;
      line-height: 1.5;
    }
    .err {
      color: var(--color-dangerous);
      font-size: var(--font-size-sm);
      margin: 8px 0 0;
      word-break: break-word;
    }
    .center {
      text-align: center;
    }
    .strong {
      color: var(--color-text-header);
      font-weight: 600;
      margin: 8px 0 0;
    }
    .headline {
      text-align: center;
      font-size: 1.6rem;
      font-weight: 700;
      color: var(--color-text-header);
      margin: 0 0 16px;
      word-break: break-word;
    }
    dl.review {
      display: grid;
      grid-template-columns: max-content 1fr;
      gap: 10px 16px;
      margin: 0 0 8px;
      padding: 12px 0;
      border-top: 1px solid var(--color-steel-border-muted);
      border-bottom: 1px solid var(--color-steel-border-muted);
      border-image: var(--rule-both);
      font-size: var(--font-size-sm);
    }
    dt {
      color: var(--color-text-muted);
    }
    dd {
      margin: 0;
      color: var(--color-text-header);
      text-align: end;
      overflow-wrap: anywhere;
    }
    button {
      padding: 10px 14px;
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
    button.secondary {
      background: var(--color-secondary-fill);
      color: var(--color-text-header);
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
    }
    button.small {
      padding: 6px 10px;
      font-size: var(--font-size-xs);
    }
    button.icon {
      background: transparent;
      color: var(--color-text-header);
      font-size: 1.1rem;
      padding: 4px 8px;
      border-image: none;
    }
    button.primary {
      margin-top: 20px;
      width: 100%;
      padding: 12px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    button.link {
      margin-top: 8px;
      background: transparent;
      color: var(--color-text-muted);
      border-image: none;
    }
    .result {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4px;
      padding: 16px 0 0;
    }
    .result p {
      margin: 4px 0;
      color: var(--color-text-body);
    }
    .badge {
      width: 56px;
      height: 56px;
      border-radius: 50%;
      display: var(--badge-display, grid);
      place-items: center;
      font-size: 1.6rem;
      font-weight: 700;
    }
    .badge.ok {
      background: color-mix(in srgb, var(--color-status-ok) 20%, transparent);
      color: var(--color-status-ok);
    }
    .badge.fail {
      background: color-mix(in srgb, var(--color-dangerous) 20%, transparent);
      color: var(--color-dangerous);
    }
    .spinner {
      display: var(--badge-display, block);
      width: 48px;
      height: 48px;
      border-radius: 50%;
      border: 4px solid var(--color-steel-border);
      border-top-color: var(--color-accent);
      animation: spin 1s linear infinite;
    }
    @keyframes spin {
      to {
        transform: rotate(360deg);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .spinner {
        animation-duration: 3s;
      }
    }
    .id-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 8px;
      margin-top: 12px;
      font-size: var(--font-size-xs);
    }
    .id-label {
      color: var(--color-text-muted);
    }
    code {
      font-family: var(--font-family-mono, monospace);
      color: var(--color-text-header);
      word-break: break-all;
      user-select: all;
    }
  `,
  ];
}

declare global {
  interface HTMLElementTagNameMap {
    "dao-tx-flow": DaoTxFlow;
  }
}
