"""The specification must agree with the code it specifies, and with itself.

Three drifts happened without anyone deciding they should, and none of them was
reported by anything:

  - the document titled itself v1.3 while its body described 1.4 and both SDKs
    emitted spec_version "1.4";
  - the canonical envelope example declared asset.health and pointed dataschema
    at asset.measurement, contradicting the derivation rule that example exists
    to demonstrate;
  - two references sent the reader to documents that do not exist -- one of them
    a path inside a private repository.

Each is mechanical, so each is checked mechanically. A specification that
contradicts its own packages is worse than an out-of-date one, because a reader
has no way to tell which half is true.
"""

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SPEC = ROOT / "IAES_SPEC.md"


def spec_text():
    return SPEC.read_text(encoding="utf-8")


def version_history():
    """The `### Version history` section only, up to the next heading.

    Anchored to the section, not to the shape of a row: `| 2.1 |` also opens a
    row of the failure-mode table (`| 2.1 | Overheating |`), so a regex over the
    whole document found a "2.1 history row" that does not exist.
    """
    text = spec_text()
    m = re.search(r"^### Version history[^\n]*\n(.*?)(?=^#{1,3} )", text, re.M | re.S)
    assert m, "IAES_SPEC.md has no '### Version history' section"
    return m.group(1)


def spec_version():
    """The full version the specification titles itself, in one place."""
    title = spec_text().splitlines()[0]
    return re.search(r"v(\d+\.\d+)\s*$", title).group(1)


def spec_major():
    """The major the specification titles itself, derived in one place.

    Every check that needs it reads it from here. It used to be written into
    each check as `v1`, which made the version rule live in five places and
    guaranteed that a major bump would leave some of them behind — which is
    exactly what happened when 2.0 was cut.
    """
    return re.search(r"v(\d+)\.\d+\s*$", spec_text().split("\n", 1)[0]).group(1)


class TestSpecDeclaresTheVersionTheCodeEmits(unittest.TestCase):
    def _spec_version_from_sdk(self):
        # The Python SDK is the reference; the TS SDK is checked against it
        # elsewhere. Read the constant rather than importing, so this test does
        # not depend on the package being installed.
        src = (ROOT / "src" / "iaes" / "envelope.py").read_text(encoding="utf-8")
        m = re.search(r'^SPEC_VERSION\s*=\s*["\']([^"\']+)["\']', src, re.M)
        self.assertIsNotNone(m, "SPEC_VERSION not found in the Python SDK")
        return m.group(1)

    def test_title_matches_the_emitted_spec_version(self):
        version = self._spec_version_from_sdk()
        title = spec_text().split("\n", 1)[0]
        self.assertIn(
            f"v{version}", title,
            f"the document titles itself differently from what events declare "
            f"(SDK emits spec_version {version!r}); title was: {title!r}",
        )

    def test_footer_matches_the_title(self):
        text = spec_text()
        title_v = re.search(r"v(\d+\.\d+)\s*$", text.split("\n", 1)[0])
        footer_v = re.search(r"\*IAES v(\d+\.\d+) —", text)
        self.assertIsNotNone(title_v, "no version in the title")
        self.assertIsNotNone(footer_v, "no version in the footer")
        self.assertEqual(title_v.group(1), footer_v.group(1))

    def test_version_history_is_in_order(self):
        # A row out of order is how the 1.4 entry hid between 1.2 and 1.3.
        rows = re.findall(r"^\| (\d+\.\d+) \| [A-Z][a-z]+ \d{4} \|", version_history(), re.M)
        self.assertGreater(len(rows), 3, "the version history parsed to almost nothing")
        as_numbers = [tuple(int(p) for p in v.split(".")) for v in rows]
        self.assertEqual(as_numbers, sorted(as_numbers),
                         f"version history is out of order: {rows}")

    def test_the_history_records_the_current_version(self):
        version = self._spec_version_from_sdk()
        self.assertRegex(version_history(), rf"(?m)^\| {re.escape(version)} \|",
                         f"version {version} has no row in the version history")


