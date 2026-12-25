/*
 * The pictures of the DAO screens: a DAO's star sign, the vote dial, the vote
 * bar and the path of a proposal. `lib/dao-visuals.ts` decides what they show.
 */

import { css, html, nothing, svg } from "lit";
import { t } from "../i18n";
import type { ProposalPhase } from "../lib/dao-governance";
import { clockMarks, pathStep, standing, starSign, type DaoTally, type Standing } from "../lib/dao-visuals";

const SIZE = 160;
const MIDDLE = SIZE / 2;
const CLOCK_RADIUS = 74;
const SHARE_RADIUS = 58;

/** The constellation computed from a DAO's id. */
export function starSignArt(bulla: string) {
  const { stars, lines, bright } = starSign(bulla);
  return html`
    <svg class="sign" viewBox="0 0 100 100" aria-hidden="true">
      ${lines.map(
        ([a, b]) => svg`<line x1=${stars[a].x * 100} y1=${stars[a].y * 100} x2=${stars[b].x * 100} y2=${stars[b].y * 100} />`,
      )}
      ${stars.map((s, i) =>
        i === bright
          ? svg`<circle class="halo" cx=${s.x * 100} cy=${s.y * 100} r="10" /><circle class="bright" cx=${s.x * 100} cy=${s.y * 100} r="5.5" />`
          : svg`<circle cx=${s.x * 100} cy=${s.y * 100} r="3.5" />`,
      )}
    </svg>
  `;
}

/** An arc from `from` to `to` in percent of a turn, clockwise from the top. */
function arc(radius: number, from: number, to: number): string {
  const point = (percent: number) => {
    const turn = (percent / 100) * 2 * Math.PI;
    return `${(MIDDLE + radius * Math.sin(turn)).toFixed(2)} ${(MIDDLE - radius * Math.cos(turn)).toFixed(2)}`;
  };
  // SVG draws nothing for an arc that ends where it starts.
  const end = Math.min(to, from + 99.99);
  return `M ${point(from)} A ${radius} ${radius} 0 ${end - from > 50 ? 1 : 0} 1 ${point(end)}`;
}

