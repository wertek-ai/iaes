#!/usr/bin/env python3
"""Enforce the IAES compatibility policy on every schema change.

GOVERNANCE.md §4 declares BACKWARD compatibility as the default mode: a consumer
built for version N must be able to read events produced against N-1. That is a
promise to implementers, and a promise nobody checks is a wish. This is the
check.

It compares the schemas in the working tree against a baseline (by default the
schemas as published on the last release) and fails when it finds a change that
§4.2 classifies as MAJOR. It does not judge intent: a MAJOR change is legitimate,
it just cannot ship as a MINOR release. To ship one, bump the major version and
pass --allow-major.

    python tools/check_schema_compat.py --baseline <git-ref>
    python tools/check_schema_compat.py --baseline HEAD~1 --allow-major

A schema that is in no release yet (absent at the last `spec-v*` tag reachable
from HEAD) is still compared, and its narrowings are reported, but they do not
block: the promise is between releases, and no consumer was built against a
schema that was never released. Without a release tag the guard fails closed
and judges every schema as released.

What it reads: properties, items, additionalProperties and definitions, and the
composition keywords (allOf, if/then/else, not, anyOf, oneOf). A composed rule
that is new or different is treated as narrowing, since proving it wider is a
containment problem this guard does not solve; one that is gone widens. What it
does NOT read, and so cannot guard: a NEW property whose constraints narrow a
field payloads already carried (asset.state's spec_version and content_hash are
of that kind; adding an optional field is MINOR, and the guard cannot tell the
two apart), const, $ref targets, patternProperties, propertyNames,
dependentRequired/dependentSchemas, prefixItems and contains.

Exit codes: 0 compatible, 1 breaking change found, 2 usage or IO error.

Deliberately written without dependencies: it has to run in CI before anything
is installed, and a guard that needs a toolchain is a guard that gets skipped.
"""

import argparse
import json
import os
import re
import subprocess
import sys

SCHEMA_DIR = "schema"
SPEC_FILE = "IAES_SPEC.md"


# --------------------------------------------------------------------------- #
# Reading the baseline
# --------------------------------------------------------------------------- #

def read_at_ref(ref, path):
    """File content at a git ref, or None if it did not exist there."""
    try:
        out = subprocess.run(
            ["git", "show", "%s:%s" % (ref, path)],
            capture_output=True, check=True,
        )
        return json.loads(out.stdout.decode("utf-8"))
    except subprocess.CalledProcessError:
        return None
    except json.JSONDecodeError as e:
        fail_hard("baseline %s:%s is not valid JSON (%s)" % (ref, path, e))


def fail_hard(msg):
    print("ERROR: %s" % msg, file=sys.stderr)
    sys.exit(2)


# --------------------------------------------------------------------------- #
# The checks. One function per rule in GOVERNANCE.md §4.2.
# --------------------------------------------------------------------------- #