class TestExamplesObeyTheRulesTheyDemonstrate(unittest.TestCase):
    def test_every_dataschema_matches_its_own_event_type(self):
        # dataschema is derivable from event_type: the spec says so, and both
        # SDKs derive it. An example where they disagree teaches the opposite.
        text = spec_text()
        blocks = re.findall(r"```jsonc?\n(.*?)```", text, re.S)
        checked = 0
        for block in blocks:
            et = re.search(r'"event_type"\s*:\s*"([^"]+)"', block)
            ds = re.search(r'"dataschema"\s*:\s*"([^"]+)"', block)
            if not (et and ds):
                continue
            checked += 1
            self.assertEqual(
                # Derived, not written here. Hardcoding `v1` made this the
                # fifth place the version rule lived, and it went stale the
                # moment 2.0 was cut.
                ds.group(1), f"https://iaes.dev/schema/v{spec_major()}/{et.group(1)}",
                f"example declares {et.group(1)} but points dataschema elsewhere",
            )
        self.assertGreater(checked, 0, "no example carries both fields — did the check stop finding them?")

    def test_examples_use_published_event_types_or_a_namespaced_custom_one(self):
        published = {p.stem.replace("-", ".") for p in (ROOT / "schema").glob("*.schema.json")}
        published.discard("iaes.envelope")
        for block in re.findall(r"```jsonc?\n(.*?)```", spec_text(), re.S):
            for et in re.findall(r'"event_type"\s*:\s*"([^"]+)"', block):
                if et in published:
                    continue
                self.assertRegex(et, r"^[a-z][a-z0-9_]*\.[a-z][a-z0-9_.]*$",
                                 f"example event_type {et!r} is neither published nor well-formed")


class TestTheSpecOnlyPointsAtThingsAReaderCanReach(unittest.TestCase):
    def test_no_reference_to_a_missing_local_document(self):
        # Markdown links and bare backticked filenames both count: the
        # architecture reference that 404'd was a backticked name, not a link.
        text = spec_text()
        named = set(re.findall(r"`([A-Za-z0-9_\-]+\.md)`", text))
        named |= {m for m in re.findall(r"\]\(([A-Za-z0-9_\-./]+\.md)\)", text)}
        missing = sorted(n for n in named if not (ROOT / n).exists())
        self.assertEqual(missing, [], "the specification points at documents that do not exist here")

    def test_no_reference_into_a_private_repository(self):
        # `skills/` is a directory of the private monorepo. A reader following
        # it finds nothing and cannot tell the destination was never public.
        for pattern in (r"skills/", r"visiondiag/", r"wertek_platform/", r"wertek_admin/"):
            self.assertNotRegex(spec_text(), pattern,
                                f"the public specification references {pattern!r}, which is private")


class TestTheCanonicalUriMatchesTheMajor(unittest.TestCase):
    """The specification cannot tell a producer to point at another major.

    IAES 2.0 shipped for a moment with its title at 2.0, its SDK emitting
    `/schema/v2/`, and its Producer Guidelines still saying "the schema for a
    published event type is always https://iaes.dev/schema/v1/<event_type>".
    An implementer following the specification would have emitted
    `spec_version: "2.0"` with a v1 `dataschema` -- the crossing of majors that
    rfc/IAES-RFC-008.md exists to forbid.

    The release accounting gate was green over it, correctly: every normative
    change had an Accepted decision behind it. What it cannot see is whether
    two normative lines inside one change agree. That is this.

    The version history is exempt by construction: it describes what earlier
    releases did, and 2.0's own row says the v1 URIs keep resolving, which is
    the rule rather than a violation of it.
    """

    def test_the_guidelines_name_the_current_major(self):
        spec = (ROOT / "IAES_SPEC.md").read_text(encoding="utf-8")
        major = re.search(r"v(\d+)\.\d+\s*$", spec.split("\n", 1)[0]).group(1)

        offenders = []
        in_history = False
        for number, line in enumerate(spec.split("\n"), 1):
            if line.startswith("## Version History"):
                in_history = True
            elif in_history and line.startswith("## "):
                in_history = False
            if in_history or line.lstrip().startswith("|"):
                continue
            for found in re.findall(r"https://iaes\.dev/schema/v(\d+)/", line):
                if found != major:
                    offenders.append(f"line {number}: v{found} (spec is v{major})")

        self.assertEqual(offenders, [], (
            "the specification titles itself v%s and points at another major:\n  %s\n"
            "A producer following this would cross majors, which "
            "rfc/IAES-RFC-008.md forbids." % (major, "\n  ".join(offenders))))


#: The four packages GOVERNANCE.md §3.1 versions in lockstep, and the file that
#: carries each one's version.
FAMILY = {
    "@iaes/sdk": "npm/package.json",
    "node-red-contrib-iaes": "node-red/package.json",
    "n8n-nodes-iaes": "n8n-nodes/package.json",
    "iaes": "pyproject.toml",
}


