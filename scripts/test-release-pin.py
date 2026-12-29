#!/usr/bin/env python3
"""Check that release.yml builds a tag against the Blackhawk commit of that tag.

Takes the shell of the pin step out of each build job, runs it on small checkouts,
and checks that the Blackhawk checkout uses its output.
"""

import os
import pathlib
import re
import subprocess
import sys
import tempfile
import textwrap

ROOT = pathlib.Path(__file__).resolve().parent.parent
RELEASE = (ROOT / ".github/workflows/release.yml").read_text()
JOBS = ("build-linux", "build-macos", "build-windows")
OUTPUT = "${{ steps.blackhawk.outputs.ref }}"
DESKTOP = "${{ inputs.tag || github.ref }}"

PIN_A = "1f8ae0b464039006d0c732615417e4f579f7889b"
PIN_B = "4cd62e6ecbf71af4117b545c0e61169f9786801d"
# Hashes that are not pins.
NOISE = f"""\
jobs:
  build:
    steps:
      - uses: actions/checkout@{"c" * 40} # v7
        with:
          ref: {DESKTOP}
      - env:
          SHA256: {"d" * 64}
"""


def old_style(*pins):
    return NOISE + "".join(
        f"      - uses: actions/checkout@{'c' * 40} # v7\n        with:\n          ref: {pin}\n" for pin in pins
    )


def new_style(pin):
    return f"env:\n  BLACKHAWK_REF: {pin}\n\n"


def steps(job):
    """The steps of a job, each as its text."""
    body = re.search(rf"^  {job}:\n((?:    .*\n|\n)+)", RELEASE, re.M)
    if not body:
        sys.exit(f"test-release-pin: no job {job}")
    return re.split(r"^      - ", body.group(1).split("    steps:\n", 1)[1], flags=re.M)[1:]


def field(step, name):
    match = re.search(rf"^ *{name}: (.+)$", step, re.M)
    return match.group(1) if match else None


def run(shell, workflow):
    """What the step puts out for a checkout with this release.yml, None if it fails."""
    with tempfile.TemporaryDirectory() as tmp:
        path = pathlib.Path(tmp, ".github/workflows/release.yml")
        path.parent.mkdir(parents=True)
        path.write_bytes(workflow.encode())
        output = pathlib.Path(tmp, "output")
        output.touch()
        # The flags GitHub gives to `shell: bash`.
        done = subprocess.run(
            ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", shell],
            cwd=tmp, env={**os.environ, "GITHUB_OUTPUT": str(output)}, capture_output=True, text=True,
        )
        return None if done.returncode else output.read_text()


def main():
    current = re.findall(r"^  BLACKHAWK_REF: ([0-9a-f]{40})$", RELEASE, re.M)
    current = current[0] if len(current) == 1 else "one BLACKHAWK_REF"
    cases = [
        ("old tag", old_style(PIN_A, PIN_A, PIN_A), PIN_A),
        ("old tag, CRLF", old_style(PIN_A, PIN_A).replace("\n", "\r\n"), PIN_A),
        ("new source", new_style(PIN_B) + NOISE, PIN_B),
        ("current file", RELEASE, current),
        ("current file, CRLF", RELEASE.replace("\n", "\r\n"), current),
        ("conflicting refs", old_style(PIN_A, PIN_B), None),
        ("env and ref conflict", new_style(PIN_A) + old_style(PIN_B), None),
        ("no pin", NOISE, None),
    ]
    errors = []
    for job in JOBS:
        found = steps(job)
        desktop = [i for i, s in enumerate(found) if field(s, "ref") == DESKTOP]
        pin = [i for i, s in enumerate(found) if field(s, "id") == "blackhawk"]
        core = [i for i, s in enumerate(found) if field(s, "repository") == "nighthawk-apps/blackhawk"]
        if not core:
            errors.append(f"{job}: no Blackhawk checkout")
        for i in core:
            if field(found[i], "ref") != OUTPUT:
                errors.append(f"{job}: Blackhawk is checked out at {field(found[i], 'ref')}, not {OUTPUT}")
        if len(desktop) != 1 or len(pin) != 1 or pin[0] != desktop[0] + 1 or any(i < pin[0] for i in core):
            errors.append(f"{job}: no pin step right after the desktop checkout")
            continue
        step = found[pin[0]]
        if field(step, "shell") != "bash":
            errors.append(f"{job}: the pin step does not use bash")
        shell = textwrap.dedent(step.split("run: |\n", 1)[1])
        for name, workflow, want in cases:
            got = run(shell, workflow)
            if got != (want and f"ref={want}\n"):
                errors.append(f"{job}: {name}: expected {want}, got {got!r}")
    print("\n".join(errors) if errors else f"test-release-pin: ok ({len(JOBS)} jobs, {len(cases)} cases)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