def walk(old, new, path, breaks, declared=""):
    """Recursively compare two schema fragments and collect breaking changes.

    `declared` is the specification text, used to check whether a §5.1
    exception was actually claimed in writing.
    """
    if not isinstance(old, dict) or not isinstance(new, dict):
        return

    here = path or "(root)"

    # §4.2 — Changing the canonical $id of a schema.
    #
    # §5.1 allows correcting an identity that NEVER resolved, as a defect
    # correction. Three of its four conditions are human judgement and stay
    # that way. The second one is not: "the correction is announced in the
    # version history, naming the old and the new URI" — that is a fact about
    # the document, so the guard checks it instead of taking somebody's word.
    #
    # An exception nobody can claim is the same as no exception: it would leave
    # the pull request that applies it permanently red, and teach people to
    # reach for --allow-major, which silences everything.
    if old.get("$id") and new.get("$id") and old["$id"] != new["$id"]:
        # One base change applied to eight files is announced once, as a base
        # change. Requiring the full per-schema URI would demand eight
        # near-identical lines and teach people to pad the history.
        def _announced(a, b):
            if a in declared and b in declared:
                return True
            a_base, _, a_slug = a.rpartition("/")
            b_base, _, b_slug = b.rpartition("/")
            same_schema = a_slug == b_slug and a_slug != ""
            return same_schema and (a_base + "/") in declared and (b_base + "/") in declared

        announced = _announced(old["$id"], new["$id"])
        if not announced:
            breaks.append((
                here,
                "canonical $id changed",
                "%s -> %s" % (old["$id"], new["$id"]),
                "MAJOR. If GOVERNANCE.md 5.1 applies (an identity that never "
                "resolved), announce it in the version history naming BOTH "
                "URIs — the other three conditions of 5.1 are yours to judge",
            ))

    # §4.2 — Making an optional field required.
    old_req = set(old.get("required") or [])
    new_req = set(new.get("required") or [])
    for field in sorted(new_req - old_req):
        breaks.append((
            here, "field became required", field,
            "a producer that omitted it now fails validation",
        ))

    # §4.2 — Removing or renaming a field.
    old_props = old.get("properties") or {}
    new_props = new.get("properties") or {}
    for field in sorted(set(old_props) - set(new_props)):
        breaks.append((
            here, "field removed", field,
            "a consumer reading it now finds nothing; a rename looks identical "
            "to a removal from the outside",
        ))

    for field in sorted(set(old_props) & set(new_props)):
        o, n = old_props[field], new_props[field]
        if isinstance(o, dict) and isinstance(n, dict):
            check_property(o, n, "%s.%s" % (here, field), breaks)
            walk(o, n, "%s.%s" % (here, field), breaks, declared)

    # Nested subschemas that are not properties.
    for key in ("items", "additionalProperties", "$defs", "definitions"):
        o, n = old.get(key), new.get(key)
        if isinstance(o, dict) and isinstance(n, dict):
            if key in ("$defs", "definitions"):
                for name in sorted(set(o) & set(n)):
                    if isinstance(o[name], dict) and isinstance(n[name], dict):
                        walk(o[name], n[name], "%s.%s.%s" % (here, key, name), breaks, declared)
                for name in sorted(set(o) - set(n)):
                    breaks.append((
                        here, "definition removed", "%s.%s" % (key, name),
                        "anything that referenced it can no longer resolve",
                    ))
            else:
                walk(o, n, "%s.%s" % (here, key), breaks, declared)

    check_combinators(old, new, here, breaks)


# Keywords that only annotate: changing them changes no verdict. Stripped before
# two composed subschemas are compared, so a reworded description inside an
# if/then is not reported as a new rule.
ANNOTATIONS = frozenset(("description", "title", "examples", "$comment", "default"))


# Keywords whose value is a map from NAMES to subschemas. Inside them a key is a
# field's name, not a keyword: a data field may well be called "title" or
# "description" (maintenance.work_order_intent has a `title`), and stripping it
# by name would hide a change to its constraint.
NAME_MAPS = frozenset(("properties", "patternProperties", "$defs", "definitions", "dependentSchemas"))
# Keywords whose value is data, compared as it is.
LITERALS = frozenset(("const", "enum"))


def _rule(schema):
    """A subschema reduced to what decides validity, as a comparable string."""
    def strip(x):
        if isinstance(x, list):
            return [strip(v) for v in x]
        if not isinstance(x, dict):
            return x
        out = {}
        for k, v in x.items():
            if k in ANNOTATIONS:
                continue
            if k in LITERALS:
                out[k] = v
            elif k in NAME_MAPS and isinstance(v, dict):
                out[k] = {name: strip(sub) for name, sub in v.items()}
            else:
                out[k] = strip(v)
        return out
    return json.dumps(strip(schema), sort_keys=True, ensure_ascii=False)


