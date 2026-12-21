"""tools/check_schema_compat.py: a schema in no release yet may be narrowed; a released one may not.

GOVERNANCE.md 4 is a promise between releases. The guard used to compare the
tree with the previous commit only, so it would have blocked tightening a
schema that was added in the same unreleased version -- which is exactly when a
review finds what to tighten (the asset.state pre-cut, 2026-10-07). It now
reads the last release tag. These cases build a throwaway repository and run
the real tool against it, so they test the guard and not a copy of its logic.

Armed both ways: the same narrowing BLOCKS on a released schema (the guard
still guards), and blocks on the unreleased one when no release tag exists (it
fails closed instead of guessing).
"""

import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
TOOL = ROOT / "tools" / "check_schema_compat.py"

pytestmark = pytest.mark.skipif(shutil.which("git") is None, reason="git is required")

LOOSE = {"type": "object", "properties": {"data": {"type": "object", "properties": {
    "kind": {"type": ["string", "null"], "enum": ["a", "b", None]}}}}}
TIGHT = {"type": "object", "properties": {"data": {"type": "object", "properties": {
    "kind": {"type": "string", "enum": ["a", "b"]}}}}}


def _git(repo, *args):
    subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)


def _write(repo, name, schema):
    (repo / "schema" / name).write_text(json.dumps(schema), encoding="utf-8")


def _repo(tmp_path, tag_release: bool) -> Path:
    """released.schema.json is in the release; fresh.schema.json was added after it."""
    repo = tmp_path / "repo"
    (repo / "schema").mkdir(parents=True)
    (repo / "IAES_SPEC.md").write_text("# IAES v2.0\n", encoding="utf-8")
    _git(repo, "init", "-q")
    _git(repo, "config", "user.email", "test@example.invalid")
    _git(repo, "config", "user.name", "test")
    _write(repo, "released.schema.json", LOOSE)
    _git(repo, "add", ".")
    _git(repo, "commit", "-q", "-m", "release")
    if tag_release:
        _git(repo, "tag", "spec-v2.0")
    _write(repo, "fresh.schema.json", LOOSE)
    _git(repo, "add", ".")
    _git(repo, "commit", "-q", "-m", "add a schema after the release")
    return repo


def _check(repo):
    out = subprocess.run([sys.executable, str(TOOL), "--baseline", "HEAD"],
                         cwd=repo, capture_output=True, text=True)
    return out.returncode, out.stdout + out.stderr


def test_an_unreleased_schema_may_be_narrowed(tmp_path):
    repo = _repo(tmp_path, tag_release=True)
    _write(repo, "fresh.schema.json", TIGHT)
    code, out = _check(repo)
    assert code == 0, out
    assert "in no release up to spec-v2.0" in out, out
    assert "type narrowed" in out, "the narrowing is still reported, only not blocking"


def test_a_released_schema_may_not(tmp_path):
    repo = _repo(tmp_path, tag_release=True)
    _write(repo, "released.schema.json", TIGHT)
    code, out = _check(repo)
    assert code == 1, out
    assert "Blocked" in out, out


def test_without_a_release_tag_the_guard_fails_closed(tmp_path):
    repo = _repo(tmp_path, tag_release=False)
    _write(repo, "fresh.schema.json", TIGHT)
    code, out = _check(repo)
    assert code == 1, out
    assert "none reachable from HEAD" in out, out


# --------------------------------------------------------------------------- #
# Composition: allOf, if/then/else, not, anyOf, oneOf.
#
# Until 2026-12-20 the guard walked properties, items and definitions only, so
# a rule written as a composition -- asset.state's "a down state requires
# down_kind", an allOf of if/then -- could be added to a released schema, or
# changed, and the guard said OK. These run the real tool against a released
# schema, as above.
# --------------------------------------------------------------------------- #

ASSET_STATE = json.loads((ROOT / "schema" / "asset-state.schema.json").read_text(encoding="utf-8"))


def _released(tmp_path, schema) -> Path:
    """A repository whose release spec-v2.0 contains `schema` as released.schema.json."""
    repo = tmp_path / "repo"
    (repo / "schema").mkdir(parents=True)
    (repo / "IAES_SPEC.md").write_text("# IAES v2.0\n", encoding="utf-8")
    _git(repo, "init", "-q")
    _git(repo, "config", "user.email", "test@example.invalid")
    _git(repo, "config", "user.name", "test")
    _write(repo, "released.schema.json", schema)
    _git(repo, "add", ".")
    _git(repo, "commit", "-q", "-m", "release")
    _git(repo, "tag", "spec-v2.0")
    return repo


def _with_data(schema, **data_keywords):
    """A copy of `schema` whose `data` subschema has `data_keywords` replaced (None removes one)."""
    out = json.loads(json.dumps(schema))
    data = out["properties"]["data"]
    for k, v in data_keywords.items():
        if v is None:
            data.pop(k, None)
        else:
            data[k] = v
    return out


def _without_rule(schema, index):
    """asset.state with ONE of its conditional rules taken out of the allOf."""
    rules = list(schema["properties"]["data"]["allOf"])
    del rules[index]
    return _with_data(schema, allOf=rules)


