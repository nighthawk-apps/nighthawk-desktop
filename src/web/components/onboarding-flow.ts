import { LitElement, html, css } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { api, formatInvokeError, type Network } from "../lib/api";
import { t } from "../i18n";
import {
  firstWrongWord,
  isDarkfiMnemonicWordCount,
  pickWordNumbers,
  splitMnemonicWords,
} from "../lib/seed-check";
import { playNighthawkSound } from "../lib/sounds";
import "./other-wallets";

@customElement("onboarding-flow")
export class OnboardingFlow extends LitElement {
  /** The wallet is here but its key is lost: only the 22 words are asked for. */
  @property({ type: Boolean }) recover = false;
  @state() private step: "welcome" | "create" | "check" | "restore" = "welcome";
  @state() private network: Network = "testnet";
  @state() private mnemonic: string[] = [];
  /** The words the user types back, by their number, before the wallet is made. */
  @state() private askedWords: number[] = [];
  private answers: Record<number, string> = {};
  @state() private restoreText = "";
  @state() private birthday = 0;
  @state() private error = "";
  @state() private busy = false;
  @state() private checkingExisting = true;
  private mode: "create" | "restore" = "create";

  override async connectedCallback() {
    super.connectedCallback();
    if (this.recover) {
      this.checkingExisting = false;
      this.startRestore();
      return;
    }
    await this.enterExistingWallet();
  }

  protected override willUpdate() {
    this.toggleAttribute("street", this.checkingExisting || this.step === "welcome");
  }

  /** Vault on disk means this device already has a wallet — open it. */
  private async enterExistingWallet(): Promise<boolean> {
    try {
      if (!(await api.walletExists())) {
        this.checkingExisting = false;
        return false;
      }
      this.walletReady(await api.openWallet());
      return true;
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
      this.checkingExisting = false;
      return false;
    }
  }

  /** `detail` is a warning to show over the open wallet, or null. */
  private walletReady(warning: string | null = null) {
    this.dispatchEvent(
      new CustomEvent<string | null>("wallet-ready", {
        detail: warning,
        bubbles: true,
        composed: true,
      }),
    );
  }

  private leaveRestore() {
    if (this.recover) this.dispatchEvent(new CustomEvent("recover-cancelled"));
    else this.step = "welcome";
  }

  static styles = css`
    :host {
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      padding: 24px;
    }
    :host([street]) {
      background: var(--art-street, none);
    }
    .card {
      width: min(480px, 100%);
      background: var(--color-charcoal-raised);
      border: 1px solid var(--color-steel-border);
      border-radius: var(--border-radius-xl);
      padding: 28px;
      border-image: var(--frame-card);
    }
    /* The steps with the recovery words stay plain: no drawing, no grain. */
    :host(:not([street])) .card {
      border-image: none;
    }
    h1 {
      font-size: var(--font-size-2xl);
      margin-bottom: 8px;
    }
    p {
      color: var(--color-text-muted);
      margin-top: 0;
    }
    .actions {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-top: 20px;
    }
    button,
    select,
    input,
    textarea {
      font-family: inherit;
      font-size: var(--font-size-md);
      border-radius: var(--border-radius-md);
      border: 1px solid var(--color-steel-border);
      border-image: var(--frame);
      background: var(--color-elevated);
      color: var(--color-text-header);
      padding: 12px 14px;
    }
    select:focus,
    input:focus,
    textarea:focus {
      border-image: var(--frame-accent);
    }
    button.primary {
      background: var(--fill-accent);
      color: var(--color-on-accent);
      border: var(--frame-border);
      border-image: var(--frame-accent);
      font-weight: 600;
      cursor: pointer;
    }
    button.secondary {
      background: var(--color-secondary-fill);
      cursor: pointer;
      border-image: var(--frame);
    }
    button:disabled {
      opacity: 0.6;
      cursor: wait;
    }
    .words {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 6px;
      font-size: var(--font-size-sm);
      margin: 12px 0;
    }
    .err {
      color: var(--color-dangerous);
      font-size: var(--font-size-sm);
    }
    label {
      display: block;
      margin-top: 12px;
      color: var(--color-text-muted);
      font-size: var(--font-size-sm);
    }
  `;

  private async startCreate() {
    this.error = "";
    this.busy = true;
    try {
      this.mnemonic = await api.generateMnemonic();
      this.birthday = await api.newWalletBirthday(this.network);
      this.mode = "create";
      this.step = "create";
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
    } finally {
      this.busy = false;
    }
  }

  private startCheck() {
    this.error = "";
    this.answers = {};
    this.askedWords = pickWordNumbers(this.mnemonic.length);
    this.step = "check";
  }

  private async finishCheck() {
    const wrong = firstWrongWord(this.mnemonic, this.askedWords, this.answers);
    if (wrong === null) return this.finish();
    this.error = t("onboarding.word_wrong", { n: String(wrong) });
  }

  private backToWords() {
    this.error = "";
    this.step = "create";
  }

  private startRestore() {
    // Create → Back → Restore must not carry the new-seed birthday (today's tip)
    // or the generated phrase into a restore, which would skip older history.
    this.birthday = 0;
    this.mnemonic = [];
    this.mode = "restore";
    this.step = "restore";
  }

