#!/usr/bin/env python3
"""The licensing of the repository says one thing, everywhere.

From 2.1.0 the code is MIT and the specification stays CC BY 4.0.
`LICENSING.md` is the one place that says which is which. This guard checks
that what it says stays true:

1. **Every tracked file falls under exactly one entry** of `LICENSING.md`
   (CC BY 4.0, MIT, or neither). A new top-level file or directory that nobody
   classified fails here, rather than falling silently under whichever licence
   a reader assumes.
2. **Every package is MIT, by its metadata and by its file**: `license` in the
   three `package.json` and in `pyproject.toml` is `MIT`, and each package's
   licence file is the MIT text, word for word (only the years may vary). The Python sdist and wheel carry the package's
   own licence file and not the repository's CC BY `LICENSE` or
   `IAES_SPEC.md`.
3. **Every copyright notice and every author field names the holder exactly,
   and alone**: `Gilberto Garza González`, in Unicode NFC (a decomposed "a" plus
   a combining accent looks the same and is a different string to every tool
   that compares it). A notice is any "Copyright <year>" (with or without
   "(c)" or "©") or "© <year>".

Not an author field here: `CITATION.cff`, `.zenodo.json` and the README's
BibTeX. The name a citation is indexed under is a separate decision of the
holder, made in its own commit; this guard checks only that `CITATION.cff`
keeps the CC BY 4.0 licence.
4. **SPDX headers agree with the side of their file**.
5. **The specification still declares CC BY 4.0**: the repository `LICENSE`,
   `schema/` and `IAES_SPEC.md` listed under CC BY in `LICENSING.md`, the
   sentence in `IAES_SPEC.md`, and `CITATION.cff`.
6. **A package that carries copies of the schemas says so**: the copies are
   distributed under MIT by their holder, and the package's README carries the
   line. Today only `@iaes/sdk` and `iaes` carry copies; if the Node-RED or
   n8n package ever does, its README needs the line or this fails.
7. **The name and the logo are outside both licences**, and `LICENSING.md`
   and `NOTICE` say so.

Not checked, said out loud:

- **Lockfiles.** `npm/package-lock.json`, `node-red/package-lock.json` and
  `n8n-nodes/package-lock.json` still record `"license": "CC-BY-4.0"` for the
  package itself (and for the published `@iaes/sdk` 2.0.x it resolves, which
  is true of that version). They are regenerated, not edited by hand, and the
  dependency ranges move in the same change. TODO(PR 4 of the 2.1 alignment):
  regenerate them with the ranges at ^2.1.0 and drop this exception.
- **The notices inside the RFCs** (`rfc/*.md`), which name another holder.
  They are the published record of each decision, and whether to change them
  is the holder's decision, pending.
- What a registry shows. This reads the repository; what npm or PyPI serve is
  checked by building (the PR that introduced this guard lists the sdist and
  wheel contents before and after).

Exit 0 when every check holds; 1 with one line per finding otherwise.

SPDX-License-Identifier: MIT
"""

from __future__ import annotations

import fnmatch
import json
import re
import subprocess
import sys
import unicodedata
from pathlib import Path

try:  # Python 3.11+
    import tomllib
except ModuleNotFoundError:  # pragma: no cover - 3.9 / 3.10
    tomllib = None

HOLDER = "Gilberto Garza González"

PACKAGE_JSONS = ["npm/package.json", "node-red/package.json", "n8n-nodes/package.json"]
PACKAGE_LICENSES = ["npm/LICENSE", "node-red/LICENSE", "n8n-nodes/LICENSE", "src/iaes/LICENSE"]
PYTHON_LICENSE = "src/iaes/LICENSE"

# Each package and the README a registry shows for it.
PACKAGE_READMES = {"npm": "npm/README.md", "src/iaes": "README.md",
                   "node-red": "node-red/README.md", "n8n-nodes": "n8n-nodes/README.md"}
SCHEMA_LINE = ("are copies of `schema/` of the IAES standard, published under CC BY 4.0; "
               "in this package they are distributed under MIT by their holder.")