@pytest.mark.parametrize("index", range(len(ASSET_STATE["properties"]["data"]["allOf"])))
def test_adding_one_of_asset_states_rules_to_a_released_schema_blocks(tmp_path, index):
    """The negative control the 2026-12-20 review asked for, on the real schema.

    Released without one rule, then given it: every payload that meets the
    rule's condition now has to meet a consequence it did not. Each of the
    rules of asset.state, one at a time.
    """
    repo = _released(tmp_path, _without_rule(ASSET_STATE, index))
    _write(repo, "released.schema.json", ASSET_STATE)
    code, out = _check(repo)
    assert code == 1, out
    assert "allOf constraint added or changed" in out, out


def test_removing_a_rule_widens_and_does_not_block(tmp_path):
    """The other direction is GOVERNANCE.md 4.1, relaxing a constraint: compatible."""
    repo = _released(tmp_path, ASSET_STATE)
    _write(repo, "released.schema.json", _without_rule(ASSET_STATE, 0))
    code, out = _check(repo)
    assert code == 0, out


def test_changing_a_rules_consequence_blocks(tmp_path):
    rules = json.loads(json.dumps(ASSET_STATE["properties"]["data"]["allOf"]))
    rules[0]["then"]["required"] = rules[0]["then"].get("required", []) + ["detail"]
    repo = _released(tmp_path, ASSET_STATE)
    _write(repo, "released.schema.json", _with_data(ASSET_STATE, allOf=rules))
    code, out = _check(repo)
    assert code == 1, out


def test_rewording_or_reordering_a_rule_is_not_a_change(tmp_path):
    """Annotations decide no verdict, and allOf is a set of rules, not a sequence."""
    rules = json.loads(json.dumps(ASSET_STATE["properties"]["data"]["allOf"]))
    rules[0]["description"] = "reworded"
    rules.reverse()
    repo = _released(tmp_path, ASSET_STATE)
    _write(repo, "released.schema.json", _with_data(ASSET_STATE, allOf=rules))
    code, out = _check(repo)
    assert code == 0, out


def test_a_field_named_like_an_annotation_is_still_compared(tmp_path):
    """Inside `properties` a key is a field's NAME. work_order_intent has a field called
    `title`; a rule that tightens it must not be skipped as if it were an annotation."""
    def schema(max_length):
        return {"type": "object", "properties": {"data": {"type": "object", "allOf": [
            {"if": {"required": ["urgent"]},
             "then": {"properties": {"title": {"type": "string", "maxLength": max_length}}}}]}}}
    repo = _released(tmp_path, schema(200))
    _write(repo, "released.schema.json", schema(20))
    code, out = _check(repo)
    assert code == 1, out


def test_a_const_value_is_compared_as_data(tmp_path):
    """`const` holds a value, not a schema: a key in it named `description` is data."""
    def schema(value):
        return {"type": "object", "properties": {"data": {"type": "object", "allOf": [
            {"if": {"properties": {"kind": {"const": {"description": value}}}}, "then": {"required": ["why"]}}]}}}
    repo = _released(tmp_path, schema("a"))
    _write(repo, "released.schema.json", schema("b"))
    code, out = _check(repo)
    assert code == 1, out


BASE = {"type": "object", "properties": {"data": {"type": "object", "properties": {
    "kind": {"type": "string"}}}}}
COND = {"if": {"properties": {"kind": {"const": "a"}}, "required": ["kind"]}, "then": {"required": ["why"]}}


@pytest.mark.parametrize("keyword,released,tree,blocks", [
    # if/then/else directly on the subschema, not inside an allOf.
    ("if", {}, COND, True),
    ("if", COND, {}, False),
    ("if", COND, {**COND, "else": {"required": ["other"]}}, True),
    # not
    ("not", {}, {"not": {"required": ["legacy"]}}, True),
    ("not", {"not": {"required": ["legacy"]}}, {}, False),
    # anyOf: alternatives. Losing one narrows; gaining one widens; a new anyOf is a new rule.
    ("anyOf", {}, {"anyOf": [{"required": ["a"]}, {"required": ["b"]}]}, True),
    ("anyOf", {"anyOf": [{"required": ["a"]}, {"required": ["b"]}]}, {"anyOf": [{"required": ["a"]}]}, True),
    ("anyOf", {"anyOf": [{"required": ["a"]}]}, {"anyOf": [{"required": ["a"]}, {"required": ["b"]}]}, False),
    # oneOf: gaining an alternative can make a payload match two.
    ("oneOf", {"oneOf": [{"required": ["a"]}]}, {"oneOf": [{"required": ["a"]}, {"required": ["b"]}]}, True),
    ("oneOf", {"oneOf": [{"required": ["a"]}, {"required": ["b"]}]}, {"oneOf": [{"required": ["b"]}, {"required": ["a"]}]}, False),
])
def test_each_composition_keyword(tmp_path, keyword, released, tree, blocks):
    def data(extra):
        out = json.loads(json.dumps(BASE))
        out["properties"]["data"].update(extra)
        return out
    repo = _released(tmp_path, data(released))
    _write(repo, "released.schema.json", data(tree))
    code, out = _check(repo)
    assert code == (1 if blocks else 0), out
