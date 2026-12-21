"""tools/check_licensing.py: the code is MIT, the specification CC BY 4.0, and
the repository says so in one place.

Each check is shown to hold on the repository and to FAIL on a copy where the
thing it guards was broken; a guard that only ever passes has not been shown to
check anything.

SPDX-License-Identifier: MIT
"""

import importlib.util
import json
import shutil
import subprocess
import unicodedata
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
_spec = importlib.util.spec_from_file_location("check_licensing", ROOT / "tools" / "check_licensing.py")
guard = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(guard)


@pytest.fixture(scope="module")
def _copy(tmp_path_factory):
    """One copy of the repository's files, without .git (the guard walks it),
    and the bytes of each, to put it back after every test."""
    root = tmp_path_factory.mktemp("repo")
    files = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
                           cwd=ROOT, capture_output=True, check=True)
    snapshot = {}
    for rel in filter(None, files.stdout.decode("utf-8").split("\0")):
        src = ROOT / rel
        if src.is_file():
            dst = root / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, dst)
            snapshot[rel] = src.read_bytes()
    return root, snapshot


@pytest.fixture
def repo(_copy):
    """The copy, as it was: whatever a test changes is undone afterwards."""
    root, snapshot = _copy
    yield root
    present = {p.relative_to(root).as_posix(): p for p in root.rglob("*") if p.is_file()}
    for rel, p in present.items():
        if rel not in snapshot:
            p.unlink()
    for rel, data in snapshot.items():
        p = root / rel
        if rel not in present or p.read_bytes() != data:
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(data)


def edit(root, rel, old, new):
    p = root / rel
    s = p.read_text(encoding="utf-8")
    assert s.count(old) == 1, f"{rel}: {old!r} not found exactly once"
    p.write_text(s.replace(old, new), encoding="utf-8", newline="\n")


def findings(root, needle):
    return [f for f in guard.check(root) if needle in f]


def test_the_repository_holds():
    assert guard.check(ROOT) == []


def test_the_copy_holds(repo):
    assert guard.check(repo) == []


# 1. Every tracked file under exactly one entry.

def test_a_new_top_level_file_must_be_classified(repo):
    (repo / "ROADMAP.md").write_text("plans\n", encoding="utf-8")
    assert findings(repo, "ROADMAP.md: under 0 entries")


def test_two_entries_of_the_same_side_are_two_answers(repo):
    # Both CC BY: one side, but two entries that can later disagree.
    edit(repo, "LICENSING.md", "- `schema/`\n", "- `schema/`\n- `schema/asset-health.schema.json`\n")
    assert findings(repo, "schema/asset-health.schema.json: under 2 entries")


# 2. Every package MIT, by metadata and by file.

@pytest.mark.parametrize("pkg", guard.PACKAGE_JSONS)
def test_package_license_must_be_mit(repo, pkg):
    edit(repo, pkg, '"license": "MIT"', '"license": "CC-BY-4.0"')
    assert findings(repo, f"{pkg}: license is 'CC-BY-4.0'")


@pytest.mark.parametrize("lic", guard.PACKAGE_LICENSES)
def test_package_license_file_must_be_mit(repo, lic):
    (repo / lic).write_text("Creative Commons Attribution 4.0 International\n", encoding="utf-8")
    assert findings(repo, f"{lic}: not the MIT License text")


def test_the_heading_alone_is_not_the_mit_text(repo):
    (repo / "npm/LICENSE").write_text(f"MIT License\n\nCopyright (c) 2026 {guard.HOLDER}\n", encoding="utf-8")
    assert findings(repo, "npm/LICENSE: not the MIT License text")


def test_a_condition_dropped_from_the_mit_text_is_caught(repo):
    edit(repo, "npm/LICENSE", "The above copyright notice and this permission notice shall be included in all\n"
         "copies or substantial portions of the Software.\n\n", "")
    assert findings(repo, "npm/LICENSE: not the MIT License text")


def test_pyproject_license_files_keep_the_cc_by_license_out(repo):
    edit(repo, "pyproject.toml", 'license-files = ["src/iaes/LICENSE"]\n', "")
    assert findings(repo, "pyproject.toml: license-files")


def test_the_sdist_does_not_carry_the_specification(repo):
    edit(repo, "pyproject.toml", '    "/CHANGELOG.md",\n', '    "/CHANGELOG.md",\n    "/IAES_SPEC.md",\n    "/LICENSE",\n')
    assert findings(repo, "the sdist includes /IAES_SPEC.md")
    assert findings(repo, "the sdist includes /LICENSE")


