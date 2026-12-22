# Security Policy

## Supported Versions

Security fixes are applied to the latest `main` branch and current `3.3.x` release line of Nighthawk Desktop.

| Version | Supported |
| --- | --- |
| `3.3.x` | Yes |
| `< 3.3.0` | No |

## Reporting a Vulnerability

**Nighthawk does not operate a bug bounty program.** There are no monetary rewards or third-party bounty platforms for vulnerability reports.

Please report suspected security vulnerabilities **privately to Nighthawk only** — do not open public GitHub issues, pull requests, or forum posts describing an unpatched vulnerability.

Use the private reporting channel below:

1. **Primary (Active) Channel — Email (PGP preferred):** `nighthawkwallet@protonmail.com`
   - PGP fingerprint: `8c07e1261c5d9330287f4ec35aff0fd018b01972`
2. **GitHub Private Vulnerability Reporting (once enabled on this repository):**
   - https://github.com/nighthawk-apps/nighthawk-desktop/security/advisories/new
   - If the GitHub advisory form is not yet enabled, use the email channel above.

### What to Include

- Affected component, version/commit, and operating system.
- Clear reproduction steps or a minimal proof of concept.
- Security impact assessment (for example: vault key exposure, clearnet/IP leak when Tor/Nym or `Disable Direct Connections` is enabled, Tauri IPC/CSP bypass, or `xmrig` sidecar verification bypass).

### Response Process

- Nighthawk maintainers will acknowledge receipt of private reports, investigate and confirm severity, and coordinate a fix before public disclosure.
- Please allow reasonable time for remediation and release before disclosing details publicly.

## Threat Model & Architecture

See [docs/security-threat-model.md](docs/security-threat-model.md) for the trust boundaries, cryptographic storage design, `xmrig` sidecar isolation, local SOCKS5 proxy tradeoffs, and non-goals of Nighthawk Desktop.
