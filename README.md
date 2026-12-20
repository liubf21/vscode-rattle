# vscode-rattle

Visual Studio Code language support, anti-cheat diagnostics, and **Open Goal Proof Explorer** for the [Rattle](https://github.com/anthropics/rattle) systems verification language (`.rt`) and the **AnTT** proof assistant (`.antt`).

## Features

- **Syntax Highlighting & Language Configuration (`.rt` & `.antt`)**
  - Full TextMate grammars with embedded AnTT highlighting inside Rattle contract blocks (`requires`, `ensures`, `requires*`, `ensures*`, `requires io`, `always io`, `ensures io`, `total_if`, `panics_only_if`, `canceled`, `spec`, `ghost`, `prove!`).
  - Support for Rattle constructs (`#[total]`, `#[never_panics]`, `#![dialect(Rust)]`, `asm fn`, `&pin mut`, `Drop`, `Simd`, `.old`/`.new`/`.now`/`result`) and AnTT constructs (`from ... use ... as`, `mod ... where`, `data`, `record`, `abbrev pub`, `unfoldable`, `axiom`, `elim`, `λ`, mixfix `◌+◌`, holes `?name`, probes `{! ... !}`, built-in tactics, and delimiter-aware `--` / nested `{- -}` comments).
  - Companion Tree-sitter grammar definitions, queries, and corpus tests under `tree-sitter/`.
- **Document Symbol Outline**
  - Structured outline for `.rt` (`fn`, `struct` + `ghost` invariants, `enum`, `trait`, `impl`, `mod`, and per-function `requires`/`ensures` contract clauses) and `.antt` (`mod`, `data` + constructors, `record` + fields, `abbrev`, `def` / typed proof records, `axiom`, and `infix` operators).
- **Code Snippets & Backslash-to-Unicode Math Input**
  - Ready-to-use snippets for `#[total] fn` contracts, `Invariants.antt` loop invariants + termination measures, `Lib.antt` proof modules, and AnTT prelude imports.
  - Type `\` in `.rt` or `.antt` files to insert Unicode math & logic symbols directly via IntelliSense.
- **Open Goal Proof Explorer**
  - Interactive sidebar panel displaying open Rattle `.dev` goals and AnTT holes/probes grouped by function, with known hypotheses, `omega` counterexamples, one-click `--only <fn>` re-runs, clickable source navigation, and copyable AnTT proof skeletons.
- **Proof Integrity & Anti-Cheat Diagnostics**
  - Real-time Problems panel and Explorer warnings for verification escapes: `proved = False`, `unproved = [...]`, unexpected `axioms = [...]` in `BUILD.bazel`; `axiom`, `?` holes, `{! !}` probes in `.antt`; `#![dialect(Rust)]`, foreign `extern`/`unsafe`/`asm fn`, and vacuous contracts (`ensures { ⊤ }`, `requires { ⊥ }`) in `.rt`.

## Installing from `.vsix`

Build or download the `.vsix` package and install it in VS Code:

```bash
code --install-extension vscode-rattle-0.1.0.vsix
```

Or open the Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`) and run **Extensions: Install from VSIX...**.

## Remote SSH Linux Workflow (macOS Apple Silicon & Windows)

Rattle's toolchain and Bazel rules typically run on Linux `x86_64`. Developers editing on macOS Apple Silicon (or Windows) can run incremental `.dev` and full `bazel build` proof checks transparently on a remote Linux build box over SSH:

1. Ensure passwordless SSH access to your Linux build host (e.g., via `~/.ssh/config` or an SSH key).
2. Configure VS Code Workspace Settings (`.vscode/settings.json`):

```json
{
  "rattle.bazelPath": "bazel",
  "rattle.sshTarget": "linux-build-host",
  "rattle.remoteWorkdir": "/path/to/remote/rattle-workspace",
  "rattle.target": "//my_crate:my_crate.dev",
  "rattle.warnUnproved": true
}
```

3. Run **Rattle: Run Incremental Proof Check (.dev)** or click **Run Check** in the **Rattle Proof Explorer** activity-bar view.

> **Security**: External `bazel` and `ssh` invocations always use Node `child_process.spawn` with `shell: false` and explicit argument arrays. Target labels, `--only` prefixes, SSH hosts/users, ports, and remote paths are strictly validated before execution—never interpolated into local or remote shell command strings (SSH uses a fixed static remote entry command and delivers validated parameters separately over stdin).

## Proof Explorer & Commands

| Command | ID | Purpose |
| --- | --- | --- |
| **Rattle: Run Incremental Proof Check (.dev)** | `rattle.runDev` | Runs `bazel run //pkg:crate.dev` and populates Open Goals |
| **Rattle: Run Full Verification Build (bazel build)** | `rattle.runBuild` | Runs `bazel build //pkg:crate` for a complete proof verdict & axiom report |
| **Rattle: Run .dev Check for Current Function (--only)** | `rattle.runOnlyFunction` | Detects the `.rt` function at cursor and runs `-- --only <fn>` |
| **Rattle: Copy Open Goal Proof Template** | `rattle.copyGoal` | Copies the compiler skeleton (or fallback AnTT stub) to the clipboard |
| **Rattle: Cancel Active Proof Check** | `rattle.cancelRun` | Terminates the running Bazel / SSH child process cleanly |
| **Rattle: Scan Proof Integrity & Anti-Cheat Warnings** | `rattle.scanCheatWarnings` | Scans `.rt`, `.antt`, and `BUILD.bazel` files across the workspace |

## Backslash-to-Unicode Input Reference

Type a backslash (`\`) in `.rt` or `.antt` files to trigger completion:

| Shortcut | Aliases | Symbol | Meaning |
| --- | --- | --- | --- |
| `\equiv` | `\==` | `≡` | Path equality |
| `\nequiv` | `\!==` | `≢` | Not path-equal |
| `\neq` | `\ne` | `≠` | Not equal |
| `\to` | `\->`, `\arrow` | `→` | Function / implication arrow |
| `\iff` | `\lr`, `\<->` | `↔` | Logical equivalence |
| `\mapsto` | `\|->`, `\maps` | `↦` | Eliminator branch arrow |
| `\times` | `\x`, `\prod` | `×` | Product / conjunction |
| `\le` / `\ge` | `\leq`, `\<=` / `\geq`, `\>=` | `≤` / `≥` | Ordering comparisons |
| `\bot` / `\top` | `\false` / `\true` | `⊥` / `⊤` | Falsehood / truth |
| `\nat` / `\int` | `\N` / `\Z` | `ℕ` / `ℤ` | Natural numbers / integers |
| `\rat` / `\real` | `\Q` / `\R` | `ℚ` / `ℝ` | Rationals / reals |
| `\I` / `\F` | `\interval` / `\cof` | `𝕀` / `𝔽` | Cubical interval / cofibration sorts |
| `\lambda` | `\lam`, `\fun` | `λ` | Lambda abstraction |
| `\ell` / `\lvl` | `\level` / `\scrl` | `ℓ` / `𝓁` | Universe level variables |
| `\cons` | `\::` | `∷` | List cons |
| `\bullet` | `\cdot`, `\comp` | `∙` | Path composition |
| `\uplus` | `\sum`, `\disj` | `⊎` | Disjoint sum |
| `\hole` | `\mix`, `\o` | `◌` | Mixfix placeholder (`◌+◌`, `◌≡◌`) |
| `\lbrace` / `\rbrace` | `\{{` / `\}}` | `⦃` / `⦄` | Instance binder braces |
| `\guil` / `\guir` | `\<<` / `\>>` | `«` / `»` | Escaped identifier delimiters |

## Configuration Settings

| Setting | Type | Default | Description |
| --- | --- | --- | --- |
| `rattle.bazelPath` | `string` | `"bazel"` | Bazel / Bazelisk executable name or path |
| `rattle.target` | `string` | `""` | Default Bazel target label; auto-discovered from nearest `BUILD.bazel` when empty |
| `rattle.sshTarget` | `string` | `""` | Optional SSH target (`host`, `user@host`, or `user@host:port`) |
| `rattle.remoteWorkdir` | `string` | `""` | Remote Bazel workspace root on the SSH host |
| `rattle.sshIdentityFile` | `string` | `""` | Optional SSH private key path (`-i`) |
| `rattle.timeoutMs` | `integer` | `120000` | Process timeout in milliseconds (`1000`..`3600000`) |
| `rattle.warnUnproved` | `boolean` | `true` | Enable static anti-cheat and trust-boundary diagnostics |
| `rattle.allowedAxioms` | `string[]` | `[]` | Explicitly audited axiom identifiers exempt from `bazel-axioms` warnings |

## Building from Source

```bash
npm install --registry=https://registry.npmjs.org
npm run typecheck
npm test
npm run build:prod
npm run package
```

## Build Provenance

Built using Trifold multi-agent DAG orchestration across isolated parallel milestones (M0 scaffold & frozen protocol → parallel M1a language/syntax/outline & M1b Proof Explorer/runner/anti-cheat → M2 integration, verification, and `.vsix` packaging).

## License

Licensed under the Apache License, Version 2.0. See `LICENSE` and `NOTICE` for details.