  private async finish() {
    this.error = "";
    if (this.mode === "restore") {
      this.mnemonic = splitMnemonicWords(this.restoreText);
      if (!isDarkfiMnemonicWordCount(this.mnemonic)) {
        this.error = t("onboarding.enter_full_seed");
        return;
      }
    }
    this.busy = true;
    try {
      if (this.recover) {
        const warning = await api.recoverWallet(this.mnemonic);
        this.walletReady(warning);
        return;
      }
      const args = {
        mnemonic: this.mnemonic,
        network: this.network,
        birthdayHeight:
          this.mode === "create"
            ? this.birthday
            : this.birthday > 0
              ? this.birthday
              : -1,
      };
      if (this.mode === "create") await api.createWallet(args);
      else await api.restoreWallet(args);
      playNighthawkSound("receive");
      this.walletReady();
    } catch (e: unknown) {
      this.error = formatInvokeError(e);
      if (/already exists/i.test(this.error)) {
        await this.enterExistingWallet();
      }
    } finally {
      this.busy = false;
    }
  }

  render() {
    if (this.checkingExisting) {
      return html`<div class="card">
        <h1>${t("app.name")}</h1>
        <p>${t("onboarding.opening_wallet")}</p>
      </div>`;
    }
    return html`
      <div class="card">
        ${this.step === "welcome"
          ? html`
              <h1>${t("app.name")}</h1>
              <p>${t("onboarding.tagline")}</p>
              <label>${t("network.label")}</label>
              <select
                .value=${this.network}
                @change=${(e: Event) =>
                  (this.network = (e.target as HTMLSelectElement).value as Network)}
              >
                <option value="testnet">${t("onboarding.testnet_label")}</option>
                <option value="mainnet">${t("network.mainnet")}</option>
              </select>
              <div class="actions">
                <button class="primary" ?disabled=${this.busy} @click=${this.startCreate}>
                  ${t("wallet.create")}
                </button>
                <button class="secondary" @click=${this.startRestore}>
                  ${t("onboarding.restore_from_seed")}
                </button>
              </div>
              <other-wallets></other-wallets>
            `
          : null}
        ${this.step === "create"
          ? html`
              <h1>${t("wallet.backup_seed")}</h1>
              <p>${t("onboarding.backup_hint")}</p>
              <p>${t("wallet.birthday")} ${this.birthday}</p>
              <div class="words">
                ${this.mnemonic.map((w, i) => html`<div>${i + 1}. ${w}</div>`)}
              </div>
              <div class="actions">
                <button class="primary" @click=${this.startCheck}>${t("dao.continue")}</button>
                <button class="secondary" @click=${() => (this.step = "welcome")}>
                  ${t("common.back")}
                </button>
              </div>
            `
          : null}
        ${this.step === "check"
          ? html`
              <h1>${t("onboarding.check_title")}</h1>
              <p>${t("onboarding.check_hint")}</p>
              ${this.askedWords.map(
                (n) => html`<label for="word-${n}">${t("onboarding.word_number", { n: String(n) })}</label>
                  <input
                    id="word-${n}"
                    autocomplete="off"
                    autocapitalize="off"
                    spellcheck="false"
                    ?disabled=${this.busy}
                    @input=${(e: Event) =>
                      (this.answers[n] = (e.target as HTMLInputElement).value)}
                    @keydown=${(e: KeyboardEvent) => {
                      if (e.key === "Enter" && !this.busy) void this.finishCheck();
                    }}
                  />`,
              )}
              <div class="actions">
                <button class="primary" ?disabled=${this.busy} @click=${this.finishCheck}>
                  ${this.busy ? t("common.creating") : t("common.finish")}
                </button>
                <button class="secondary" ?disabled=${this.busy} @click=${this.backToWords}>
                  ${t("common.back")}
                </button>
              </div>
            `
          : null}
        ${this.step === "restore"
          ? html`
              <h1>${t("onboarding.restore_title")}</h1>
              <textarea
                rows="5"
                placeholder=${t("onboarding.seed_placeholder")}
                .value=${this.restoreText}
                @input=${(e: Event) =>
                  (this.restoreText = (e.target as HTMLTextAreaElement).value)}
              ></textarea>
              ${this.recover
                ? null
                : html`<label>${t("wallet.birthday")}</label>
                    <input
                      type="number"
                      .value=${String(this.birthday)}
                      @input=${(e: Event) =>
                        (this.birthday = Number((e.target as HTMLInputElement).value) || 0)}
                    />`}
              <div class="actions">
                <button class="primary" ?disabled=${this.busy} @click=${this.finish}>
                  ${this.busy ? t("onboarding.restoring") : t("onboarding.restore_wallet")}
                </button>
                <button class="secondary" ?disabled=${this.busy} @click=${this.leaveRestore}>
                  ${t("common.back")}
                </button>
              </div>
            `
          : null}
        ${this.error ? html`<p class="err">${this.error}</p>` : null}
      </div>
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "onboarding-flow": OnboardingFlow;
  }
}
