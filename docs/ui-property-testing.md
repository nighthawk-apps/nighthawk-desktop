# UI Property Testing (Desktop & Mobile Plan)

Added under G-013 (modeled on `antithesishq/bombadil` and `microsoft/playwright`).

## Desktop (`nighthawk-desktop`)
`scripts/ui-property-test.mjs` runs a seeded random-interaction property test against the built Vite bundle (`dist/`) in headless Chromium via Playwright:
- **Timeouts:** preview readiness defaults to 20 seconds (`UI_PROP_READY_TIMEOUT_MS`); the whole browser test defaults to 120 seconds (`UI_PROP_TIMEOUT_MS`). The seed is printed at start and finish.
- **Deterministic seed:** `UI_PROP_SEED` (default `20270101`), `UI_PROP_STEPS` (default `60`).
- **Properties checked:**
  1. No page crashes.
  2. Zero uncaught `pageerror` exceptions.
  3. Zero `console.error` messages.
  4. No keyboard focus traps outside open dialogs (`Tab` must advance focus when >=2 visible focusable elements exist).

Run locally:
```bash
pnpm build
NODE_PATH=/tmp/pw-runner/node_modules node scripts/ui-property-test.mjs
```

## Mobile Equivalents Plan
1. **Android (`nighthawk-android-wallet`):**
   - Add a seeded Compose UI state-walker test (`androidTest`) that traverses bottom tabs, Send/Receive/Request flows, Settings, and Dialogs while asserting zero uncaught exceptions, zero strict-mode violations, and accessible touch targets (>=48 dp).
   - Complement with a bounded `adb shell monkey --pct-touch 60 --pct-nav 25 --throttle 100 -s <seed> 300` smoke run on the dedicated Volla test device (never on production wallet devices).
2. **iOS (`nighthawk-ios-wallet`):**
   - Add a seeded `XCUITest` randomized navigation walker in `NighthawkUITests` covering tab switching, modal open/dismiss, Dynamic Type XXL layout bounds, and VoiceOver focus traversal without traps.
   - Adopt Bombadil-style temporal invariants (e.g. "whenever a sheet opens, Escape/Cancel returns to the prior screen within 2s") as the shared spec across Desktop, Android, and iOS.