def check_combinators(old, new, where, breaks):
    """§4.2 — Narrowing by composition: allOf, if/then/else, not, anyOf, oneOf.

    These keywords carry constraints that are not on any one property -- "a down
    state requires down_kind" lives in an allOf of if/then -- so the property
    checks above never see them. Proving that a changed composition is wider
    than the old one is a containment problem between schemas, which a guard
    without dependencies cannot settle. So the rule is the one already applied
    to a changed pattern: a constraint that is new or different is treated as
    narrowing unless proven otherwise; a constraint that is gone widens, which
    §4.1 allows.

    allOf, if/then/else and not ADD constraints: a new or changed one narrows.
    anyOf offers ALTERNATIVES: losing one narrows, gaining one widens -- except
    that an anyOf where there was none is itself a new constraint. oneOf also
    narrows by gaining one, since an instance that matched exactly one
    alternative may now match two, so any change to it narrows.
    """
    # allOf: every member is a constraint of its own. Compared as a multiset,
    # so reordering the members is not a change.
    old_all = [_rule(s) for s in old.get("allOf") or []]
    new_all = [_rule(s) for s in new.get("allOf") or []]
    remaining = list(old_all)
    for rule in new_all:
        if rule in remaining:
            remaining.remove(rule)
        else:
            breaks.append((
                where, "allOf constraint added or changed", rule[:160],
                "a member of allOf is one more rule every payload must pass; "
                "a new or different one cannot be assumed wider",
            ))

    # if/then/else is one rule: the condition and its consequences together.
    old_cond = {k: old[k] for k in ("if", "then", "else") if k in old}
    new_cond = {k: new[k] for k in ("if", "then", "else") if k in new}
    if new_cond and _rule(new_cond) != _rule(old_cond):
        breaks.append((
            where, "conditional (if/then/else) added or changed", _rule(new_cond)[:160],
            "a payload that meets the condition now has to meet a rule it did not",
        ))

    # not: one more thing a payload may not be.
    if "not" in new and ("not" not in old or _rule(new["not"]) != _rule(old["not"])):
        breaks.append((
            where, "'not' added or changed", _rule(new["not"])[:160],
            "a payload that used to pass may be exactly what is now excluded",
        ))

    # anyOf: alternatives.
    if "anyOf" in new:
        if "anyOf" not in old:
            breaks.append((
                where, "anyOf added", "%d alternative(s)" % len(new["anyOf"]),
                "a payload now has to match one of them, where before nothing was asked",
            ))
        else:
            kept = {_rule(s) for s in new["anyOf"]}
            for s in old["anyOf"]:
                if _rule(s) not in kept:
                    breaks.append((
                        where, "anyOf alternative removed or changed", _rule(s)[:160],
                        "a payload that matched only this alternative now matches none",
                    ))

    # oneOf: exclusive alternatives. Any change can reject a valid payload.
    if "oneOf" in new and ("oneOf" not in old or
                           sorted(_rule(s) for s in new["oneOf"]) != sorted(_rule(s) for s in old["oneOf"])):
        breaks.append((
            where, "oneOf added or changed", "%d alternative(s)" % len(new["oneOf"]),
            "losing an alternative rejects what matched it; gaining one can make a "
            "payload match two, which oneOf rejects",
        ))