LOGO_LINE = "The name IAES and its logo are not licensed under MIT or CC BY 4.0."
SCHEMA_ID = re.compile(r'"\$id"\s*:\s*"https://iaes\.dev/schema/')

# Regenerated, not edited (see the module docstring). TODO(PR 4): remove.
LOCKFILES = {"npm/package-lock.json", "node-red/package-lock.json", "n8n-nodes/package-lock.json"}

# A notice of copyright: "Copyright <year> ...", with or without "(c)" / "(C)" /
# "©", or "© <year> ...", the year alone or a range or list ("2025-2026").
# Group 1 is what follows the years: the holder, and whatever the line says
# after it.
COPYRIGHT = re.compile(r"(?i)(?:\bcopyright\b\s*(?:\(c\)|©)?|©)\s*\d{4}(?:\s*[-–,]\s*\d{4})*\s*(.*)")
# Where the holder's name ends: a sentence or table boundary, or markup.
NAME_END = re.compile(r"[.;|<>*\]]|\s{2,}")

# The MIT License, word for word, as each package carries it. Only the years
# may vary.
MIT_TEXT = """MIT License

Copyright (c) {years} {holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
"""
# Where such a line is a sample, not a notice: the frontier guard's own tests
# show that naming the maintainer is allowed, with a line that does, and this
# guard's tests write wrong notices and SPDX lines on purpose. Their SPDX
# headers are exempt too.
SAMPLES = {"tests/test_frontier.py", "tests/test_licensing.py"}
# The RFCs carry their own notice, naming another holder. They are the
# published record of each decision (rationale: `RATIONALE_GLOBS` in
# tools/build_release_manifest.py), and the releases already deposited carry
# them as they are. Whether and how to change them is the holder's decision,
# pending; until then they are excepted by directory, not hidden.
COPYRIGHT_RECORD = "rfc/"
SPDX = re.compile(r"SPDX-License-Identifier:\s*([A-Za-z0-9.+-]+)")

CC_BY, MIT, NEITHER = "CC BY 4.0", "MIT", "neither"
SECTIONS = {"## CC BY 4.0": CC_BY, "## MIT": MIT, "## Neither": NEITHER}
ENTRY = re.compile(r"^- `([^`]+)`")


def tracked(root: Path) -> list[str]:
    """Tracked files plus new ones not ignored (so a file is classified before it
    is committed), or every file when ROOT is not a git checkout (tests)."""
    if (root / ".git").exists():
        out = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
                             cwd=root, capture_output=True, check=True)
        return [p for p in out.stdout.decode("utf-8").split("\0") if p]
    skip = {".git", "node_modules", "dist", "__pycache__", ".pytest_cache"}
    return sorted(p.relative_to(root).as_posix() for p in root.rglob("*")
                  if p.is_file() and not skip.intersection(p.relative_to(root).parts))


def entries(root: Path) -> dict[str, list[str]]:
    """The entries of LICENSING.md, by side. Each entry is `dir/`, a file, or a glob."""
    sides: dict[str, list[str]] = {CC_BY: [], MIT: [], NEITHER: []}
    side = None
    for line in (root / "LICENSING.md").read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            side = next((v for k, v in SECTIONS.items() if line.startswith(k)), None)
            continue
        m = ENTRY.match(line)
        if m and side:
            sides[side].append(m.group(1))
    return sides


def matches(entry: str, path: str) -> bool:
    if entry.endswith("/"):
        return path.startswith(entry)
    if any(c in entry for c in "*?["):
        return fnmatch.fnmatchcase(path, entry)
    return path == entry


def entries_of(sides: dict[str, list[str]], path: str) -> list[tuple[str, str]]:
    """Every (side, entry) of LICENSING.md that covers PATH."""
    return [(side, e) for side, es in sides.items() for e in es if matches(e, path)]


def side_of(sides: dict[str, list[str]], path: str) -> list[str]:
    return sorted({side for side, _ in entries_of(sides, path)})


