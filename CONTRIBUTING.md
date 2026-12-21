# Contributing to IAES

`GOVERNANCE.md` §6 says anyone may open an RFC. This file is how.

It does not restate the rules — `GOVERNANCE.md` is the authority on scope,
compatibility and the change process, and duplicating it would create a second
place to disagree with itself.

## Which door

**A change to the standard goes through an RFC.** That means anything that
changes what an event is or what a conforming implementation must do: a field,
a type, an enumeration value, a constraint, a required/optional decision, or
the meaning of any of them.

Write it as `rfc/IAES-RFC-NNN.md`, numbered after the highest that exists
**including Drafts in open pull requests**, and open a pull request. The RFC states the problem, the proposed change, the
compatibility level under `GOVERNANCE.md` §4, the effect on existing
implementers, and at least one worked example. It starts in **Draft** and
nothing in it is in force until it is Accepted.

A Draft stays in its pull request; comments happen there. It is merged only
when the steward moves it to Review, or closes it as Rejected or Superseded
with the reason (`GOVERNANCE.md` §6, *Where a memo lives*).

`rfc/IAES-RFC-001.md` is an existing example to copy the shape from.

**Everything else is an ordinary pull request:** documentation, examples,
tests, tooling, SDK internals, a broken link, a typo. If you are not sure which
door you are at, open an issue and ask — being wrong about it costs a comment.

## What is normative, and what is not

This distinction decides which door you are at, and it is not obvious from the
file names.

| | |
|---|---|
| `schema/*.schema.json` | **decides machine-validity of an event.** It is what a validator runs. |
| `IAES_SPEC.md` | normative prose. Governs semantics: what a field means and what a conforming implementation must do. |
| `rfc/*.md` | **rationale, not authority** — `rfc/IAES-RFC-000.md` §4, item 2. An incorporated RFC records why a decision was made; it does not make one. |
| `surface.json` | normative **for implementations**, not for the wire (`SDK_SURFACE.md` explains it and is not normative). What an SDK must expose to call itself an IAES SDK. Conformance is measured on the wire, so an SDK that exposes less is still producing valid events. |
| `GOVERNANCE.md` | **normative too.** The process, the scope boundaries and the compatibility policy. It declares commitments no schema could override: §1, item 2 excludes equipment catalogs by name, and a schema that closed one would be the defect. |
| everything else | tooling, examples, tests. |

None of these outranks the others, and **they must not contradict one
another**. Where they do, the disagreement itself is the defect, and which one
gives way depends on which is wrong — that is a question for the pull request,
not a rule of precedence. The `correlation_id` divergence was found exactly
that way: three documents, one of them stale, and no amount of precedence
would have told you which.

Changing prose to match the schema is an ordinary pull request. Changing what
an event is, or what an implementation must do, is an RFC.

### A rule is written once

A rule about **shape** — which types are published, which fields exist, which
are required, which values a closed field takes — is written in `schema/` and
nowhere else. The implementations never copy it:

- the validators read the schemas at run time;
- the lists the code needs are **generated** by `tools/generate_from_schema.py`
  into `src/iaes/_from_schema.py`, `src/iaes/enums.py`, `npm/src/fromSchema.ts`
  and `npm/src/enums.ts`. Do not edit those files: change the schema and run
  `python tools/generate_from_schema.py`;
- `tests/test_rules_live_in_the_schema.py` fails if a generated file is stale,
  or if a closed catalogue or the list of published types is written by hand
  anywhere else (two exceptions are declared there, with their reasons).

A rule about **meaning** that a schema cannot express (UTC, how `content_hash`
is computed, how a consumer deduplicates) is written in `IAES_SPEC.md`, and its
executable part is a case in `conformance/`, which every implementation runs.

## Running the tests

Everything CI runs, you can run. There is nothing you need from us to do it.

```
# The specification, its guards, and the Python SDK
pip install -e ".[dev]"
PYTHONPATH=src python -m pytest tests/ -q

# The TypeScript SDK
cd npm && npm ci && npm run build && npm test

# The Node-RED nodes and the n8n nodes, against the local SDK
cd node-red && npm ci && npm test
cd n8n-nodes && npm ci && npm run build
```

Repository guards run on every change and are worth knowing about before you
are surprised by one:

```
python tools/check_frontier.py                       # GOVERNANCE.md §1.1
python tools/check_citations.py
python tools/check_document_available.py
python tools/check_schema_compat.py --baseline main  # GOVERNANCE.md §4
```

`check_frontier` fails when the standard starts depending on its steward — a
host, a namespace or an operating model of ours in a schema, a default, or
required behaviour. Naming Wertek in prose is fine; pointing at it in a value
is not.

`check_citations` fails when an explicit citation to a section of an IAES
document does not resolve to a section that exists. It checks nothing else: not
ISO references, not URLs, not whether the cited section says what you claim.

`check_document_available` fails when a normative artifact names an external
document that `references/registry.json` does not account for, or when the
registry claims a document is available without saying which edition. It does
not check whether the document supports what the specification attributes to
it; that is a different question and is not automated.

`check_schema_compat` fails on a change that would break a consumer reading the
old schemas. It is the mechanical form of the compatibility policy, and it is
allowed to be wrong about your intention: if it fails and you believe the
change is compatible, say why in the pull request rather than working around
it.

**Repository guards enforce this repository's own integrity; they are not
requirements of IAES conformance unless the standard text independently says
so.** A guard demonstrates that this repository obeys a rule. It does not
create the rule, and a third party implementing IAES runs none of them.

This list is deliberately written without a count and without an order.
Guards get added — the previous wording said "two", and was true until the day
it was not.

## What a good change looks like here

- **A claim about the standard comes with the comparison that produced it.**
  Most defects found in this repository were found by comparing one artifact
  against another, not by reading one carefully.
- **A guard is armed before it is trusted.** A check that has never been seen
  to fail has not been shown to work. Break the thing on purpose, watch it go
  red, and put that in the pull request.
- **An exception is declared, not tolerated.** If something cannot be fixed
  now, say so in the file, with the reason and the version that resolves it.
  Several tests here fail when an exception has no reason attached.

## Reporting rather than fixing

An issue is a fine contribution. If you found something and do not want to
write the fix, say what you compared and what disagreed — that is the part
that is hard to reproduce later.

See [`SECURITY.md`](SECURITY.md) before opening an issue that involves a
vulnerability, or any data from a real installation.

## Licence

A contribution is made under the licence of the part it changes: the
specification under CC BY 4.0 ([`LICENSE`](LICENSE)), the code under the MIT
License. [`LICENSING.md`](LICENSING.md) is the one place that says which part
each file belongs to; a new top-level file or directory is added there in the
same pull request, or `tools/check_licensing.py` fails.