def rewrite_lock(repo, rel, change):
    p = repo / rel
    lock = json.loads(p.read_text(encoding="utf-8"))
    change(lock["packages"])
    p.write_text(json.dumps(lock, indent=2) + "\n", encoding="utf-8", newline="\n")


@pytest.mark.parametrize("lock", guard.LOCKFILES)
def test_a_lockfile_records_the_package_as_mit(repo, lock):
    rewrite_lock(repo, lock, lambda pkgs: pkgs[""].__setitem__("license", "CC-BY-4.0"))
    assert findings(repo, f"{lock}: records the package itself as 'CC-BY-4.0'")


@pytest.mark.parametrize("lock", ["node-red/package-lock.json", "n8n-nodes/package-lock.json"])
def test_a_lockfile_that_resolves_the_cc_by_sdk_fails(repo, lock):
    # What a lockfile still resolving @iaes/sdk 2.0.x looks like: that version was published under CC BY 4.0.
    rewrite_lock(repo, lock, lambda pkgs: pkgs[f"node_modules/{guard.SDK}"].update(version="2.0.2", license="CC-BY-4.0"))
    assert findings(repo, f"{lock}: resolves {guard.SDK} '2.0.2' under 'CC-BY-4.0'")


@pytest.mark.parametrize("lock", ["node-red/package-lock.json", "n8n-nodes/package-lock.json"])
def test_a_nested_cc_by_sdk_fails_too(repo, lock):
    # npm nests a second copy when a dependency asks for an incompatible range.
    def nest(pkgs):
        pkgs[f"node_modules/x/node_modules/{guard.SDK}"] = dict(pkgs[f"node_modules/{guard.SDK}"],
                                                               version="2.0.2", license="CC-BY-4.0")
    rewrite_lock(repo, lock, nest)
    assert findings(repo, f"under 'CC-BY-4.0', not 'MIT' (node_modules/x/node_modules/{guard.SDK})")


@pytest.mark.parametrize("lock", ["node-red/package-lock.json", "n8n-nodes/package-lock.json"])
def test_a_lockfile_without_the_sdk_fails(repo, lock):
    rewrite_lock(repo, lock, lambda pkgs: pkgs.pop(f"node_modules/{guard.SDK}"))
    assert findings(repo, f"{lock}: the package depends on {guard.SDK}, and the lockfile resolves none")


def test_a_dependency_description_is_not_our_notice(repo):
    # The text scans skip lockfiles: what a dependency says about itself is not a notice of this repository.
    def describe(pkgs):
        pkgs["node_modules/ajv"]["description"] = "Copyright 2026 Someone Else. SPDX-License-Identifier: Apache-2.0"
    rewrite_lock(repo, "node-red/package-lock.json", describe)
    assert guard.check(repo) == []


# 3. The holder, exactly.

@pytest.mark.parametrize("pkg", guard.PACKAGE_JSONS)
def test_package_author_is_the_holder(repo, pkg):
    edit(repo, pkg, f'"author": "{guard.HOLDER}"', '"author": "Wertek AI <engineering@wertek.ai>"')
    assert findings(repo, f"{pkg}: author is")


def test_a_decomposed_accent_is_not_the_holder(repo):
    nfd = unicodedata.normalize("NFD", guard.HOLDER)
    assert nfd != guard.HOLDER
    edit(repo, "npm/package.json", f'"author": "{guard.HOLDER}"', f'"author": "{nfd}"')
    assert findings(repo, "npm/package.json: author is")


def test_pyproject_author_is_the_holder(repo):
    edit(repo, "pyproject.toml", f'authors = [{{ name = "{guard.HOLDER}" }}]',
         'authors = [{ name = "Gilberto Garza" }]')
    assert findings(repo, "pyproject.toml: authors is")


def test_a_copyright_notice_names_the_holder(repo):
    edit(repo, "npm/LICENSE", f"Copyright (c) 2026 {guard.HOLDER}", "Copyright (c) 2026 Gilberto Garza")
    assert findings(repo, "npm/LICENSE:3: a copyright notice")


def test_a_notice_written_with_the_symbol_counts(repo):
    (repo / "tools" / "extra.py").write_text("# © 2026 Someone Else\n", encoding="utf-8")
    assert findings(repo, "tools/extra.py:1: a copyright notice")


