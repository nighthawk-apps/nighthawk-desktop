/**
 * The drawn look of two themes: Cyberpunk is neon chalk on a blackboard, Paper is
 * coloured pencil on paper. Both use the same names, so a component never asks
 * which theme is on: it reads a variable such as `--frame`, and the other themes
 * leave that variable at its plain value from `theme.css`.
 *
 * The pictures are set from here and not from `theme.css`, because a `url()`
 * inside a variable is looked up from the page when a shadow root uses it. In the
 * built app that is the wrong folder, and the picture never loads.
 */
import chalkBoard from "../assets/sketch/chalk-board.webp";
import chalkDust from "../assets/sketch/chalk-dust.webp";
import chalkEmpty from "../assets/sketch/chalk-empty.webp";
import chalkFailed from "../assets/sketch/chalk-failed.webp";
import chalkFillChat from "../assets/sketch/chalk-fill-chat.webp";
import chalkFill from "../assets/sketch/chalk-fill.webp";
import chalkFrameAccent from "../assets/sketch/chalk-frame-accent.webp";
import chalkFrameChat from "../assets/sketch/chalk-frame-chat.webp";
import chalkFrameDanger from "../assets/sketch/chalk-frame-danger.webp";
import chalkFrameEdge from "../assets/sketch/chalk-frame-edge.webp";
import chalkHatch from "../assets/sketch/chalk-hatch.webp";
import chalkMarkSide from "../assets/sketch/chalk-mark-side.webp";
import chalkMark from "../assets/sketch/chalk-mark.webp";
import chalkRuleSide from "../assets/sketch/chalk-rule-side.webp";
import chalkRule from "../assets/sketch/chalk-rule.webp";
import chalkStreet from "../assets/sketch/chalk-street.webp";
import chalkTrail from "../assets/sketch/chalk-trail.webp";
import chalkWing from "../assets/sketch/chalk-wing.webp";
import pencilEmpty from "../assets/sketch/pencil-empty.webp";
import pencilFailed from "../assets/sketch/pencil-failed.webp";
import pencilFillChat from "../assets/sketch/pencil-fill-chat.webp";
import pencilFill from "../assets/sketch/pencil-fill.webp";
import pencilFrameAccent from "../assets/sketch/pencil-frame-accent.webp";
import pencilFrameChat from "../assets/sketch/pencil-frame-chat.webp";
import pencilFrameDanger from "../assets/sketch/pencil-frame-danger.webp";
import pencilFrameEdge from "../assets/sketch/pencil-frame-edge.webp";
import pencilHatch from "../assets/sketch/pencil-hatch.webp";
import pencilMarkSide from "../assets/sketch/pencil-mark-side.webp";
import pencilMark from "../assets/sketch/pencil-mark.webp";
import pencilPaper from "../assets/sketch/pencil-paper.webp";
import pencilRuleSide from "../assets/sketch/pencil-rule-side.webp";
import pencilRule from "../assets/sketch/pencil-rule.webp";
import pencilStreet from "../assets/sketch/pencil-street.webp";
import pencilTrail from "../assets/sketch/pencil-trail.webp";
import pencilWing from "../assets/sketch/pencil-wing.webp";

interface Stick {
  frameEdge: string;
  frameAccent: string;
  frameChat: string;
  frameDanger: string;
  fill: string;
  fillChat: string;
  hatch: string;
  rule: string;
  ruleSide: string;
  mark: string;
  markSide: string;
  ground: string;
  street: string;
  streetFaint: string;
  trail: string;
  wing: string;
  failed: string;
  empty: string;
}

const url = (file: string) => `url("${file}")`;

/** An outline in nine pieces: the corners stay, the sides repeat. `radius` is the corner in px. */
function frame(file: string, radius: number): string {
  const k = radius / 12;
  return `${url(file)} 44 / ${(22 * k).toFixed(1)}px / ${(3 * k).toFixed(1)}px round`;
}

