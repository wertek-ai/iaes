"""mapping/ holds drafts. This keeps them drafts, and keeps the tag map honest.

Two things can go wrong with a draft, and both have happened in this
repository. It can claim an address nobody serves: the first version of
target-systems.draft.json declared an $id that returned 404. And it can become
normative by where it sits: every schema/*.schema.json travels in a
specification release as normative (tools/build_release_manifest.py), so a
draft schema saved there would be published as part of the standard without
anyone deciding it.

The tag map is also a contract with the published schemas, and copies none of
their rules. So the check that its example is coherent is to build, from every
tag, the event that tag would produce, and validate that event against the
published schema.
"""

import copy
import fnmatch
import importlib.util
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

MAPPING = ROOT / "mapping"
TAG_MAP_SCHEMA = MAPPING / "v1" / "tag-map.draft.schema.json"
TAG_MAP_EXAMPLE = MAPPING / "v1" / "examples" / "tag-map.example.json"

jsonschema = pytest.importorskip("jsonschema")


def _manifest_module():
    spec = importlib.util.spec_from_file_location(
        "build_release_manifest", ROOT / "tools" / "build_release_manifest.py"
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def mapping_files():
    return sorted(p.relative_to(ROOT).as_posix() for p in MAPPING.rglob("*.json"))


def normative_by_place(rel, mod):
    """True when a file at this path would be released as normative."""
    return rel in mod.NORMATIVE or any(fnmatch.fnmatch(rel, g) for g in mod.NORMATIVE_GLOBS)


class TestMappingStaysADraft:
    def test_there_is_something_to_check(self):
        assert "mapping/v1/target-systems.draft.json" in mapping_files()
        assert "mapping/v1/tag-map.draft.schema.json" in mapping_files()

    @pytest.mark.parametrize("rel", mapping_files())
    def test_no_file_claims_a_canonical_address(self, rel):
        assert "$id" not in _load(ROOT / rel), (
            f"{rel} declares an $id: a canonical URI is only declared once something serves it"
        )

    @pytest.mark.parametrize("rel", mapping_files())
    def test_a_declared_status_says_draft(self, rel):
        status = _load(ROOT / rel).get("status")
        if status is None:
            return
        assert status.get("state") == "draft", rel
        assert status.get("normative") is False, rel
        assert status.get("binding") is False, rel

    @pytest.mark.parametrize("rel", mapping_files())
    def test_no_file_is_released_as_normative(self, rel):
        assert not normative_by_place(rel, _manifest_module()), (
            f"{rel} would travel in a specification release as normative"
        )

    def test_the_check_catches_a_draft_saved_in_schema(self):
        # Proves the check above can fail: the same file, one directory over.
        assert normative_by_place("schema/tag-map.draft.schema.json", _manifest_module())

    def test_no_draft_sits_where_releases_are_made(self):
        # The other half: a draft copied into the normative places would not be
        # under mapping/, so the checks above would never see it.
        mod = _manifest_module()
        released = sorted({n for n in mod.NORMATIVE if n.endswith(".json") and (ROOT / n).exists()}
                          | {p.relative_to(ROOT).as_posix() for g in mod.NORMATIVE_GLOBS for p in ROOT.glob(g)})
        assert released, "the normative places hold no JSON: the check below would prove nothing"
        for rel in released:
            doc = _load(ROOT / rel)
            assert "draft" not in Path(rel).name, rel
            status = doc.get("status") if isinstance(doc.get("status"), dict) else {}
            assert status.get("state") != "draft" and status.get("normative") is not False, rel

    def test_the_tag_map_names_its_gaps(self):
        gaps = " ".join(_load(TAG_MAP_SCHEMA)["status"]["known_gaps"])
        for gap in ("No importer", "No identity binding beyond asset_id", "Only two of the eight"):
            assert gap in gaps, gap


@pytest.fixture(scope="module")
def tag_map_validator():
    schema = _load(TAG_MAP_SCHEMA)
    jsonschema.Draft202012Validator.check_schema(schema)
    return jsonschema.Draft202012Validator(schema)


@pytest.fixture
def example():
    return copy.deepcopy(_load(TAG_MAP_EXAMPLE))


def _errors(validator, instance):
    return list(validator.iter_errors(instance))


def repeated_addresses(tag_map):
    """The rule the schema states and cannot enforce: a tag or node appears once."""
    seen, repeated = set(), []
    for entry in tag_map["tags"]:
        node = entry.get("node")
        key = entry["tag"] if node is None else (
            node["namespace_uri"], node["identifier"], node.get("identifier_type", "string"))
        if key in seen:
            repeated.append(key)
        seen.add(key)
    return repeated


class TestTheTagMapShape:
    def test_the_example_is_valid(self, tag_map_validator, example):
        assert _errors(tag_map_validator, example) == []

    def test_the_example_names_each_tag_once(self, example):
        assert repeated_addresses(example) == []

    def test_a_repeated_node_is_found(self, example):
        twin = copy.deepcopy(example["tags"][0])
        twin["asset"]["asset_id"] = "EXAMPLE-OTHER"
        example["tags"].append(twin)
        assert repeated_addresses(example) == [("urn:example:blower-controller", "Blower01.Vibration.Velocity", "string")]

    def test_a_string_and_a_numeric_identifier_are_two_nodes(self, example):
        first, second = example["tags"][0], copy.deepcopy(example["tags"][0])
        first["node"]["identifier"] = second["node"]["identifier"] = "42"
        second["node"]["identifier_type"] = "numeric"
        example["tags"].append(second)
        assert repeated_addresses(example) == []

    def test_a_string_identifier_left_implicit_is_the_same_node(self, example):
        twin = copy.deepcopy(example["tags"][0])
        twin["node"]["identifier_type"] = "string"
        example["tags"].append(twin)
        assert len(repeated_addresses(example)) == 1

    def test_the_example_declares_the_current_specification(self, example):
        from iaes import SPEC_VERSION

        assert example["iaes_spec_version"] == ".".join(SPEC_VERSION.split(".")[:2])

    def test_the_example_covers_both_kinds(self, example):
        assert {t["emits"] for t in example["tags"]} == {"asset.measurement", "asset.state"}

    @pytest.mark.parametrize("break_it", [
        pytest.param(lambda m: m["tags"][0]["measurement"].pop("unit"), id="measurement without unit"),
        pytest.param(lambda m: m["tags"][0]["measurement"].pop("measurement_type"), id="measurement without type"),
        pytest.param(lambda m: m["tags"][0].pop("measurement"), id="measurement tag without measurement"),
        pytest.param(lambda m: m["tags"][0].update(state={"map": {"1": {"state": "up"}}}), id="measurement tag with a state"),
        pytest.param(lambda m: m["tags"][2].pop("state"), id="state tag without state"),
        pytest.param(lambda m: m["tags"][2].update(scale={"factor": 2}), id="state tag with a scale"),
        pytest.param(lambda m: m["tags"][2].update(measurement={"measurement_type": "x", "unit": "y"}), id="state tag with a measurement"),
        pytest.param(lambda m: m["tags"][2]["state"]["map"]["1"].pop("state"), id="state entry without state"),
        pytest.param(lambda m: m["tags"][2]["state"]["map"]["1"].update(reason="x"), id="state entry with a per-transition field"),
        pytest.param(lambda m: m["tags"][2]["state"].update(map={}), id="empty state map"),
        pytest.param(lambda m: m["tags"][0].update(emits="asset.health"), id="emits a type it cannot cover"),
        pytest.param(lambda m: m["tags"][0].update(tag="Blower01.Vibration.Velocity"), id="both tag and node"),
        pytest.param(lambda m: m["tags"][0].pop("node"), id="neither tag nor node"),
        pytest.param(lambda m: (m["tags"][0].pop("node"), m["tags"][0].update(tag="")), id="empty tag"),
        pytest.param(lambda m: m["tags"][0]["node"].pop("namespace_uri"), id="node without namespace uri"),
        pytest.param(lambda m: m["tags"][0]["node"].update(namespace_index=2), id="node by namespace index"),
        pytest.param(lambda m: m["tags"][2].update(sampling={"deadband": 1}), id="state tag with a deadband"),
        pytest.param(lambda m: m["tags"][0].update(sampling={}), id="empty sampling"),
        pytest.param(lambda m: m["tags"][0].update(sampling={"interval_s": 0}), id="zero interval"),
        pytest.param(lambda m: m["tags"][0].update(on_bad_quality="send"), id="send a doubtful value"),
        pytest.param(lambda m: m["tags"][0]["node"].update(identifier_type="banana"), id="unknown identifier type"),
        pytest.param(lambda m: m["tags"][0]["asset"].pop("asset_id"), id="asset without asset_id"),
        pytest.param(lambda m: m["tags"][0].update(word_order="big"), id="unknown word order"),
        pytest.param(lambda m: m["tags"][0].update(scale={}), id="empty scale"),
        pytest.param(lambda m: m["tags"][0].update(unexpected=1), id="unknown tag field"),
        pytest.param(lambda m: m.update(iaes_spec_version="2.1.1"), id="three-number spec version"),
        pytest.param(lambda m: m.update(iaes_spec_version="2.01"), id="spec version with a leading zero"),
        pytest.param(lambda m: m.update(tags=[]), id="no tags"),
        pytest.param(lambda m: m["source"].pop("system"), id="source without system"),
    ])
    def test_a_broken_map_is_refused(self, tag_map_validator, example, break_it):
        break_it(example)
        assert _errors(tag_map_validator, example) != []

    def test_an_opaque_tag_instead_of_a_node(self, tag_map_validator, example):
        entry = example["tags"][0]
        entry.pop("node")
        entry["tag"] = "40001"
        assert _errors(tag_map_validator, example) == []

    def test_a_state_tag_may_set_its_interval(self, tag_map_validator, example):
        example["tags"][2]["sampling"] = {"interval_s": 1}
        assert _errors(tag_map_validator, example) == []

    def test_datatype_is_free(self, tag_map_validator, example):
        example["tags"][0]["datatype"] = "LREAL"
        assert _errors(tag_map_validator, example) == []


def _sample_raw(tag):
    return 123 if tag["emits"] == "asset.measurement" else None


class TestTheExampleBuildsValidEvents:
    """Each tag of the example, given a value, becomes an event the published schema accepts."""

    def test_each_measurement_tag(self, example):
        from iaes import AssetMeasurement, validate

        tags = [t for t in example["tags"] if t["emits"] == "asset.measurement"]
        assert tags
        for tag in tags:
            scale = tag.get("scale", {})
            value = _sample_raw(tag) * scale.get("factor", 1) + scale.get("offset", 0)
            event = AssetMeasurement(value=value, **tag["asset"], **tag["measurement"]).to_dict()
            validate(event)

    def test_each_state_entry(self, example):
        from iaes import AssetState, validate

        pairs = [(t["asset"], e) for t in example["tags"] if t["emits"] == "asset.state"
                 for e in t["state"]["map"].values()]
        assert pairs
        for asset, entry in pairs:
            event = AssetState(timestamp=datetime(2026, 12, 22, tzinfo=timezone.utc),
                               **asset, **entry).to_dict()
            validate(event)

    def test_the_example_does_not_call_every_stop_unplanned(self, example):
        # A copied example is a lesson. One that maps every stop to one branch
        # teaches the integrator to call scheduled stops failures; this one
        # takes both branches from a signal that knows them.
        kinds = {e.get("down_kind") for t in example["tags"] if t["emits"] == "asset.state"
                 for e in t["state"]["map"].values() if e["state"] == "down"}
        assert kinds == {"planned", "unplanned"}

    def test_a_down_without_down_kind_would_be_refused(self, example):
        # The draft copies none of asset.state's rules; this proves the check
        # above is what catches an entry the published schema refuses.
        from iaes import AssetState, ValidationError, validate

        entry = {"state": "down"}
        event = AssetState(timestamp=datetime(2026, 12, 22, tzinfo=timezone.utc),
                           asset_id="EXAMPLE-BLOWER-01", **entry).to_dict()
        with pytest.raises(ValidationError):
            validate(event)
