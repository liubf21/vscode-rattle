# Changelog

All notable changes to `vscode-rattle` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-20

### Added
- **Language Support**: TextMate grammars (`syntaxes/rattle.tmLanguage.json`, `syntaxes/antt.tmLanguage.json`) with embedded AnTT highlighting in Rattle contract blocks, plus language configurations for `.rt` and `.antt`.
- **Tree-sitter Grammars**: Companion grammar definitions, highlight/outline queries, and corpus tests for Rattle and AnTT under `tree-sitter/`.
- **Snippets & Unicode Input**: Practical code snippets (`snippets/rattle.code-snippets`, `snippets/antt.code-snippets`) and a backslash-to-Unicode IntelliSense provider (`src/unicodeInput.ts`).
- **Document Symbol Outline**: Pure outline extractor (`src/outline.ts`) for `.rt` (`fn`, `struct`, `enum`, `trait`, `impl`, `mod`, `ghost` members, and `requires`/`ensures` contract clauses) and `.antt` (`mod`, `data`, `record`, `abbrev`, `def`, `axiom`, `infix`).
- **Open Goal Proof Explorer**: Activity-bar webview (`rattle.proofExplorer`) with strict CSP, DOM-safe rendering, per-function goal grouping, known facts, `omega` counterexamples, clickable source jump, `--only <fn>` re-runs, and copyable AnTT templates.
- **Shell-Free Local & SSH Proof Runner**: Safe `spawn(..., { shell: false })` Bazel `.dev` / `bazel build` runner (`src/proofRunner.ts`) with strict config validation, timeout escalation, cancellation, and automatic `BUILD.bazel` target discovery.
- **Anti-Cheat & Trust-Boundary Diagnostics**: Static and verdict analyzer (`src/diagnostics.ts`) flagging `proved = False`, `unproved`, `axioms`, `dialect(Rust)`, `extern`/`unsafe`/`asm fn`, holes/probes, and vacuous contracts.
- **Commands & Settings**: `rattle.runDev`, `rattle.runBuild`, `rattle.runOnlyFunction`, `rattle.copyGoal`, `rattle.cancelRun`, `rattle.scanCheatWarnings`, and `rattle.*` workspace settings.
