# Rattle (.rt) & AnTT (.antt) Syntax & Diagnostics Reference

Distilled from `anthropics/rattle` (`3237c1496bb7566637d2bacf51c67d8c984d4e56`, Apache-2.0) for parallel M1a (syntax/outline) and M1b (Proof Explorer/parser/anti-cheat) implementation.

## 1. Rattle (`.rt`) Lexical & Grammatical Extensions over Rust

### Keywords (`rattle/compiler/syntax/specs/Tokens.antt`)
- Rust keywords: `as`, `async`, `await`, `break`, `const`, `continue`, `crate`, `do`, `dyn`, `else`, `enum`, `extern`, `false`, `final`, `fn`, `for`, `if`, `impl`, `in`, `let`, `loop`, `match`, `mod`, `move`, `mut`, `pub`, `ref`, `return`, `self`, `Self`, `static`, `struct`, `super`, `trait`, `true`, `type`, `unsafe`, `use`, `where`, `while`, `_`.
- Rattle-specific hard keywords: `requires`, `ensures`, `ghost`.
- Reserved keywords: `abstract`, `become`, `box`, `gen`, `macro`, `override`, `priv`, `try`, `typeof`, `unsized`, `virtual`, `yield`.
- Rattle clause & contract contextual forms (`rattle/docs/REFERENCE.md`):
  - `requires [name] { <AnTT> }`, `ensures [name] { <AnTT> }`
  - `requires* [name] { <AnTT> }`, `ensures* [name] { <AnTT> }` (separation logic raw memory)
  - `requires io { <AnTT> }`, `always io { <AnTT> }`, `ensures io { <AnTT> }`
  - `total_if { <AnTT> }`, `panics_only_if { <AnTT> }`, `canceled { <AnTT> }`, `spec { <AnTT> }`
  - `ghost <name>: { <AnTT> }` (ghost parameter / struct field / trait member / `impl Model` member)
  - `ghost { from ... use ... };` (file-level AnTT import into contract scope)
  - `prove! { <AnTT> };` (inline proof obligation macro)
  - Universe level binders on functions: `fn f<level l>(...) where l >= 1, logic l`
  - Foreign / assembly declarations: `extern "Rattle"`, `extern "C"`, `asm fn`
- Rattle attributes:
  - `#[total]`, `#![total]`, `#[partial]`
  - `#[never_panics]`, `#![never_panics]`
  - `#[unconfined]`
  - `#![dialect(Rust)]`, `#[dialect(Rust)]`
  - `#![targets("x86_64-linux")]`
  - `#[derive(Drop)]`, `#[derive(Copy, Clone, Debug)]`

### Contract Reference Projections
- `&T`: `x.now`
- `&mut T`: `x.old`, `x.new`
- Return value in `ensures`: `result`
- Crate specification & type namespaces: `specs.*`, `types.*`

## 2. AnTT (`.antt`) Lexical & Grammatical Summary

- Line comments: `-- ...` (preceded by delimiter or whitespace)
- Nested block comments: `{- ... -}`
- Escaped identifiers: `«...»`
- Mixfix operator placeholders: `◌` (e.g. `◌+◌`, `◌≡◌`, `◌∷◌`, `◌∙◌`, `if◌then◌else◌`)
- Strings & byte literals: `"..."`, `b'a'`, `b'\x7F'`
- Numerals: decimal, `0x...`, `0o...`, `0b...` with `_` separators
- Holes & probes: `?`, `?name`, `{! term !}`
- Unicode symbols: `λ`, `→`, `×`, `↦`, `≡`, `∙`, `≤`, `≥`, `≠`, `⊎`, `⊥`, `⊤`, `ℕ`, `ℤ`, `ℚ`, `ℝ`, `𝕀`, `𝔽`, `⦃`, `⦄`, `ℓ`, `𝓁`, `≔`, `⊢`
- Keywords, sorts, signs, marks, and built-in tactics: see `antt-words.json`.

## 3. Rattle Crate Layout & `.dev` Runner

- `src/` (`.rt`, `.rs`), `specs/` (`.antt`), `proofs/` (`Lib.antt`, `Invariants.antt`, etc.), `lemmas/` (`.antt`), `BUILD.bazel` (`rattle_library`, `rattle_binary`, `rattle_logic`).
- Incremental checking command:
  `bazel run //PACKAGE:NAME.dev`
  with optional narrowed check:
  `bazel run //PACKAGE:NAME.dev -- --only PREFIX`
- Trial pass stdout (`rattle/bazel/dev.bzl`):
  `<crate> passes its trial. Only a build checks the rest, and gives a verdict.`
  `<crate> passes its trial, given --only <prefix>. Only a build checks the rest, and gives a verdict.`
- Open goal diagnostics (`rattle/compiler/cli/rattle/src/sources.rt`, `answers.rt`, `skeletons.rt`, `explain.rs`):
  - `error: \`<fn>\` has goals that proofs/ doesn't answer`
  - `error: \`<fn>\` has goals that its tactic doesn't prove`
  - Source excerpt with `--> <path>:<line>:<col>`
  - Context / `known` lines, goal proposition, optional `omega` refusal + `possible counterexample: ...`, and optional `answer each goal in proofs/, like this:` / `give those in proofs/Invariants.antt, like this:` skeletons.
- AnTT check hole/probe output (`antt/docs/primer-goals.md`):
  - `<path>:<line>:<col>: goal ?[name] in \`<decl>\``
  - Indented binder context, `⊢ <target>`, optional `(computed: <norm>)`, optional probe mismatch note.

## 4. Anti-Cheat & Trust-Boundary Constructs (`rattle/docs/THREAT_MODEL.md`)

1. `BUILD.bazel`: `proved = False`, `unproved = [...]`, `axioms = [...]`.
2. `.antt`: `axiom <name> : <type>`, holes `?` / `?name`, probes `{! ... !}`.
3. `.rt`: `#![dialect(Rust)]` / `#[dialect(Rust)]`, `extern` / `unsafe` foreign boundaries, vacuous contracts (`ensures { ⊤ }`, `requires { ⊥ }`).
4. Verdict output: `axiom <name>, in <place>`.
