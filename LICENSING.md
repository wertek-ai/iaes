# Licensing

Copyright (c) 2026 Gilberto Garza González.

This repository holds two things, under two licences. **This file is the only
place that says which is which**; `NOTICE`, `README.md`, `CONTRIBUTING.md` and
the packages' READMEs point here rather than repeat it.
`tools/check_licensing.py` checks that every tracked file falls under exactly
one entry below, and that the metadata of every package agrees.

- **The specification** is published under **CC BY 4.0** (`LICENSE`). It is
  what defines a conforming event: the text, the schemas, the RFCs, the
  normative profile and the shared conformance vectors, and the documents that
  govern and explain them.
- **The code** is published under the **MIT License** from 2.1.0: the SDKs, the
  Node-RED and n8n nodes, the tools, tests and scenarios, and the build and CI
  configuration. Each package carries the MIT text (`npm/LICENSE`,
  `node-red/LICENSE`, `n8n-nodes/LICENSE`, `src/iaes/LICENSE`).

Versions 2.0.2 and earlier of the four packages were published under CC BY 4.0,
and stay so.

## CC BY 4.0: the specification

- `IAES_SPEC.md`
- `IAES_PHILOSOPHY.md`
- `GOVERNANCE.md`
- `SDK_SURFACE.md`
- `INTEGRATING_WITH_AGENTS.md`
- `AGENTS.md`
- `CONTRIBUTING.md`
- `SECURITY.md`
- `rfc/`
- `schema/`
- `surface.json`
- `conformance/`
- `mapping/`
- `references/`
- `release/`
- `examples/*.json`
- `implementations.json`
- `CITATION.cff`
- `.zenodo.json`

## MIT: the code

- `npm/`
- `src/`
- `node-red/`
- `n8n-nodes/`
- `tools/`
- `tests/`
- `scenarios/`
- `examples/*.py`
- `.github/`
- `pyproject.toml`
- `.gitignore`
- `.gitattributes`
- `README.md`
- `CHANGELOG.md`

`README.md` and `CHANGELOG.md` are on this side because they travel inside the
packages (the README is the Python package's description on PyPI, and the
sdist carries both) and neither is normative: what they say about the standard
they cite from `IAES_SPEC.md`, which governs. A decision of the maintainers for
2.1.0, derived from making every package MIT from end to end.

### Copies of the schemas inside the packages

`npm/schemas/` (in `@iaes/sdk`) and `src/iaes/schemas/` (in `iaes` on PyPI) are
copies of `schema/` of the standard, published under CC BY 4.0; in these
packages they are distributed under MIT by their holder. The Node-RED and n8n
packages carry no copy: they use the SDK's.

## Neither

The name IAES and its logo are not licensed under MIT or CC BY 4.0.

- `assets/`: the logo.
- `LICENSE`: the legal code of CC BY 4.0.
- `NOTICE`: the notice of the holder.
- `LICENSING.md`: this statement.