def is_mit_text(body: str) -> bool:
    pattern = (re.escape(MIT_TEXT)
               .replace(re.escape("{years}"), r"\d{4}(?:-\d{4})?")
               .replace(re.escape("{holder}"), re.escape(HOLDER)))
    return re.fullmatch(pattern, body.replace("\r\n", "\n")) is not None


def names_only_the_holder(line: str) -> bool:
    """A notice line names the holder, exactly and alone: the holder after the
    years, then the end of the line or of the sentence. The holder followed by
    a comma and another name, or another name alone, does not pass."""
    m = COPYRIGHT.search(line)
    name = NAME_END.split(m.group(1))[0].strip().rstrip(",").strip()
    return name == HOLDER and unicodedata.is_normalized("NFC", line)


def text(root: Path, rel: str) -> str | None:
    try:
        return (root / rel).read_text(encoding="utf-8")
    except (UnicodeDecodeError, FileNotFoundError, IsADirectoryError):
        return None


def exact_holder(value: str) -> bool:
    return value == HOLDER and unicodedata.is_normalized("NFC", value)


def load_pyproject(root: Path) -> dict:
    raw = (root / "pyproject.toml").read_text(encoding="utf-8")
    if tomllib is not None:
        return tomllib.loads(raw)
    # 3.9 / 3.10: the few keys this guard reads, without a TOML dependency.
    project: dict = {}
    if m := re.search(r'^license\s*=\s*"([^"]*)"', raw, re.M):
        project["license"] = m.group(1)
    if m := re.search(r"^license-files\s*=\s*\[([^\]]*)\]", raw, re.M):
        project["license-files"] = re.findall(r'"([^"]*)"', m.group(1))
    if m := re.search(r"^authors\s*=\s*\[(.*)\]", raw, re.M):
        project["authors"] = [{"name": n} for n in re.findall(r'name\s*=\s*"([^"]*)"', m.group(1))]
    sdist = []
    if m := re.search(r"\[tool\.hatch\.build\.targets\.sdist\][^\[]*?include\s*=\s*\[([^\]]*)\]", raw, re.S):
        sdist = re.findall(r'"([^"]*)"', m.group(1))
    return {"project": project, "tool": {"hatch": {"build": {"targets": {"sdist": {"include": sdist}}}}}}