@pytest.mark.parametrize("notice", [
    "Copyright 2026 Someone Else",                       # no (c)
    "Copyright (C) 2026 Someone Else",                   # capital C
    "Copyright (c) 2025-2026 Someone Else",              # a range of years
    f"Copyright (c) 2026 {guard.HOLDER}, Someone Else",  # the holder and another
    f"Copyright (c) 2026 Someone Else and {guard.HOLDER}",
])
def test_a_notice_naming_anyone_else_is_caught(repo, notice):
    (repo / "tools" / "extra.py").write_text(f"# {notice}\n", encoding="utf-8")
    assert findings(repo, "tools/extra.py:1: a copyright notice")


@pytest.mark.parametrize("notice", [
    f"Copyright 2026 {guard.HOLDER}",
    f"Copyright (c) 2025-2026 {guard.HOLDER}",
    f"© 2026 {guard.HOLDER}. The name IAES is not licensed here.",
])
def test_a_notice_naming_the_holder_alone_passes(repo, notice):
    (repo / "tools" / "extra.py").write_text(f"# {notice}\n", encoding="utf-8")
    assert not findings(repo, "tools/extra.py")


# 4. SPDX agrees with the side of its file.

def test_spdx_on_code_is_mit(repo):
    edit(repo, "tools/check_citations.py", "SPDX-License-Identifier: MIT", "SPDX-License-Identifier: CC-BY-4.0")
    assert findings(repo, "tools/check_citations.py: SPDX-License-Identifier CC-BY-4.0 on the MIT side")


# 5. The specification still declares CC BY 4.0.

def test_the_repository_license_stays_cc_by(repo):
    (repo / "LICENSE").write_text("MIT License\n", encoding="utf-8")
    assert findings(repo, "LICENSE: no longer the CC BY 4.0 legal code")


def test_schema_stays_listed_under_cc_by(repo):
    edit(repo, "LICENSING.md", "- `schema/`\n", "")
    assert findings(repo, "LICENSING.md: schema/ is not listed under CC BY 4.0")


def test_citation_stays_cc_by(repo):
    edit(repo, "CITATION.cff", "license: CC-BY-4.0", "license: MIT")
    assert findings(repo, "CITATION.cff: license is no longer CC-BY-4.0")


# 6. A package that carries copies of the schemas says so.

@pytest.mark.parametrize("pkg,readme", [("npm", "npm/README.md"), ("src/iaes", "README.md")])
def test_the_packages_with_copies_carry_the_line(repo, pkg, readme):
    p = repo / readme
    p.write_text(p.read_text(encoding="utf-8").replace(guard.SCHEMA_LINE, "are copies."), encoding="utf-8")
    assert findings(repo, f"{readme}: {pkg} carries copies of the schemas")


def test_node_red_starting_to_carry_a_copy_needs_the_line(repo):
    (repo / "node-red" / "schemas").mkdir(exist_ok=True)
    shutil.copyfile(repo / "schema" / "asset-health.schema.json", repo / "node-red" / "schemas" / "asset-health.schema.json")
    assert findings(repo, "node-red/README.md: node-red carries copies of the schemas")
    readme = repo / "node-red" / "README.md"
    readme.write_text(readme.read_text(encoding="utf-8") + "\nThese files " + guard.SCHEMA_LINE + "\n",
                      encoding="utf-8")
    assert not findings(repo, "carries copies of the schemas")


# 7. The name and the logo.

@pytest.mark.parametrize("rel", ["LICENSING.md", "NOTICE"])
def test_the_logo_line_is_kept(repo, rel):
    edit(repo, rel, guard.LOGO_LINE, "")
    assert findings(repo, f"{rel}: does not say that the name IAES and its logo")


# The fallback reader for Python 3.9 / 3.10 reads what tomllib reads.

def test_the_fallback_reads_pyproject_as_tomllib_does(monkeypatch):
    tomllib = pytest.importorskip("tomllib")
    real = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    monkeypatch.setattr(guard, "tomllib", None)
    fallback = guard.load_pyproject(ROOT)
    for key in ("license", "license-files", "authors"):
        assert fallback["project"][key] == real["project"][key], key
    sdist = real["tool"]["hatch"]["build"]["targets"]["sdist"]["include"]
    assert fallback["tool"]["hatch"]["build"]["targets"]["sdist"]["include"] == sdist


def test_the_fallback_alone_still_catches_a_wrong_license(repo, monkeypatch):
    monkeypatch.setattr(guard, "tomllib", None)
    assert guard.check(repo) == []
    edit(repo, "pyproject.toml", 'license = "MIT"', 'license = "CC-BY-4.0"')
    assert findings(repo, "pyproject.toml: license is 'CC-BY-4.0'")


def test_the_package_metadata_is_json(repo):
    for pkg in guard.PACKAGE_JSONS:
        assert json.loads((repo / pkg).read_text(encoding="utf-8"))["license"] == "MIT"
