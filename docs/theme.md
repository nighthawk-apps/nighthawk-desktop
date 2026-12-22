# Themes

`src/web/styles/theme.css` defines every colour, font and size as a CSS variable. Components use the variables and no fixed colours. The dark base values match the Android app's `StealthTokens` in `ui-design-lib/…/theme/internal/Color.kt`.

| Theme | `data-theme` on `<html>` |
|---|---|
| Cyberpunk (default) | `cyberpunk` |
| Stealth | none, the values under `:root` |
| Midnight | `midnight` |
| Pro | `pro` |
| Light | `light` |
| Paper | `paper` |

`src/web/lib/theme.ts` applies the choice and saves it in `localStorage`.

## Main variables

| Android token | CSS variable | Stealth value |
|---|---|---|
| `accent` | `--color-accent` | `#5E9BAF` |
| `onAccent` | `--color-on-accent` | `#081018` |
| `accentSubtleContainer` | `--color-accent-subtle-container` | `#243038` |
| `secondaryFill` | `--color-secondary-fill` | `#252D36` |
| `textHeader` | `--color-text-header` | `#E8EBEF` |
| `textBody` | `--color-text-body` | `#C4CBD4` |
| `moonlit` | `--color-moonlit` | `#0E1012` |
| `charcoalRaised` | `--color-charcoal-raised` | `#171C22` |
| `elevated` | `--color-elevated` | `#1F252D` |
| `steelBorder` | `--color-steel-border` | `#343D47` |
| `dangerous` | `--color-dangerous` | `#CF6679` |

```css
.card {
  background: var(--color-charcoal-raised);
  color: var(--color-text-body);
}
```

A new variable needs a value under `:root` and in every theme where that value does not fit.