def package_versions(root=ROOT):
    """The version each of the four packages declares, read from its own file.

    pyproject.toml is read by its `[project]` table's `version` line rather than
    with tomllib, which Python 3.9 and 3.10 lack and this package supports.
    """
    out = {}
    for name, rel in FAMILY.items():
        path = root / rel
        if rel.endswith(".toml"):
            table = re.search(r"^\[project\]\s*$(.*?)(?=^\[|\Z)", path.read_text(encoding="utf-8"), re.M | re.S)
            assert table, f"{rel} has no [project] table"
            m = re.search(r'^version\s*=\s*"([^"]+)"\s*$', table.group(1), re.M)
            assert m, f"{rel} [project] has no version"
            out[name] = m.group(1)
        else:
            out[name] = json.loads(path.read_text(encoding="utf-8"))["version"]
    return out


def lockstep_problems(versions, spec):
    """What breaks GOVERNANCE.md §3.1 in a set of package versions.

    The rule, as §3.1 writes it: the four move together, even when only one
    changed; the first two numbers are the specification they implement; the
    third counts releases of the packages and moves without the specification
    moving. So adding a node for a type the specification already publishes is
    2.1.0 -> 2.1.1, never 2.2.0: a 2.2 would claim an IAES 2.2 that does not
    exist. Build metadata after a `+` cannot carry the count (§3.1, last
    paragraph), so a version is exactly three numbers.
    """
    problems = []
    for name, version in sorted(versions.items()):
        if not re.fullmatch(r"\d+\.\d+\.\d+", version):
            problems.append(f"{name} {version} is not MAJOR.MINOR.PATCH")
        elif ".".join(version.split(".")[:2]) != spec:
            problems.append(f"{name} {version} claims IAES {'.'.join(version.split('.')[:2])}; "
                            f"the specification is {spec}")
    if len(set(versions.values())) > 1:
        problems.append("the four are not in lockstep: " +
                        ", ".join(f"{n} {v}" for n, v in sorted(versions.items())))
    return problems


class TestTheFourPackagesMoveTogether(unittest.TestCase):
    """GOVERNANCE.md §3.1 was checked for one package of four.

    npm/test/version.test.js held @iaes/sdk's first two numbers to SPEC_VERSION,
    and the Python User-Agent was held to npm's version. Nothing read the
    Node-RED or n8n version, and nothing said that the four agree, which is the
    half of the rule a release that changes only the nodes (2.1.1) can break.
    """

    def test_the_four_declare_one_version_that_carries_the_specification(self):
        versions = package_versions()
        self.assertEqual(set(versions), set(FAMILY), "a package of the family was not read")
        self.assertEqual(lockstep_problems(versions, spec_version()), [])

    def test_one_package_moved_alone_fails(self):
        self.assertTrue(any("lockstep" in p for p in lockstep_problems(
            {"@iaes/sdk": "2.1.0", "node-red-contrib-iaes": "2.1.1",
             "n8n-nodes-iaes": "2.1.1", "iaes": "2.1.0"}, "2.1")))

    def test_a_minor_for_a_package_change_fails(self):
        # The four agree, and still claim a specification that does not exist.
        problems = lockstep_problems({n: "2.2.0" for n in FAMILY}, "2.1")
        self.assertEqual(len(problems), 4, problems)
        self.assertTrue(all("claims IAES 2.2" in p for p in problems), problems)

    def test_build_metadata_and_short_versions_fail(self):
        self.assertTrue(lockstep_problems({n: "2.1.0+1" for n in FAMILY}, "2.1"))
        self.assertTrue(lockstep_problems({n: "2.1" for n in FAMILY}, "2.1"))

    def test_a_platform_release_passes(self):
        self.assertEqual(lockstep_problems({n: "2.1.7" for n in FAMILY}, "2.1"), [])

    def test_the_pyproject_reader_agrees_with_tomllib(self):
        try:
            import tomllib
        except ImportError:
            self.skipTest("tomllib is Python 3.11+; the reader exists for 3.9 and 3.10")
        real = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["version"]
        self.assertEqual(package_versions()["iaes"], real)

    def test_the_reader_takes_the_version_of_the_project_table_only(self):
        import shutil
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for rel in FAMILY.values():
                (root / rel).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy(ROOT / rel, root / rel)
            text = (root / "pyproject.toml").read_text(encoding="utf-8")
            # Another table's version, before and after [project], must not be read.
            (root / "pyproject.toml").write_text(
                '[tool.decoy]\nversion = "9.9.9"\n\n' + text + '\n[tool.after]\nversion = "8.8.8"\n',
                encoding="utf-8")
            self.assertEqual(package_versions(root)["iaes"], package_versions()["iaes"])