def check_property(old, new, where, breaks):
    """§4.2 — Narrowing a constraint on a single property."""

    # An open string closed into an enumeration, or an enumeration losing values.
    old_enum, new_enum = old.get("enum"), new.get("enum")
    if new_enum is not None and old_enum is None:
        breaks.append((
            where, "closed into an enumeration", "%d allowed values" % len(new_enum),
            "every value outside the list stops validating — this is the "
            "'unit' case worked through in GOVERNANCE.md 4.2",
        ))
    elif old_enum is not None and new_enum is not None:
        gone = [v for v in old_enum if v not in new_enum]
        if gone:
            breaks.append((
                where, "enumeration values removed", ", ".join(map(str, gone[:6])),
                "producers still sending them now fail",
            ))

    # A pattern added, or replaced by a different one.
    if new.get("pattern") and not old.get("pattern"):
        # Adding a pattern normally narrows. There is one case where it does
        # not: a field that used to be a closed enumeration and is being opened
        # into a shape. Then the question is not "was a pattern added?" but
        # "does everything that used to validate still validate?" — and that is
        # measurable, so it gets measured instead of assumed.
        opened = old_enum is not None and new_enum is None
        still_valid = opened and all(
            isinstance(v, str) and re.match(new["pattern"], v) for v in old_enum
        )
        if not still_valid:
            breaks.append((
                where, "pattern added", new["pattern"],
                "strings that used to be free now have to match"
                + ("; and not every value of the enumeration it replaces matches it"
                   if opened else ""),
            ))
    elif old.get("pattern") and new.get("pattern") and old["pattern"] != new["pattern"]:
        breaks.append((
            where, "pattern changed", "%s -> %s" % (old["pattern"], new["pattern"]),
            "cannot be assumed wider; treat as narrowing unless proven otherwise",
        ))

    # A numeric or length range tightened.
    for key, tighter in (
        ("minimum", lambda o, n: n > o), ("maximum", lambda o, n: n < o),
        ("minLength", lambda o, n: n > o), ("maxLength", lambda o, n: n < o),
        ("minItems", lambda o, n: n > o), ("maxItems", lambda o, n: n < o),
    ):
        o, n = old.get(key), new.get(key)
        if n is not None and (o is None or tighter(o, n)):
            breaks.append((
                where, "%s tightened" % key, "%s -> %s" % (o, n),
                "values that used to pass now fail",
            ))

    # A type narrowed. ["string","null"] -> "string" drops null.
    def as_set(t):
        if t is None:
            return None
        return set(t) if isinstance(t, list) else {t}

    o_t, n_t = as_set(old.get("type")), as_set(new.get("type"))
    if o_t and n_t and (o_t - n_t):
        breaks.append((
            where, "type narrowed", "%s -> %s" % (sorted(o_t), sorted(n_t)),
            "dropping a type rejects payloads that were valid",
        ))

    # additionalProperties going from allowed to forbidden.
    if old.get("additionalProperties") is not False and new.get("additionalProperties") is False:
        breaks.append((
            where, "additionalProperties closed", "true/absent -> false",
            "any extra field a producer sends now fails; this also defeats the "
            "extensibility the specification promises",
        ))


# --------------------------------------------------------------------------- #

def major_bump(baseline):
    """(old, new) if the specification's MAJOR moved since the baseline.

    A guard that has to be handed --allow-major by a person is a guard that
    gets that flag left on. The specification already says which major it is,
    in its own title, so the guard reads it instead of being told: breaking
    schema changes are exactly what a MAJOR release is for, and the release
    announces itself.
    """
    def title(ref):
        if ref in ("", "HEAD"):
            with open(SPEC_FILE, encoding="utf-8") as fh:
                text = fh.readline()
        else:
            out = subprocess.run(["git", "show", "%s:%s" % (ref, SPEC_FILE)],
                                 capture_output=True)
            if out.returncode != 0:
                return None
            text = out.stdout.decode("utf-8").splitlines()[0]
        m = re.search(r"v(\d+)\.(\d+)\s*$", text.strip())
        return m.group(1) if m else None

    old, new = title(baseline), title("HEAD")
    if old and new and old != new:
        return old, new
    return None


