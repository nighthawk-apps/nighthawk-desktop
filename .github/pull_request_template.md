## Summary

<!-- Describe what changed and why. Link any related issue or audit finding. -->

## Verification

- [ ] `npx tsc --noEmit` and `pnpm test` pass
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml --check` passes
- [ ] `cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets --no-deps -- -D warnings` passes
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml --locked --lib` passes
- [ ] Added or updated regression tests covering the real boundary changed by this PR

## Security & Privacy Checklist

- [ ] No weakened lints, `warnings = "deny"`, or `src-tauri/deny.toml` ignores
- [ ] `src-tauri/Entitlements.plist` keeps **no** `com.apple.security.cs.allow-jit` (RandomX JIT stays isolated to `Entitlements-xmrig.plist`)
- [ ] Tauri WebView CSP in `src-tauri/tauri.conf.json` is not weakened
- [ ] Privacy/clearnet guarantees preserved: Tor remains default, `disable_direct_connection` fails closed across wallet, chat, mining, and external links, and no silent clearnet fallback was introduced
- [ ] No secrets, mnemonics, or private keys written to logs or unencrypted storage