def check(root: Path) -> list[str]:
    findings: list[str] = []
    files = tracked(root)
    sides = entries(root)
    cache: dict[str, str | None] = {}

    def read(rel: str) -> str | None:
        if rel not in cache:
            cache[rel] = text(root, rel)
        return cache[rel]

    # 1. Every tracked file under exactly one entry.
    # Counted by entry, not by side: two entries of the same side covering one
    # file are two answers that can drift apart.
    for path in files:
        found = entries_of(sides, path)
        if len(found) != 1:
            listed = ", ".join(f"{e} ({side})" for side, e in found) or "none"
            findings.append(f"{path}: under {len(found)} entries of LICENSING.md ({listed}); "
                            "classify it in exactly one")

    # 2. Every package MIT, by metadata and by file.
    for rel in PACKAGE_JSONS:
        pkg = json.loads((root / rel).read_text(encoding="utf-8"))
        if pkg.get("license") != "MIT":
            findings.append(f"{rel}: license is {pkg.get('license')!r}, not 'MIT'")
        author = pkg.get("author")
        name = author.get("name") if isinstance(author, dict) else author
        if not isinstance(name, str) or not exact_holder(name):
            findings.append(f"{rel}: author is {author!r}, not {HOLDER!r} (NFC)")
    for rel in PACKAGE_LICENSES:
        body = text(root, rel)
        if body is None or not is_mit_text(body):
            findings.append(f"{rel}: not the MIT License text, word for word, with the holder's notice")
    pyproject = load_pyproject(root)
    project = pyproject.get("project", {})
    if project.get("license") != "MIT":
        findings.append(f"pyproject.toml: license is {project.get('license')!r}, not 'MIT'")
    if project.get("license-files") != [PYTHON_LICENSE]:
        findings.append(f"pyproject.toml: license-files is {project.get('license-files')!r}, not "
                        f"[{PYTHON_LICENSE!r}]; without it hatchling adds the repository's CC BY LICENSE and NOTICE")
    authors = project.get("authors", [])
    if not authors or any(not exact_holder(a.get("name", "")) or set(a) != {"name"} for a in authors):
        findings.append(f"pyproject.toml: authors is {authors!r}, not [{{name = {HOLDER!r}}}]")
    include = pyproject["tool"]["hatch"]["build"]["targets"]["sdist"]["include"]
    for kept_out in ("/LICENSE", "/IAES_SPEC.md", "/NOTICE"):
        if kept_out in include:
            findings.append(f"pyproject.toml: the sdist includes {kept_out}, which is the specification's, not the package's")

    # 3. Copyright notices and author fields name the holder exactly.
    for path in files:
        if path in LOCKFILES or path in SAMPLES or path.startswith(COPYRIGHT_RECORD):
            continue
        body = read(path)
        if body is None:
            continue
        for n, line in enumerate(body.splitlines(), 1):
            if COPYRIGHT.search(line) and not names_only_the_holder(line):
                findings.append(f"{path}:{n}: a copyright notice that does not name {HOLDER!r} alone (NFC): "
                                f"{line.strip()}")

    # 4. SPDX headers agree with their side.
    expected = {MIT: "MIT", CC_BY: "CC-BY-4.0"}
    for path in files:
        if path in LOCKFILES or path in SAMPLES:
            continue
        body = read(path)
        if body is None:
            continue
        found = side_of(sides, path)
        for m in SPDX.finditer(body):
            want = expected.get(found[0]) if len(found) == 1 else None
            if want and m.group(1) != want:
                findings.append(f"{path}: SPDX-License-Identifier {m.group(1)} on the {found[0]} side, expected {want}")

    # 5. The specification still declares CC BY 4.0.
    lic = text(root, "LICENSE") or ""
    if "Attribution 4.0 International" not in lic:
        findings.append("LICENSE: no longer the CC BY 4.0 legal code")
    for spec in ("schema/", "IAES_SPEC.md", "rfc/", "conformance/"):
        if spec not in sides[CC_BY]:
            findings.append(f"LICENSING.md: {spec} is not listed under CC BY 4.0")
    if "CC BY 4.0" not in (text(root, "IAES_SPEC.md") or ""):
        findings.append("IAES_SPEC.md: no longer states that the specification is CC BY 4.0")
    if not re.search(r"^license:\s*CC-BY-4\.0\s*$", text(root, "CITATION.cff") or "", re.M):
        findings.append("CITATION.cff: license is no longer CC-BY-4.0")

    # 6. A package that carries copies of the schemas says so.
    for package, readme in PACKAGE_READMES.items():
        carries = any(path.startswith(package + "/") and path.endswith(".json")
                      and SCHEMA_ID.search(read(path) or "") for path in files)
        if carries and SCHEMA_LINE not in (text(root, readme) or ""):
            findings.append(f"{readme}: {package} carries copies of the schemas, and its README does not say "
                            f"they are distributed under MIT by their holder")

    # 7. The name and the logo are outside both licences.
    for rel in ("LICENSING.md", "NOTICE"):
        if LOGO_LINE not in " ".join((text(root, rel) or "").split()):
            findings.append(f"{rel}: does not say that the name IAES and its logo are outside both licences")
    if "assets/" not in sides[NEITHER]:
        findings.append("LICENSING.md: assets/ is not listed under Neither")

    return findings


def main(argv: list[str]) -> int:
    root = Path(argv[1]) if len(argv) > 1 else Path(__file__).resolve().parent.parent
    findings = check(root)
    for f in findings:
        print(f)
    if not findings:
        print("licensing: every file classified, every package MIT, every notice names the holder")
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