def last_release():
    """The most recent release tag reachable from HEAD, or None if there is none.

    GOVERNANCE.md 4 promises that a consumer built for version N reads what N-1
    produced: the promise is between RELEASES. A schema that is in no release
    yet has no consumer built against it, so narrowing it while the release that
    introduces it is being cut breaks nobody -- and that is exactly when a review
    finds what to tighten. The tags are the evidence of what was released
    (GOVERNANCE.md 8).
    """
    out = subprocess.run(["git", "describe", "--tags", "--abbrev=0", "--match", "spec-v*", "HEAD"],
                         capture_output=True)
    if out.returncode != 0:
        return None
    return out.stdout.decode("utf-8").strip() or None


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--baseline", required=True,
                    help="git ref to compare against (e.g. a release tag, or HEAD~1)")
    ap.add_argument("--allow-major", action="store_true",
                    help="the release is a MAJOR bump; report findings but do not fail")
    args = ap.parse_args()

    if not os.path.isdir(SCHEMA_DIR):
        fail_hard("run this from the repository root (no ./%s)" % SCHEMA_DIR)

    files = sorted(f for f in os.listdir(SCHEMA_DIR) if f.endswith(".schema.json"))
    if not files:
        fail_hard("no schemas found in ./%s" % SCHEMA_DIR)

    # The specification text, so a §5.1 exception can be verified rather than
    # asserted. Absent file means no claim can be made — which is the safe way
    # round.
    declared = ""
    if os.path.exists(SPEC_FILE):
        with open(SPEC_FILE, encoding="utf-8") as fh:
            declared = fh.read()

    # Fail closed: without a release tag nothing can be shown to be unreleased,
    # so every schema is judged as released.
    release = last_release()

    breaks, checked, added, unreleased = [], 0, [], []
    for name in files:
        path = os.path.join(SCHEMA_DIR, name).replace(os.sep, "/")
        old = read_at_ref(args.baseline, path)
        if old is None:
            added.append(name)          # a new schema breaks nobody
            continue
        with open(path, encoding="utf-8") as fh:
            new = json.load(fh)
        checked += 1
        found = []
        walk(old, new, "", found, declared)
        if found and release and read_at_ref(release, path) is None:
            unreleased.extend((name,) + b for b in found)
        else:
            breaks.extend((name,) + b for b in found)

    print("IAES compatibility check — GOVERNANCE.md 4 (mode: BACKWARD)")
    print("  baseline : %s" % args.baseline)
    print("  release  : %s" % (release or "none reachable from HEAD: every schema is judged as released"))
    print("  compared : %d schema(s)" % checked)
    if added:
        print("  new      : %s (adding a schema is MINOR)" % ", ".join(added))
    if unreleased:
        print("\n%d narrowing(s) in a schema that is in no release up to %s, reported and"
              % (len(unreleased), release))
        print("not blocking: no consumer was built against it (GOVERNANCE.md 4 is between releases).\n")
        for b in unreleased:
            schema, where, what, detail, why = b
            print("  %s  %s" % (schema, where))
            print("      %s: %s" % (what, detail))
            print("")

    # A schema present in the baseline and gone from the tree.
    removed = []
    try:
        out = subprocess.run(["git", "ls-tree", "--name-only", "%s:%s" % (args.baseline, SCHEMA_DIR)],
                             capture_output=True, check=True)
        base_files = [f for f in out.stdout.decode().split() if f.endswith(".schema.json")]
        removed = sorted(set(base_files) - set(files))
    except subprocess.CalledProcessError:
        pass
    for name in removed:
        breaks.append((name, "(file)", "schema removed", name,
                       "its $id stops resolving; GOVERNANCE.md 4.3 says nothing is ever unpublished"))

    if not breaks:
        print("\nOK — no breaking change. This can ship as MINOR or PATCH.")
        return 0

    print("\n%d breaking change(s) found:\n" % len(breaks))
    for b in breaks:
        schema, where, what, detail, why = b
        print("  %s  %s" % (schema, where))
        print("      %s: %s" % (what, detail))
        print("      why it breaks: %s" % why)
        print("")

    declared = major_bump(args.baseline)
    if declared:
        old, new = declared
        print("The specification declares a MAJOR bump: %s -> %s." % (old, new))
        print("Breaking schema changes are what a MAJOR release is for, so these")
        print("are reported and not blocking. Confirm the version history")
        print("announces the migration, which GOVERNANCE.md 8 item 3 requires.")
        return 0

    if args.allow_major:
        print("--allow-major given: reported, not blocking. Confirm that the")
        print("version history announces the MAJOR bump and the migration.")
        return 0

    print("Blocked. Per GOVERNANCE.md 4.2 these are MAJOR changes.")
    print("Either keep the change backward compatible, or bump the major version")
    print("in the specification title and announce it in the version history.")
    print("The bump is what unblocks this; --allow-major exists for the case")
    print("where the schemas move before the title does, and is not the norm.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
