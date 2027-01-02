#!/usr/bin/env python3
"""Fail when the docs disagree with the code.

Checks every tracked Markdown file:

- links to other files in the repository point at something that exists;
- the versions, protocol number and pins in FACTS match the source they come from;
- the phrases in STALE, which describe things that are gone, do not come back.
"""

import pathlib
import re
import subprocess
import sys
import urllib.parse

ROOT = pathlib.Path(__file__).resolve().parent.parent

# Files that describe the past on purpose.
HISTORY = ()
SKIP = ()


def read(path, pattern):
    match = re.search(pattern, (ROOT / path).read_text(), re.M)
    if not match:
        sys.exit(f"check-docs: no match for {pattern!r} in {path}")
    return match.group(1)


VERSION = read("package.json", r'"version": "(.+)"')
PIN_RELEASES = re.findall(r"^  BLACKHAWK_REF: ([0-9a-f]{40})$", (ROOT / ".github/workflows/release.yml").read_text(), re.M)
PIN_CIS = re.findall(r"^\s+ref: ([0-9a-f]{40})$", (ROOT / ".github/workflows/ci.yml").read_text(), re.M)
ALL_PINS = set(PIN_RELEASES + PIN_CIS)
if len(PIN_RELEASES) < 1 or len(PIN_CIS) < 1 or len(ALL_PINS) != 1:
    sys.exit(f"check-docs: mismatched blackhawk workflow pins: release={PIN_RELEASES} ci={PIN_CIS}")
PIN_BLACKHAWK = PIN_RELEASES[0]
# The default testnet pin is 1 to 4 concatenated 64-hex pins; the README names the primary (first) pin.
TLS = read("src-tauri/src/paths.rs", r'"([0-9a-f]{64})(?:[0-9a-f]{64}){0,3}"')
XMRIG = read("scripts/build-xmrig.sh", r'^XMRIG_VERSION="(.+)"')

for path, pattern in (
    ("src-tauri/Cargo.toml", r'^version = "(.+)"'),
    ("src-tauri/tauri.conf.json", r'"version": "(.+)"'),
):
    if read(path, pattern) != VERSION:
        sys.exit(f"check-docs: {path} does not say {VERSION}")

# (what, the value from the code, a pattern whose first group must equal it)
FACTS = [
    ("version", VERSION, r"^\*\*(\d+\.\d+\.\d+)\*\* ·"),
    ("Blackhawk commit", PIN_BLACKHAWK, r"`blackhawk` `[\d.]+` @ `([0-9a-f]{7,40})`"),
    ("TLS pin", TLS, r"`([0-9a-f]{64})`"),
    ("XMRig version", XMRIG, r"XMRig(?:\]\([^)]*\))? (\d+\.\d+\.\d+)"),
]
# The native versions come from the sibling checkout that the build uses.
NATIVE = ROOT.parent / "blackhawk"
if (NATIVE / "Cargo.lock").exists():
    CRATE = read(NATIVE / "crates/blackhawk/Cargo.toml", r'^version = "(.+)"')
    ARTI = read(NATIVE / "Cargo.lock", r'name = "arti-client"\nversion = "(\d+\.\d+)')
    PROTO = read(
        NATIVE / "crates/blackhawk/src/lightwallet_client/types.rs", r'CLIENT_PROTO_VERSION: &str = "(.+)"'
    )
    PIN = subprocess.run(
        ["git", "-C", NATIVE, "rev-parse", "HEAD:third_party/darkfi"], check=True, capture_output=True, text=True
    ).stdout
    FACTS += [
        ("DarkFi pin", PIN[:9], r"DarkFi (?:pin )?`([0-9a-f]{9})`"),
        ("Blackhawk version", CRATE, r"[Bb]lackhawk`? `(0\.\d+\.\d+)`"),
        ("Arti version", ARTI, r"Arti`? `(\d+\.\d+)`"),
        ("proto version", PROTO, r"[Pp]roto(?:col)?(?: version)? `(\d+\.\d+\.\d+)`"),
    ]
STALE = [
    (r"UnifOMR v[123]\b", "the protocol is UnifOMR v4"),
    (r"unifomr-v2", "the wire scheme is unifomr-v4"),
    (r"unifomr_mvp_limits\.md", "the spec is docs/unifomr-v4.md"),
    (r"darkfi-mobile-ffi|darkfi_mobile_ffi", "the native library is Blackhawk"),
    (r"darkirc_exec", "DarkIRC runs inside the app"),
    (r"SQLCipher", "the wallet database is turso with AEGIS-256"),
    (r"[Ss]upplemental trial|gap trial", "UnifOMR never falls back to trial decryption"),
]


def main():
    errors = []
    files = subprocess.run(
        ["git", "-C", ROOT, "ls-files", "--cached", "--others", "--exclude-standard", "*.md"],
        capture_output=True, text=True, check=True,
    ).stdout.split("\n")
    for name in filter(None, files):
        path = ROOT / name
        if name.startswith(SKIP) or not path.exists():
            continue
        text = path.read_text()
        for match in re.finditer(r"\]\(<?([^)\s>]+)>?\)", text):
            target = urllib.parse.unquote(match.group(1).split("#")[0])
            if not target or re.match(r"[a-z]+:", target):
                continue
            if not (path.parent / target).exists():
                errors.append(f"{name}:{line(text, match)}: broken link {match.group(1)}")
        if name in HISTORY:
            continue
        for what, value, pattern in FACTS:
            for match in re.finditer(pattern, text, re.M):
                found = match.group(1)
                mismatch = not value.startswith(found) if what == "Blackhawk commit" else found != value
                if mismatch:
                    errors.append(f"{name}:{line(text, match)}: {what} {found}, the code says {value}")
        for pattern, why in STALE:
            for match in re.finditer(pattern, text):
                errors.append(f"{name}:{line(text, match)}: '{match.group(0)}': {why}")
    print("\n".join(errors) if errors else f"check-docs: ok ({VERSION}, Blackhawk {PIN_BLACKHAWK[:7]})")
    return 1 if errors else 0


def line(text, match):
    return text.count("\n", 0, match.start()) + 1


if __name__ == "__main__":
    sys.exit(main())
