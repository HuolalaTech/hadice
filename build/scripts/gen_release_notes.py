#!/usr/bin/env python3
"""Generate GitHub Release notes, optionally sync CHANGELOG.md and HadiceVersion.json.

Priority:
  1. If CHANGELOG.md already contains a non-empty `## [<version>]` section, use it.
  2. Otherwise, auto-generate categorized notes from git commits since the previous tag.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CHANGELOG_PATH = ROOT / "CHANGELOG.md"
VERSION_JSON_PATH = ROOT / "HadiceVersion.json"
CONFIG_YML_PATH = ROOT / "build" / "config.yml"


def run_git(*args: str) -> str:
    res = subprocess.run(
        ["git", *args],
        cwd=ROOT,
        text=True,
        capture_output=True,
        check=False,
    )
    if res.returncode != 0:
        return ""
    return res.stdout.strip()


def read_config_version() -> str:
    in_info = False
    for line in CONFIG_YML_PATH.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if not line.startswith((" ", "\t")):
            in_info = stripped == "info:"
            continue
        if in_info:
            m = re.match(r'^\s+version:\s*["\']?([^"\'\r\n]+)["\']?\s*$', line)
            if m:
                return m.group(1).strip()
    raise SystemExit(f"Error: cannot find info.version in {CONFIG_YML_PATH}")


def set_config_version(version: str) -> None:
    lines = CONFIG_YML_PATH.read_text(encoding="utf-8").splitlines(keepends=True)
    in_info = False
    replaced = False
    for idx, line in enumerate(lines):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if not line.startswith((" ", "\t")):
            in_info = stripped == "info:"
            continue
        if in_info and re.match(r"^\s+version:\s*", line):
            lines[idx] = re.sub(
                r'^(\s+version:\s*)["\']?[^"\'\r\n]+["\']?(\r?\n?)$',
                rf'\1"{version}"\2',
                line,
            )
            replaced = True
            break
    if not replaced:
        raise SystemExit(f"Error: cannot update info.version in {CONFIG_YML_PATH}")
    CONFIG_YML_PATH.write_text("".join(lines), encoding="utf-8")


def extract_changelog_section(version: str) -> str:
    if not CHANGELOG_PATH.is_file():
        return ""
    text = CHANGELOG_PATH.read_text(encoding="utf-8")
    header_re = re.compile(
        rf"^##\s+\[?v?{re.escape(version)}\]?[^\n]*\n", re.MULTILINE
    )
    m = header_re.search(text)
    if not m:
        return ""
    rest = text[m.end() :]
    next_h2 = re.search(r"^##\s+", rest, re.MULTILINE)
    body = rest[: next_h2.start()] if next_h2 else rest
    return body.strip()


def find_previous_tag(current_tag: str) -> str:
    tags = run_git("tag", "--sort=-v:refname").splitlines()
    for t in tags:
        t = t.strip()
        if t and t != current_tag and re.match(r"^v?\d+\.\d+\.\d+", t):
            return t
    return ""


def generate_notes_from_git(version: str) -> tuple[str, list[str]]:
    current_tag = f"v{version}"
    prev_tag = find_previous_tag(current_tag)
    rev_range = f"{prev_tag}..HEAD" if prev_tag else "HEAD"
    raw = run_git("log", rev_range, "--no-merges", "--pretty=format:%s")
    subjects = [line.strip() for line in raw.splitlines() if line.strip()]

    added: list[str] = []
    fixed: list[str] = []
    changed: list[str] = []
    plain_items: list[str] = []

    skip_re = re.compile(
        r"^(?:chore\(release\)|release:|bump version|merge\b)", re.IGNORECASE
    )
    prefix_re = re.compile(
        r"^(?P<type>feat|faet|fix|perf|refactor|style|docs|chore|ci|build)(?:\([^)]*\))?!?:\s*(?P<msg>.+)$",
        re.IGNORECASE,
    )

    for subj in subjects:
        if skip_re.match(subj):
            continue
        m = prefix_re.match(subj)
        if m:
            ctype = m.group("type").lower()
            msg = m.group("msg").strip()
            if ctype in ("feat", "faet"):
                added.append(msg)
                plain_items.append(msg)
            elif ctype == "fix":
                fixed.append(msg)
                plain_items.append(msg)
            elif ctype in ("perf", "refactor"):
                changed.append(msg)
                plain_items.append(msg)
            # docs/chore/ci/build/style omitted from user-facing notes unless nothing else
        else:
            changed.append(subj)
            plain_items.append(subj)

    sections: list[str] = []
    if added:
        sections.append("### Added\n" + "\n".join(f"- {item}" for item in added))
    if fixed:
        sections.append("### Fixed\n" + "\n".join(f"- {item}" for item in fixed))
    if changed:
        sections.append("### Changed\n" + "\n".join(f"- {item}" for item in changed))

    if not sections:
        fallback = f"Release v{version}"
        return f"- {fallback}", [fallback]

    return "\n\n".join(sections), plain_items


def markdown_to_plain_items(md: str) -> list[str]:
    items: list[str] = []
    for line in md.splitlines():
        s = line.strip()
        if not s or s.startswith("#") or re.match(r"^\[[^\]]+\]:\s*https?://", s):
            continue
        s = re.sub(r"^[-*+]\s+", "", s)
        s = re.sub(r"^\d+\.\s+", "", s)
        # Strip inline markdown bold/code formatting for plain update-check popup
        s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
        s = re.sub(r"`([^`]+)`", r"\1", s)
        if s:
            items.append(s)
    return items


def prepend_to_changelog(version: str, release_date: str, section_body: str) -> None:
    if not CHANGELOG_PATH.is_file():
        return
    if extract_changelog_section(version):
        return
    text = CHANGELOG_PATH.read_text(encoding="utf-8")
    new_block = f"## [{version}] - {release_date}\n\n{section_body}\n"
    unreleased = re.search(r"^##\s+\[Unreleased\]\s*\n", text, re.MULTILINE)
    if unreleased:
        idx = unreleased.end()
        updated = text[:idx] + "\n" + new_block + "\n" + text[idx:].lstrip("\n")
    else:
        updated = new_block + "\n" + text
    CHANGELOG_PATH.write_text(updated, encoding="utf-8")


def update_version_json(version: str, release_date: str, items: list[str]) -> None:
    data: dict[str, object] = {}
    if VERSION_JSON_PATH.is_file():
        data = json.loads(VERSION_JSON_PATH.read_text(encoding="utf-8"))
    numbered = "\n".join(f"{i}. {item}" for i, item in enumerate(items, start=1)) + "\n"
    data["version"] = version
    data["releaseDate"] = release_date
    data.setdefault("downloadUrl", "https://huolalatech.github.io/hadice/download.html")
    data["releaseNotes"] = numbered
    VERSION_JSON_PATH.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate release notes and sync version metadata.")
    parser.add_argument("--print-version", action="store_true", help="Print resolved version and exit")
    parser.add_argument("--version", default="", help="Override release version (without leading v)")
    parser.add_argument("--out-notes", default="", help="Write markdown release notes to file")
    parser.add_argument("--update-config", action="store_true", help="Write --version into build/config.yml")
    parser.add_argument("--update-changelog", action="store_true", help="Insert generated section into CHANGELOG.md if missing")
    parser.add_argument("--update-version-json", action="store_true", help="Update HadiceVersion.json")
    args = parser.parse_args()

    version = args.version.strip().lstrip("v") or read_config_version()
    if args.print_version:
        print(version)
        return
    if args.update_config and args.version.strip():
        set_config_version(version)

    release_date = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime("%Y-%m-%d")

    existing = extract_changelog_section(version)
    if existing:
        notes_md = existing
        plain_items = markdown_to_plain_items(existing)
        source = "CHANGELOG.md"
    else:
        notes_md, plain_items = generate_notes_from_git(version)
        source = "git log"

    if args.out_notes:
        Path(args.out_notes).write_text(notes_md + "\n", encoding="utf-8")
    else:
        print(notes_md)

    if args.update_changelog and not existing:
        prepend_to_changelog(version, release_date, notes_md)

    if args.update_version_json:
        update_version_json(version, release_date, plain_items)

    print(
        f"Prepared release notes for v{version} (source={source}, date={release_date})",
        file=sys.stderr,
    )


if __name__ == "__main__":
    main()