function percentText(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** One sentence for where the vote stands. */
export function standingText(state: Standing, tally: DaoTally | null | undefined): string {
  switch (state) {
    case "none":
      return "";
    case "hidden":
      return t("dao.votes_hidden");
    case "no-votes":
      return t("dao.no_votes_yet");
    case "short":
      return t("dao.votes_missing", { count: tally?.missingDisplay ?? "" });
    case "passing":
      return t("dao.passing");
    case "behind":
      return t("dao.not_passing");
    case "passed":
      return t("dao.passed");
    case "failed":
      return t("dao.not_passed");
  }
}

export function ownVoteText(tally: DaoTally | null | undefined): string {
  if (!tally || tally.ownVote === null) return "";
  if (tally.ownVotePending) return t("dao.vote_waiting");
  return tally.ownVote ? t("dao.you_voted_yes") : t("dao.you_voted_no");
}

/** The vote as one line: yes from the start, no from the end, and the pass mark. */
export function voteBar(tally: DaoTally) {
  const voted = tally.yesDisplay !== "0" || tally.noDisplay !== "0";
  return html`
    <div class="bar ${tally.turnoutPercent < 100 ? "short" : ""}" aria-hidden="true">
      <span class="yes" style=${`inline-size:${voted ? tally.yesPercent : 0}%`}></span>
      <span class="no" style=${`inline-size:${voted ? 100 - tally.yesPercent : 0}%`}></span>
      <i style=${`inset-inline-start:${tally.neededPercent}%`}></i>
    </div>
  `;
}

/**
 * The vote dial. Outer marks: voting time left, one for each 4-hour window.
 * Inner ring: the yes share, with a notch where the proposal passes. It stays
 * dim until the quorum is reached, because until then the share decides nothing.
 */
export function voteDial(phase: ProposalPhase, tally: DaoTally | null | undefined, durationWindows: number) {
  const { marks, left } = clockMarks(durationWindows, phase);
  const step = 100 / marks;
  const gap = marks === 1 ? 0 : Math.min(1.6, step / 4);
  const voted = !!tally && (tally.yesDisplay !== "0" || tally.noDisplay !== "0");
  const label = [
    tally && voted
      ? t("dao.vote_share", { percent: percentText(tally.yesPercent), needed: percentText(tally.neededPercent) })
      : "",
    standingText(standing(phase, tally), tally),
  ]
    .filter(Boolean)
    .join(". ");
  const notch = (tally?.neededPercent ?? 0) / 100 * 2 * Math.PI;
  const at = (radius: number) => [MIDDLE + radius * Math.sin(notch), MIDDLE - radius * Math.cos(notch)];
  const [x1, y1] = at(SHARE_RADIUS - 9);
  const [x2, y2] = at(SHARE_RADIUS + 9);
  return html`
    <svg class="dial" viewBox="0 0 ${SIZE} ${SIZE}" role="img" aria-label=${label}>
      ${Array.from({ length: marks }, (_, i) => {
        // Time runs out clockwise: the marks that are left end at the top.
        const lit = i >= marks - left;
        return svg`<path class=${lit ? "mark lit" : "mark"} d=${arc(CLOCK_RADIUS, i * step + gap / 2, (i + 1) * step - gap / 2)} />`;
      })}
      <circle class="track" cx=${MIDDLE} cy=${MIDDLE} r=${SHARE_RADIUS} />
      ${voted && tally.yesPercent > 0 ? svg`<path class=${tally.turnoutPercent < 100 ? "share short" : "share"} d=${arc(SHARE_RADIUS, 0, tally.yesPercent)} />` : nothing}
      ${tally ? svg`<line class="notch" x1=${x1} y1=${y1} x2=${x2} y2=${y2} />` : nothing}
      <text class="big" x=${MIDDLE} y=${MIDDLE + (tally ? 4 : 8)}>${voted ? `${percentText(tally.yesPercent)}%` : "–"}</text>
      ${tally ? svg`<text class="small" x=${MIDDLE} y=${MIDDLE + 24}>/ ${percentText(tally.neededPercent)}%</text>` : nothing}
    </svg>
  `;
}

/** Proposed, voting, result, paid. */
export function proposalPath(phase: ProposalPhase, tally: DaoTally | null | undefined) {
  const at = pathStep(phase);
  const lost = standing(phase, tally) === "failed";
  const steps = ["dao.step_proposed", "dao.voting", "dao.step_result", "dao.paid"];
  return html`
    <ol class="path">
      ${steps.map(
        (key, i) => html`
          <li
            class=${[i < at ? "done" : "", i === at ? "now" : "", i === at && lost ? "lost" : ""].join(" ")}
            aria-current=${i === at ? "step" : nothing}
          >
            <span>${t(key)}</span>
          </li>
        `,
      )}
    </ol>
  `;
}

export const daoArtStyles = css`
  .sign {
    flex: none;
    inline-size: 56px;
    block-size: 56px;
    border-radius: 50%;
    background: var(--color-moonlit);
    border: 1px solid var(--color-steel-border-muted);
  }
  .sign.small {
    inline-size: 36px;
    block-size: 36px;
  }
  .sign line {
    stroke: var(--color-accent-deep);
    stroke-width: 1.5;
  }
  .sign circle {
    fill: var(--color-accent-muted);
  }
  .sign .bright {
    fill: var(--color-text-header);
  }
  .sign .halo {
    fill: var(--color-accent);
    opacity: 0.35;
  }

  .bar {
    position: relative;
    display: flex;
    justify-content: space-between;
    block-size: 8px;
    margin: 10px 0 6px;
    border-radius: 999px;
    background: var(--color-track-muted);
  }
  .bar span {
    block-size: 100%;
    transition: inline-size 0.6s ease-out;
  }
  .bar .yes {
    border-start-start-radius: 999px;
    border-end-start-radius: 999px;
    background: var(--fill-accent);
  }
  .bar .no {
    border-start-end-radius: 999px;
    border-end-end-radius: 999px;
    background: var(--color-text-muted);
    opacity: 0.55;
  }
  .bar.short span,
  .dial .share.short {
    opacity: 0.45;
  }
  .bar i {
    position: absolute;
    inset-block: -4px;
    inline-size: 2px;
    margin-inline-start: -1px;
    border-radius: 1px;
    background: var(--color-text-header);
  }

  .dial {
    flex: none;
    inline-size: 184px;
    block-size: 184px;
  }
  .dial path,
  .dial circle {
    fill: none;
  }
  .dial .mark {
    stroke: var(--color-track-muted);
    stroke-width: 5;
  }
  .dial .mark.lit {
    stroke: var(--color-flow-omr);
  }
  .dial .track {
    stroke: var(--color-track-muted);
    stroke-width: 10;
  }
  .dial .share {
    stroke: var(--color-accent);
    stroke-width: 10;
  }
  .dial .notch {
    stroke: var(--color-text-header);
    stroke-width: 2.5;
    stroke-linecap: round;
  }
  .dial text {
    text-anchor: middle;
    direction: ltr;
    fill: var(--color-text-header);
    font-family: var(--font-family-display);
  }
  .dial .big {
    font-size: 27px;
    font-weight: 600;
  }
  .dial .small {
    font-size: 13px;
    fill: var(--color-text-muted);
  }

  .path {
    display: flex;
    margin: 18px 0;
    padding: 0;
    list-style: none;
  }
  .path li {
    position: relative;
    flex: 1;
    padding-top: 20px;
    text-align: center;
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }
  .path li::before {
    content: "";
    position: absolute;
    top: 0;
    inset-inline-start: calc(50% - 6px);
    inline-size: 12px;
    block-size: 12px;
    box-sizing: border-box;
    border: 2px solid var(--color-steel-border);
    border-radius: 50%;
    background: var(--color-moonlit);
    z-index: 1;
  }
  .path li + li::after {
    content: "";
    position: absolute;
    top: calc(6px - var(--track-size, 2px) / 2);
    inset-inline-start: calc(-50% + 6px);
    inline-size: calc(100% - 12px);
    block-size: var(--track-size, 2px);
    background: var(--track, var(--color-steel-border));
  }
  .path .done::before,
  .path .now::before {
    border-color: var(--color-accent);
    background: var(--color-accent);
  }
  .path .done + li::after {
    background: var(--track-done, var(--color-accent));
  }
  /* A drawn theme ticks a finished step and rings the current one. */
  .path .done::before {
    content: var(--step-done, "");
    display: grid;
    place-items: center;
    font: 700 9px/1 var(--font-family-base);
    color: var(--color-on-accent);
  }
  .path .now {
    color: var(--color-text-header);
    font-weight: 600;
  }
  .path .now::before {
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--color-accent) 30%, transparent);
  }
  .path .lost::before {
    border-color: var(--color-text-muted);
    background: var(--color-text-muted);
    box-shadow: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .bar span {
      transition: none;
    }
  }
`;
