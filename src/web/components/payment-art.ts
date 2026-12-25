/*
 * The wing that carries a payment: it waits while the trail is drawn, stays when
 * the payment is sent, and drops when it failed. Only the chalk and pencil themes
 * have these drawings (`lib/sketch.ts`); elsewhere the element takes no space.
 */

import { css, html } from "lit";

export type PaymentPhase = "sending" | "sent" | "failed";

/** Decoration only: the text beside it says the same. */
export function paymentArt(phase: PaymentPhase) {
  return html`<div class="moment ${phase}" aria-hidden="true"></div>`;
}

export const paymentArtStyles = css`
  .moment {
    display: var(--art-display, none);
    position: relative;
    flex: none;
    inline-size: 220px;
    block-size: 193px;
    margin: 0 auto 8px;
  }
  .moment::before,
  .moment::after {
    content: "";
    position: absolute;
    inset: 0;
    background: var(--art-trail) center / contain no-repeat;
  }
  .moment::after {
    background-image: var(--art-wing);
  }
  .moment.sent::before {
    animation: trail 0.7s ease-out;
  }
  .moment.sending::before {
    animation: trail 1.8s ease-in-out infinite;
  }
  .moment.failed::before {
    background-image: var(--art-failed);
  }
  .moment.failed::after {
    content: none;
  }
  @keyframes trail {
    from {
      clip-path: inset(0 96% 0 0);
    }
    85%,
    to {
      clip-path: inset(0);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .moment::before {
      animation: none !important;
    }
    .moment.sending::before {
      clip-path: inset(0 40% 0 0);
    }
  }
`;