function rules(theme: string, s: Stick): string {
  const vars: Record<string, string> = {
    "--frame": frame(s.frameEdge, 8),
    "--frame-card": frame(s.frameEdge, 12),
    "--frame-accent": frame(s.frameAccent, 8),
    "--frame-accent-card": frame(s.frameAccent, 12),
    "--frame-chat": frame(s.frameChat, 8),
    "--frame-danger": frame(s.frameDanger, 8),
    "--frame-border": "1px solid transparent",
    "--fill-accent": `${url(s.fill)} 0 0 / 128px padding-box`,
    "--fill-chat": `${url(s.fillChat)} 0 0 / 128px padding-box`,
    "--fill-hatch": `${url(s.hatch)} 0 0 / 128px padding-box`,
    "--fill-choice": "var(--fill-hatch)",
    "--rule-top": `${url(s.rule)} 20 0 0 0 / 7px 0 0 0 / 3px 0 0 0 round`,
    "--rule-bottom": `${url(s.rule)} 0 0 20 0 / 0 0 7px 0 / 0 0 3px 0 round`,
    "--rule-side": `${url(s.ruleSide)} 0 20 0 0 / 0 7px 0 0 / 0 3px 0 0 round`,
    "--rule-both": `${url(s.rule)} 20 0 / 7px 0 / 3px 0 round`,
    "--track-size": "5px",
    "--track": `${url(s.rule)} center / 300px 5px repeat-x`,
    "--track-done": `${url(s.mark)} center / 100% 100% no-repeat`,
    "--mark": `${url(s.mark)} center / 100% 100% no-repeat`,
    "--mark-side": `${url(s.markSide)} center / 100% 100% no-repeat`,
    "--mark-below": `${url(s.mark)} 0 0 20 0 / 0 0 6px 0 / 0 0 1px 0 stretch`,
    "--shell-wallpaper": s.ground,
    // Full strength on the opening, faint behind the whole wallet summary, nowhere else.
    // The sun, the wing and most signs are on the right, so a narrow window cuts the left side.
    // A flat window cuts the ground first, because the sky above the sun is thin.
    "--art-street": `${url(s.street)} right 15% / cover no-repeat`,
    "--art-street-faint": s.streetFaint,
    // The panels around the summary let the street through.
    "--art-panel": "transparent",
    "--art-display": "block",
    "--art-trail": url(s.trail),
    "--art-wing": url(s.wing),
    "--art-failed": url(s.failed),
    "--art-empty": `${url(s.empty)} center 42% / 240px no-repeat`,
    "--badge-display": "none",
    "--mark-motion": "draw-mark 0.28s ease-out",
  };
  const body = Object.entries(vars)
    .map(([name, value]) => `${name}: ${value};`)
    .join("\n");
  // A system that asks for more contrast gets the plain lines of `theme.css`.
  return `@media not (prefers-contrast: more) {\n:root[data-theme="${theme}"] {\n${body}\n}\n}`;
}

const sketchCss = [
  rules("cyberpunk", {
    frameEdge: chalkFrameEdge,
    frameAccent: chalkFrameAccent,
    frameChat: chalkFrameChat,
    frameDanger: chalkFrameDanger,
    fill: chalkFill,
    fillChat: chalkFillChat,
    hatch: chalkHatch,
    rule: chalkRule,
    ruleSide: chalkRuleSide,
    mark: chalkMark,
    markSide: chalkMarkSide,
    ground: `${url(chalkDust)} 0 0 / 128px, ${url(chalkBoard)} center / cover no-repeat`,
    street: chalkStreet,
    streetFaint: "0.15",
    trail: chalkTrail,
    wing: chalkWing,
    failed: chalkFailed,
    empty: chalkEmpty,
  }),
  rules("paper", {
    frameEdge: pencilFrameEdge,
    frameAccent: pencilFrameAccent,
    frameChat: pencilFrameChat,
    frameDanger: pencilFrameDanger,
    fill: pencilFill,
    fillChat: pencilFillChat,
    hatch: pencilHatch,
    rule: pencilRule,
    ruleSide: pencilRuleSide,
    mark: pencilMark,
    markSide: pencilMarkSide,
    ground: `${url(pencilPaper)} 0 0 / 171px`,
    street: pencilStreet,
    streetFaint: "0.08",
    trail: pencilTrail,
    wing: pencilWing,
    failed: pencilFailed,
    empty: pencilEmpty,
  }),
].join("\n");

const sheet = document.createElement("style");
sheet.textContent = sketchCss;
document.head.append(sheet);
