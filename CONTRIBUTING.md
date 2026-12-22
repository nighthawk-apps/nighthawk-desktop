# Contributing to Nighthawk Desktop

Thank you for your interest in contributing!

## Development Environment Setup

1. Install Rust via `rustup`.
2. Install Node.js (v22.6+) and `pnpm`.
3. Install Tauri CLI dependencies (macOS: Xcode Command Line Tools).
4. Place sibling checkouts as described in `README.md` (`blackhawk` next to this repo).

## Project Structure

- `src/web/`: Lit components and CSS theme variables.
- `src-tauri/src/`: Rust backend. [docs/Architecture.md](docs/Architecture.md) lists the files.
- Protobuf types come from `blackhawk/crates/blackhawk`. This repo does not keep a proto copy.

## Pull Requests

1. Fork the repository and create your branch from `main`.
2. If you've added code that should be tested, add tests.
3. Ensure checks and tests pass (`cargo test --manifest-path src-tauri/Cargo.toml --lib`, `npx tsc --noEmit`, `pnpm test`, and `python3 scripts/check-docs.py`).
4. Format Rust code with `cargo fmt --manifest-path src-tauri/Cargo.toml`.
5. Issue that pull request!

## UI/UX Guidelines
- All new UI elements **must** use the CSS custom properties defined in `src/web/styles/theme.css`.
- Avoid adding new CSS frameworks or component libraries. Use raw Lit + native CSS.
