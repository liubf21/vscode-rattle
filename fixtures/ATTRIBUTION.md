# Fixture Provenance & Attribution

All syntax reference data and example fixtures in this directory are derived from
the upstream `anthropics/rattle` repository (licensed under Apache-2.0):

- Upstream repository: `https://github.com/anthropics/rattle`
- Reference commit: `3237c1496bb7566637d2bacf51c67d8c984d4e56` (2026-12-17, Apache-2.0)
- Upstream copyright: `Copyright 2026 Anthropic PBC`

## Per-file Provenance

- `grammar/antt-words.json` — Derived from `antt/tools/words/words.json` (Apache-2.0),
  augmented with documented built-in tactic names from `antt/docs/surface-syntax.md`.
- `grammar/rattle-tokens.md` — Distilled reference summarizing lexical/syntactic rules from:
  - `rattle/compiler/syntax/specs/Tokens.antt`
  - `rattle/docs/GUIDE.md`
  - `rattle/docs/REFERENCE.md`
  - `rattle/docs/THREAT_MODEL.md`
  - `antt/docs/surface-syntax.md`
  - `antt/docs/primer-goals.md`
  - `rattle/bazel/dev.bzl`
  - `rattle/compiler/antt-facade/src/explain.rs`
  - `rattle/compiler/antt-facade/src/axioms.rs`
  - `rattle/compiler/proving/prover/src/generated/answers.rt`
  - `rattle/compiler/proving/prover/src/generated/skeletons.rt`
- `rattle/*.rt`, `antt/*.antt`, `bazel/*.bazel`, `outputs/*.txt` — Clean, minimal test
  fixtures authored for `vscode-rattle` syntax, parser, and anti-cheat test suites
  following the documented Rattle and AnTT grammars and compiler diagnostic formats.
