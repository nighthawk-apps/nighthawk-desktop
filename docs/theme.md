# Themes

`src/web/styles/theme.css` defines every colour, font and size as a CSS variable. Components use the variables and no fixed colours. The dark base values come from the Android app's dark theme (`ui-design-lib/…/theme/internal/Color.kt`). Of the `StealthTokens` colours, `accent` (`#72B1C4` here, `#5E9BAF` on Android) and `textMuted` (`#9DA6B1` here, `#8F98A3` on Android) differ. Outside `StealthTokens`, desktop also uses its own `dangerous` (`#EC8C9D`, Android `Dark.dangerous` `#CF6679`), `flowNetwork` (`#72B1C4`, Android `#5E9BAF`) and `flowDecrypt` (`#C6A3BF`, Android `#B48EAD`).

| Theme | `data-theme` on `<html>` |
|---|---|
| Cyberpunk (default) | `cyberpunk` |
| Stealth (canonical dark theme) | none, the values under `:root` |
| Midnight | `midnight` |
| Pro | `pro` |
| Light | `light` |
| Paper | `paper` |

The canonical dark theme name across Nighthawk apps is **Stealth**, matching Android `StealthTokens`. `src/web/lib/theme.ts` applies the choice and saves it in `localStorage` as `stealth`. A legacy stored value such as `dark` resolves to `stealth` and is rewritten, so the user's dark-theme choice is kept.

## Main variables

| Android token | CSS variable | Stealth value |
|---|---|---|
| `accent` | `--color-accent` | `#72B1C4` |
| `onAccent` | `--color-on-accent` | `#081018` |
| `accentSubtleContainer` | `--color-accent-subtle-container` | `#243038` |
| `secondaryFill` | `--color-secondary-fill` | `#252D36` |
| `textHeader` | `--color-text-header` | `#E8EBEF` |
| `textBody` | `--color-text-body` | `#C4CBD4` |
| `moonlit` | `--color-moonlit` | `#0E1012` |
| `charcoalRaised` | `--color-charcoal-raised` | `#171C22` |
| `elevated` | `--color-elevated` | `#1F252D` |
| `steelBorder` | `--color-steel-border` | `#343D47` |
| `dangerous` | `--color-dangerous` | `#EC8C9D` |

```css
.card {
  background: var(--color-charcoal-raised);
  color: var(--color-text-body);
}
```

A new variable needs a value under `:root` and in every theme where that value does not fit.

## Chalk and pencil

Cyberpunk and Paper are drawn: chalk on a blackboard and colored pencil on paper. `src/web/lib/sketch.ts` holds the pictures from `src/web/assets/sketch/` and sets these variables. In the other themes they keep the plain value from `:root`, so a component reads the variable and never asks for the theme.

| Variable | Goes in | Use |
|---|---|---|
| `--frame`, `--frame-card` | `border-image` | Fields and quiet buttons (8px corners), cards (12px) |
| `--frame-accent`, `--frame-chat`, `--frame-danger` | `border-image` | The main button, a focused or picked item, the chat room, an error |
| `--frame-border` | `border` | The side of a filled button, which has no border in the plain themes |
| `--fill-accent`, `--fill-chat`, `--fill-hatch` | `background` | The main button, the chat room, the wallet's three actions |
| `--rule-top`, `--rule-bottom`, `--rule-side` | `border-image` | Dividers |
| `--mark`, `--mark-side`, `--mark-below` | `background`, `border-image` | The open tab |
| `--art-*` | `background` | The opening, payments and an empty chat |

`border` resets `border-image`, so write `border-image` after it.

- Addresses, recovery words, QR codes and errors stay on a flat ground, without grain or drawings. The wallet summary shows the street behind the balance, at the strength of `--art-street-faint`, which keeps text above 4.5:1.
- A fill is opaque: a flat deeper shade lies under the grain, so a label never lands on a hole.
- `src/web/lib/theme-contrast.test.ts` fails when a text color drops below 4.5:1, also over the street on Paper.
- With `prefers-contrast: more` the drawings are off. With `prefers-reduced-motion` lines appear already drawn.