class TestEveryVersionSurfaceAgrees(unittest.TestCase):
    """The version rule was enforced where it was measured and stale where it
    was not.

    Cutting 2.0 left eleven stale claims, and seven of them lived where no
    guard runs: the n8n node package has no tests, the lockfiles are read by
    nothing, `surface.json`'s version field had no reader, and the Python
    client's User-Agent was checked with a substring assertion that cannot see
    a number. The two surfaces that did have guards -- the specification's
    title and the TypeScript SDK's version -- were correct.

    So these are the readers those surfaces did not have.
    """

    def test_the_sdk_profile_names_the_current_specification(self):
        """rfc/IAES-RFC-008.md prescribed this and the cut did not do it:
        surface.json still said 1.4 while declaring itself the profile of 2.0."""
        surface = json.loads((ROOT / "surface.json").read_text(encoding="utf-8"))
        self.assertEqual(
            surface["iaes_spec_version"], spec_version(),
            "surface.json declares a different specification version than the "
            "specification does",
        )

    def test_every_package_lock_agrees_with_its_package(self):
        """A lockfile saying 1.4.0 inside a 2.0.0 package installs the wrong
        SDK -- and therefore the wrong SPEC_VERSION -- with nothing reporting
        it."""
        for pkg in ("npm", "node-red", "n8n-nodes"):
            manifest = json.loads((ROOT / pkg / "package.json").read_text(encoding="utf-8"))
            lock_path = ROOT / pkg / "package-lock.json"
            if not lock_path.exists():
                continue
            lock = json.loads(lock_path.read_text(encoding="utf-8"))
            self.assertEqual(lock["version"], manifest["version"],
                             f"{pkg}/package-lock.json is out of step with its package.json")
            declared = lock.get("packages", {}).get("", {}).get("dependencies", {})
            for name, spec in (manifest.get("dependencies") or {}).items():
                self.assertEqual(declared.get(name), spec,
                                 f"{pkg} locks {name} at {declared.get(name)}, "
                                 f"package.json asks for {spec}")

    def test_both_clients_report_the_published_version(self):
        """npm had this guard and Python did not: its assertion was
        `assertIn("iaes-python-sdk", ua)`, a substring, blind to the number."""
        published = json.loads((ROOT / "npm" / "package.json").read_text(encoding="utf-8"))["version"]
        ts = (ROOT / "npm" / "src" / "client.ts").read_text(encoding="utf-8")
        py = (ROOT / "src" / "iaes" / "client.py").read_text(encoding="utf-8")
        self.assertIn(published, ts, "the TypeScript User-Agent does not carry the published version")
        for match in re.findall(r"iaes-python-sdk/([0-9][^\"']*)", py):
            self.assertEqual(match, published,
                             "the Python User-Agent would lie about which SDK made the request")

    def test_no_shipped_node_hardcodes_a_major(self):
        r"""Both validate nodes hardcoded `^1\.` and shipped as 2.0.0, so each
        rejected every event the SDK beside it produces. Node-RED was fixed
        first; n8n was found by review, because it has no tests at all."""
        offenders = []
        for pattern in ("node-red/nodes/*.js", "n8n-nodes/nodes/**/*.ts"):
            for path in ROOT.glob(pattern):
                text = path.read_text(encoding="utf-8")
                for hit in re.findall(r"\^\?\d+\+\.", text):
                    offenders.append(f"{path.relative_to(ROOT)}: {hit}")
        self.assertEqual(offenders, [], (
            "a shipped node hardcodes a specification major instead of deriving "
            "it from the SDK's SPEC_VERSION:\n  " + "\n  ".join(offenders)))

    def test_every_example_block_declares_the_current_version(self):
        """The canonical envelope example in a 2.0 document said 1.3, with a
        v2 dataschema beside it. A reader copying it emits an event the 2.0
        envelope rejects."""
        for block in re.findall(r"```jsonc?\n(.*?)```", spec_text(), re.S):
            for declared in re.findall(r'"spec_version"\s*:\s*"([^"]+)"', block):
                self.assertEqual(
                    declared, spec_version(),
                    "an example in the specification declares a different "
                    "version than the specification itself",
                )

if __name__ == "__main__":
    unittest.main()
