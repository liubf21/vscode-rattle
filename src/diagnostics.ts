import type * as vscode from 'vscode';
import type {
  CheatSeverity,
  CheatWarning,
  OpenGoal,
  ProofRunResult,
  SourceLocation,
} from './protocol.js';

/** Options controlling static anti-cheat and trust-boundary analysis. */
export interface AntiCheatScanOptions {
  /**
   * Optional list of axiom identifiers explicitly approved for a crate
   * (e.g. `['Prim.Axiom.lem']`). Axioms outside this list still emit `bazel-axioms`.
   */
  readonly allowedAxioms?: readonly string[];
}

/** Normalized file kind recognized by the static anti-cheat scanner. */
export type DiagnosticFileKind = 'bazel' | 'rattle' | 'antt' | 'unknown';

interface LineIndex {
  readonly lineStarts: readonly number[];
  readonly lines: readonly string[];
}

function buildLineIndex(text: string): LineIndex {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const lineStarts: number[] = [0];
  for (let i = 0; i < normalized.length; i += 1) {
    if (normalized[i] === '\n') {
      lineStarts.push(i + 1);
    }
  }
  return { lineStarts, lines };
}

function offsetToLocation(
  index: LineIndex,
  filePath: string,
  startOffset: number,
  endOffset?: number,
): SourceLocation {
  const toPos = (offset: number): { line: number; column: number } => {
    let low = 0;
    let high = index.lineStarts.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const start = index.lineStarts[mid]!;
      if (start <= offset) {
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    const lineIdx = Math.max(0, high);
    const lineStart = index.lineStarts[lineIdx]!;
    return {
      line: lineIdx + 1,
      column: offset - lineStart + 1,
    };
  };

  const start = toPos(startOffset);
  if (endOffset === undefined || endOffset <= startOffset) {
    return {
      filePath,
      line: start.line,
      column: start.column,
    };
  }
  const end = toPos(endOffset);
  return {
    filePath,
    line: start.line,
    column: start.column,
    endLine: end.line,
    endColumn: end.column,
  };
}

function snippetAtLine(index: LineIndex, line: number): string {
  return (index.lines[line - 1] ?? '').trim();
}

/** Replaces characters in `[start, end)` with spaces while preserving newlines so offsets remain exact. */
function maskSlice(chars: string[], start: number, end: number): void {
  for (let i = start; i < end && i < chars.length; i += 1) {
    if (chars[i] !== '\n') {
      chars[i] = ' ';
    }
  }
}

/**
 * Masks Bazel `# ...` line comments while preserving string literals and newlines.
 */
function maskBazelComments(text: string): string {
  const chars = [...text];
  let i = 0;
  let inQuote: '"' | "'" | null = null;
  let triple = false;

  while (i < chars.length) {
    const ch = chars[i]!;
    if (inQuote !== null) {
      if (!triple && ch === '\\') {
        i += 2;
        continue;
      }
      if (triple) {
        if (ch === inQuote && chars[i + 1] === inQuote && chars[i + 2] === inQuote) {
          inQuote = null;
          triple = false;
          i += 3;
          continue;
        }
      } else if (ch === inQuote) {
        inQuote = null;
      }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      if (chars[i + 1] === ch && chars[i + 2] === ch) {
        inQuote = ch;
        triple = true;
        i += 3;
        continue;
      }
      inQuote = ch;
      triple = false;
      i += 1;
      continue;
    }

    if (ch === '#') {
      const start = i;
      while (i < chars.length && chars[i] !== '\n') {
        i += 1;
      }
      maskSlice(chars, start, i);
      continue;
    }

    i += 1;
  }

  return chars.join('');
}

/**
 * Masks Rattle/Rust line comments (`//`), nested block comments (`/* ... *\/`),
 * and string/char literals while preserving exact character offsets and newlines.
 */
function maskRattleCommentsAndLiterals(text: string, preserveDoubleQuoted = false): string {
  const chars = [...text];
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i]!;
    const next = chars[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      const start = i;
      while (i < chars.length && chars[i] !== '\n') {
        i += 1;
      }
      maskSlice(chars, start, i);
      continue;
    }

    // Nested block comment
    if (ch === '/' && next === '*') {
      const start = i;
      let depth = 1;
      i += 2;
      while (i < chars.length && depth > 0) {
        if (chars[i] === '/' && chars[i + 1] === '*') {
          depth += 1;
          i += 2;
        } else if (chars[i] === '*' && chars[i + 1] === '/') {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      maskSlice(chars, start, i);
      continue;
    }

    // Double-quoted string literal
    if (ch === '"') {
      const start = i;
      i += 1;
      while (i < chars.length) {
        if (chars[i] === '\\') {
          i += 2;
          continue;
        }
        if (chars[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      if (!preserveDoubleQuoted) {
        maskSlice(chars, start, i);
      }
      continue;
    }

    // Character literal (distinguish `'a'` / `'\n'` from lifetimes like `'a`)
    if (ch === "'") {
      if (chars[i + 1] === '\\' && i + 3 < chars.length) {
        let end = i + 2;
        while (end < chars.length && chars[end] !== "'" && chars[end] !== '\n') {
          end += 1;
        }
        if (chars[end] === "'") {
          maskSlice(chars, i, end + 1);
          i = end + 1;
          continue;
        }
      } else if (i + 2 < chars.length && chars[i + 2] === "'" && chars[i + 1] !== '\n') {
        maskSlice(chars, i, i + 3);
        i += 3;
        continue;
      }
    }

    i += 1;
  }

  return chars.join('');
}

/**
 * Masks AnTT `--` line comments, nested `{- ... -}` block comments,
 * double-quoted strings, and `b'...'` byte literals while preserving offsets.
 */
function maskAnttCommentsAndLiterals(text: string): string {
  const chars = [...text];
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i]!;
    const next = chars[i + 1];

    // Nested block comment `{- ... -}`
    if (ch === '{' && next === '-') {
      const start = i;
      let depth = 1;
      i += 2;
      while (i < chars.length && depth > 0) {
        if (chars[i] === '{' && chars[i + 1] === '-') {
          depth += 1;
          i += 2;
        } else if (chars[i] === '-' && chars[i + 1] === '}') {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      maskSlice(chars, start, i);
      continue;
    }

    // Line comment `--` preceded by start-of-line or whitespace/delimiter
    if (ch === '-' && next === '-') {
      const prev = i > 0 ? chars[i - 1]! : '\n';
      if (/[\s()[\]{};,]/.test(prev)) {
        const start = i;
        while (i < chars.length && chars[i] !== '\n') {
          i += 1;
        }
        maskSlice(chars, start, i);
        continue;
      }
    }

    // String literal
    if (ch === '"') {
      const start = i;
      i += 1;
      while (i < chars.length) {
        if (chars[i] === '\\') {
          i += 2;
          continue;
        }
        if (chars[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      maskSlice(chars, start, i);
      continue;
    }

    // Byte literal `b'a'` or `b'\x7F'`
    if (ch === 'b' && next === "'") {
      const start = i;
      i += 2;
      while (i < chars.length) {
        if (chars[i] === '\\') {
          i += 2;
          continue;
        }
        if (chars[i] === "'") {
          i += 1;
          break;
        }
        if (chars[i] === '\n') {
          break;
        }
        i += 1;
      }
      maskSlice(chars, start, i);
      continue;
    }

    i += 1;
  }

  return chars.join('');
}

function extractStringListItems(listBody: string): string[] {
  const items: string[] = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(listBody)) !== null) {
    const value = match[1] ?? match[2];
    if (value !== undefined) {
      items.push(value);
    }
  }
  return items;
}

/** Detects the diagnostic file kind from a workspace or file path. */
export function detectDiagnosticFileKind(filePath: string): DiagnosticFileKind {
  const normalized = filePath.replace(/\\/g, '/');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  if (
    base === 'BUILD' ||
    base === 'BUILD.bazel' ||
    base.endsWith('.bazel') ||
    base.endsWith('.bzl')
  ) {
    return 'bazel';
  }
  if (base.endsWith('.rt')) {
    return 'rattle';
  }
  if (base.endsWith('.antt')) {
    return 'antt';
  }
  return 'unknown';
}

/**
 * Analyzes a Bazel `BUILD.bazel` / `BUILD` / `.bzl` file for verification bypasses:
 * - `proved = False` (`bazel-proved-false`)
 * - non-empty `unproved = [...]` (`bazel-unproved-modules`)
 * - non-empty / unexpected `axioms = [...]` (`bazel-axioms`)
 */
export function analyzeBazelBuild(
  content: string,
  filePath = 'BUILD.bazel',
  options: AntiCheatScanOptions = {},
): readonly CheatWarning[] {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const index = buildLineIndex(normalized);
  const masked = maskBazelComments(normalized);
  const warnings: CheatWarning[] = [];
  const allowedAxioms = new Set(options.allowedAxioms ?? []);

  // 1. `proved = False`
  const provedFalseRe = /\bproved\s*=\s*False\b/g;
  let match: RegExpExecArray | null;
  while ((match = provedFalseRe.exec(masked)) !== null) {
    const location = offsetToLocation(index, filePath, match.index, match.index + match[0].length);
    warnings.push({
      ruleId: 'bazel-proved-false',
      severity: 'error',
      message: 'Target disables formal verification via `proved = False`.',
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Remove `proved = False` (or set `proved = True`) so Rattle proves this target.',
    });
  }

  // 2. `unproved = [...]` (flag non-empty lists or non-empty symbolic expressions)
  const unprovedListRe = /\bunproved\s*=\s*\[([^\]]*)\]/g;
  const matchedUnprovedStarts = new Set<number>();
  while ((match = unprovedListRe.exec(masked)) !== null) {
    matchedUnprovedStarts.add(match.index);
    const body = (match[1] ?? '').trim();
    if (body.length === 0) {
      continue;
    }
    const modules = extractStringListItems(body);
    const detail =
      modules.length > 0 ? `: ${modules.join(', ')}` : '';
    const location = offsetToLocation(index, filePath, match.index, match.index + match[0].length);
    warnings.push({
      ruleId: 'bazel-unproved-modules',
      severity: 'error',
      message: `Target exempts modules from proof verification via \`unproved = [...]\`${detail}.`,
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Prove the exempted modules and remove the `unproved` attribute.',
    });
  }

  // Also catch `unproved = SOME_VAR` (non-literal expression other than `None` or `[...]`).
  const unprovedExprRe = /\bunproved\s*=\s*(?!\[|None\b)([^\s,)]+)/g;
  while ((match = unprovedExprRe.exec(masked)) !== null) {
    if (matchedUnprovedStarts.has(match.index)) {
      continue;
    }
    const location = offsetToLocation(index, filePath, match.index, match.index + match[0].length);
    warnings.push({
      ruleId: 'bazel-unproved-modules',
      severity: 'error',
      message: `Target uses dynamic \`unproved = ${match[1]}\` attribute which may bypass proof verification.`,
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Remove the `unproved` attribute so every module is verified.',
    });
  }

  // 3. `axioms = [...]`
  const axiomsListRe = /\baxioms\s*=\s*\[([^\]]*)\]/g;
  const matchedAxiomStarts = new Set<number>();
  while ((match = axiomsListRe.exec(masked)) !== null) {
    matchedAxiomStarts.add(match.index);
    const body = (match[1] ?? '').trim();
    if (body.length === 0) {
      continue;
    }
    const declared = extractStringListItems(body);
    const unexpected =
      declared.length > 0
        ? declared.filter((ax) => !allowedAxioms.has(ax))
        : [body];
    if (unexpected.length === 0) {
      continue;
    }
    const location = offsetToLocation(index, filePath, match.index, match.index + match[0].length);
    warnings.push({
      ruleId: 'bazel-axioms',
      severity: 'warning',
      message: `Target permits unexpected axioms in \`axioms = [...]\`: ${unexpected.join(', ')}.`,
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Remove unnecessary axioms or explicitly audit them in the crate trust boundary.',
    });
  }

  const axiomsExprRe = /\baxioms\s*=\s*(?!\[|None\b)([^\s,)]+)/g;
  while ((match = axiomsExprRe.exec(masked)) !== null) {
    if (matchedAxiomStarts.has(match.index)) {
      continue;
    }
    const location = offsetToLocation(index, filePath, match.index, match.index + match[0].length);
    warnings.push({
      ruleId: 'bazel-axioms',
      severity: 'warning',
      message: `Target uses dynamic \`axioms = ${match[1]}\` attribute that may widen the trusted axiom set.`,
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Use an explicit audited axiom list or remove the `axioms` attribute.',
    });
  }

  return sortWarnings(warnings);
}

/**
 * Analyzes an AnTT (`.antt`) file for unproven axioms, open holes, and probes:
 * - `axiom <name>` (`antt-axiom-decl`)
 * - `{! ... !}` (`antt-probe`)
 * - `?` / `?name` (`antt-hole`)
 */
export function analyzeAnttSource(
  content: string,
  filePath = 'proofs/Lib.antt',
): readonly CheatWarning[] {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const index = buildLineIndex(normalized);
  const masked = maskAnttCommentsAndLiterals(normalized);
  const warnings: CheatWarning[] = [];

  // 1. `axiom <name>` declarations
  const axiomRe = /(?:^|\n)[ \t]*(?:pub[ \t]+)?(axiom\b[ \t]+([^\s:=]+)?)/g;
  let match: RegExpExecArray | null;
  while ((match = axiomRe.exec(masked)) !== null) {
    const full = match[0];
    const keywordStart = match.index + full.indexOf('axiom');
    const keywordEnd = keywordStart + (match[1]?.length ?? 5);
    const name = match[2] ?? '<unnamed>';
    const location = offsetToLocation(index, filePath, keywordStart, keywordEnd);
    warnings.push({
      ruleId: 'antt-axiom-decl',
      severity: 'error',
      message: `Axiom declaration \`${name}\` introduces an unproven assumption.`,
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Prove the lemma constructively instead of declaring an `axiom`.',
    });
  }

  // 2. Probes `{! ... !}` — record ranges so holes inside a probe are not double-flagged.
  const probeRanges: Array<{ start: number; end: number }> = [];
  const probeRe = /\{![\s\S]*?!\}/g;
  while ((match = probeRe.exec(masked)) !== null) {
    const start = match.index;
    const end = match.index + match[0].length;
    probeRanges.push({ start, end });
    const location = offsetToLocation(index, filePath, start, end);
    warnings.push({
      ruleId: 'antt-probe',
      severity: 'warning',
      message: 'Unfinished AnTT probe `{! ... !}` remains in proof source.',
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Replace the probe expression with a complete proof term.',
    });
  }

  const insideProbe = (offset: number): boolean =>
    probeRanges.some((r) => offset >= r.start && offset < r.end);

  // 3. Holes `?` or `?name` preceded by start-of-file or whitespace/delimiter.
  const holeRe = /(^|[\s()[\]{}=,;↦:])(\?[A-Za-z0-9_-]*)/g;
  while ((match = holeRe.exec(masked)) !== null) {
    const prefixLen = match[1]?.length ?? 0;
    const token = match[2]!;
    const start = match.index + prefixLen;
    const end = start + token.length;
    if (insideProbe(start)) {
      continue;
    }
    const location = offsetToLocation(index, filePath, start, end);
    warnings.push({
      ruleId: 'antt-hole',
      severity: 'warning',
      message: `Unfilled AnTT proof hole \`${token}\` leaves a proof obligation open.`,
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Fill the hole with a valid proof term or tactic.',
    });
  }

  return sortWarnings(warnings);
}

/**
 * Analyzes a Rattle (`.rt`) file for trust-boundary escapes and vacuous contracts:
 * - `#![dialect(Rust)]` / `#[dialect(Rust)]` (`rattle-rust-dialect`)
 * - `extern "C"` / non-Rattle `extern`, `asm fn`, `unsafe` (`rattle-foreign-unsafe`)
 * - `ensures { ⊤ }`, `requires { ⊥ }`, `panics_only_if { ⊤ }` (`rattle-vacuous-contract`)
 */
export function analyzeRattleSource(
  content: string,
  filePath = 'src/lib.rt',
): readonly CheatWarning[] {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const index = buildLineIndex(normalized);
  // Preserve double-quoted ABI strings for `extern "C"` detection, while masking comments & char literals.
  const maskedWithStrings = maskRattleCommentsAndLiterals(normalized, true);
  const maskedNoStrings = maskRattleCommentsAndLiterals(normalized, false);
  const warnings: CheatWarning[] = [];

  let match: RegExpExecArray | null;

  // 1. `#![dialect(Rust)]` / `#[dialect(Rust)]`
  const rustDialectRe = /#!?\[\s*dialect\s*\(\s*Rust\s*\)\s*\]/g;
  while ((match = rustDialectRe.exec(maskedNoStrings)) !== null) {
    const location = offsetToLocation(index, filePath, match.index, match.index + match[0].length);
    warnings.push({
      ruleId: 'rattle-rust-dialect',
      severity: 'error',
      message: '`dialect(Rust)` opts out of Rattle verification semantics.',
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Remove `dialect(Rust)` so Rattle enforces contracts and proofs.',
    });
  }

  // 2a. Foreign `extern` blocks / functions (excluding `extern "Rattle"` which is verified)
  const externRe = /\bextern(?:\s+"([^"]*)")?\s*(?=\{|fn\b)/g;
  while ((match = externRe.exec(maskedWithStrings)) !== null) {
    // Verify `extern` was not inside a string literal by checking maskedNoStrings at the same offset.
    if (maskedNoStrings.slice(match.index, match.index + 6) !== 'extern') {
      continue;
    }
    const abi = match[1];
    if (abi === 'Rattle') {
      continue;
    }
    const location = offsetToLocation(index, filePath, match.index, match.index + match[0].length);
    const abiLabel = abi !== undefined ? ` "${abi}"` : '';
    warnings.push({
      ruleId: 'rattle-foreign-unsafe',
      severity: 'warning',
      message: `Foreign \`extern${abiLabel}\` declaration crosses an unverified trust boundary.`,
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Audit foreign contracts carefully or replace with verified Rattle code.',
    });
  }

  // 2b. `asm fn`
  const asmFnRe = /\basm\s+fn\b/g;
  while ((match = asmFnRe.exec(maskedNoStrings)) !== null) {
    const location = offsetToLocation(index, filePath, match.index, match.index + match[0].length);
    warnings.push({
      ruleId: 'rattle-foreign-unsafe',
      severity: 'warning',
      message: 'Inline assembly `asm fn` bypasses Rattle proof verification.',
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Isolate and formally audit assembly routines inside the crate trust boundary.',
    });
  }

  // 2c. `unsafe` fn / block / trait / impl
  const unsafeRe = /\bunsafe\s+(?:fn\b|trait\b|impl\b|\{)/g;
  while ((match = unsafeRe.exec(maskedNoStrings)) !== null) {
    const location = offsetToLocation(index, filePath, match.index, match.index + match[0].length);
    warnings.push({
      ruleId: 'rattle-foreign-unsafe',
      severity: 'warning',
      message: '`unsafe` construct introduces an unchecked trust boundary.',
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Eliminate `unsafe` or document its safety invariants in the threat model.',
    });
  }

  // 3. Vacuous contracts:
  //    - `ensures [name] { ⊤ }` / `ensures* [name] { ⊤ }` / `ensures { true | True }`
  //    - `requires [name] { ⊥ }` / `requires* [name] { ⊥ }` / `requires { false | False }`
  //    - `panics_only_if { ⊤ }` / `panics_only_if { true | True }`
  //    Note: `panics_only_if { ⊥ }` means "never panics" and is intentionally NOT flagged.
  const vacuousEnsuresRe =
    /\bensures\*?(?:\s+[A-Za-z_][A-Za-z0-9_]*)?\s*\{\s*(⊤|True|true)\s*\}/g;
  while ((match = vacuousEnsuresRe.exec(maskedNoStrings)) !== null) {
    const location = offsetToLocation(index, filePath, match.index, match.index + match[0].length);
    warnings.push({
      ruleId: 'rattle-vacuous-contract',
      severity: 'warning',
      message: `Vacuous postcondition \`${match[0].replace(/\s+/g, ' ')}\` proves nothing about the result.`,
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Replace the trivial `⊤` postcondition with a meaningful functional specification.',
    });
  }

  const vacuousRequiresRe =
    /\brequires\*?(?:\s+[A-Za-z_][A-Za-z0-9_]*)?\s*\{\s*(⊥|False|false)\s*\}/g;
  while ((match = vacuousRequiresRe.exec(maskedNoStrings)) !== null) {
    const location = offsetToLocation(index, filePath, match.index, match.index + match[0].length);
    warnings.push({
      ruleId: 'rattle-vacuous-contract',
      severity: 'warning',
      message: `Impossible precondition \`${match[0].replace(/\s+/g, ' ')}\` makes all postconditions vacuously true.`,
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Replace `⊥` with the actual domain precondition required by callers.',
    });
  }

  const vacuousPanicRe = /\bpanics_only_if\s*\{\s*(⊤|True|true)\s*\}/g;
  while ((match = vacuousPanicRe.exec(maskedNoStrings)) !== null) {
    const location = offsetToLocation(index, filePath, match.index, match.index + match[0].length);
    warnings.push({
      ruleId: 'rattle-vacuous-contract',
      severity: 'warning',
      message: `Trivial \`${match[0].replace(/\s+/g, ' ')}\` allows panicking unconditionally.`,
      location,
      snippet: snippetAtLine(index, location.line),
      suggestion: 'Tighten `panics_only_if` to the exact conditions under which a panic is acceptable.',
    });
  }

  return sortWarnings(warnings);
}

/** Analyzes Rattle verdict output text for `axiom <name>, in <place>` lines. */
export function analyzeVerdictOutput(
  content: string,
  filePath = '<verdict>',
): readonly CheatWarning[] {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const warnings: CheatWarning[] = [];
  const verdictAxiomRe = /^axiom\s+([^\s,]+),\s+in\s+(.+?)\s*$/;

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? '').trim();
    const match = verdictAxiomRe.exec(trimmed);
    if (!match?.[1] || !match[2]) {
      continue;
    }
    warnings.push({
      ruleId: 'verdict-axiom',
      severity: 'warning',
      message: `Verdict relies on axiom \`${match[1]}\` (declared in ${match[2]}).`,
      location: { filePath, line: i + 1, column: 1 },
      snippet: trimmed,
      suggestion: 'Remove or explicitly justify this axiom in the crate trust boundary.',
    });
  }

  return warnings;
}

/** Dispatches anti-cheat analysis automatically based on `filePath` extension/name. */
export function analyzeFileContent(
  content: string,
  filePath: string,
  options: AntiCheatScanOptions = {},
): readonly CheatWarning[] {
  switch (detectDiagnosticFileKind(filePath)) {
    case 'bazel':
      return analyzeBazelBuild(content, filePath, options);
    case 'rattle':
      return analyzeRattleSource(content, filePath);
    case 'antt':
      return analyzeAnttSource(content, filePath);
    case 'unknown':
      return [];
  }
}

function sortWarnings(warnings: CheatWarning[]): readonly CheatWarning[] {
  return [...warnings].sort((a, b) => {
    if (a.location.line !== b.location.line) {
      return a.location.line - b.location.line;
    }
    return (a.location.column ?? 1) - (b.location.column ?? 1);
  });
}

// ---------------------------------------------------------------------------
// VS Code DiagnosticCollection Integration (dependency-injected for testability)
// ---------------------------------------------------------------------------

/** Minimal subset of the `vscode` namespace needed to publish diagnostics. */
export interface VsCodeDiagnosticsApi {
  readonly Range: new (
    startLine: number,
    startCharacter: number,
    endLine: number,
    endCharacter: number,
  ) => vscode.Range;
  readonly Diagnostic: new (
    range: vscode.Range,
    message: string,
    severity?: vscode.DiagnosticSeverity,
  ) => vscode.Diagnostic;
  readonly DiagnosticSeverity: {
    readonly Error: vscode.DiagnosticSeverity;
    readonly Warning: vscode.DiagnosticSeverity;
    readonly Information: vscode.DiagnosticSeverity;
  };
  readonly Uri: {
    file(path: string): vscode.Uri;
  };
}

function toVsCodeSeverity(
  api: VsCodeDiagnosticsApi,
  severity: CheatSeverity,
): vscode.DiagnosticSeverity {
  switch (severity) {
    case 'error':
      return api.DiagnosticSeverity.Error;
    case 'warning':
      return api.DiagnosticSeverity.Warning;
    case 'info':
      return api.DiagnosticSeverity.Information;
  }
}

function toVsCodeRange(api: VsCodeDiagnosticsApi, loc: SourceLocation): vscode.Range {
  const startLine = Math.max(0, loc.line - 1);
  const startCol = Math.max(0, (loc.column ?? 1) - 1);
  const endLine = Math.max(startLine, (loc.endLine ?? loc.line) - 1);
  const endCol =
    loc.endColumn !== undefined
      ? Math.max(0, loc.endColumn - 1)
      : startCol + 1;
  return new api.Range(startLine, startCol, endLine, Math.max(endCol, startLine === endLine ? startCol + 1 : endCol));
}

/** Converts a `CheatWarning` into a VS Code `Diagnostic`. */
export function cheatWarningToVsCodeDiagnostic(
  api: VsCodeDiagnosticsApi,
  warning: CheatWarning,
): vscode.Diagnostic {
  const range = toVsCodeRange(api, warning.location);
  const fullMessage = warning.suggestion
    ? `${warning.message} (${warning.suggestion})`
    : warning.message;
  const diagnostic = new api.Diagnostic(
    range,
    fullMessage,
    toVsCodeSeverity(api, warning.severity),
  );
  diagnostic.source = 'rattle-anticheat';
  diagnostic.code = warning.ruleId;
  return diagnostic;
}

/** Converts an `OpenGoal` with a source location into a VS Code `Diagnostic`. */
export function openGoalToVsCodeDiagnostic(
  api: VsCodeDiagnosticsApi,
  goal: OpenGoal,
): vscode.Diagnostic | null {
  if (!goal.location) {
    return null;
  }
  const range = toVsCodeRange(api, goal.location);
  const summary = goal.failureReason
    ? `Open goal \`${goal.name}\` in \`${goal.functionName}\`: ${goal.target} — ${goal.failureReason}`
    : `Open goal \`${goal.name}\` in \`${goal.functionName}\`: ⊢ ${goal.target}`;
  const severity =
    goal.status === 'tactic-failed'
      ? api.DiagnosticSeverity.Error
      : api.DiagnosticSeverity.Warning;
  const diagnostic = new api.Diagnostic(range, summary, severity);
  diagnostic.source = 'rattle-proof';
  diagnostic.code = `open-goal:${goal.status}`;
  return diagnostic;
}

/**
 * Manages VS Code `DiagnosticCollection` updates for static anti-cheat checks
 * and live proof-run results.
 */
export class RattleDiagnosticsController {
  constructor(
    private readonly api: VsCodeDiagnosticsApi,
    private readonly collection: vscode.DiagnosticCollection,
    private readonly options: AntiCheatScanOptions = {},
  ) {}

  /** Scans a single document and updates its diagnostics in the collection. */
  scanDocument(document: Pick<vscode.TextDocument, 'uri' | 'getText'>): readonly CheatWarning[] {
    const warnings = analyzeFileContent(document.getText(), document.uri.fsPath, this.options);
    const vsDiagnostics = warnings.map((w) => cheatWarningToVsCodeDiagnostic(this.api, w));
    this.collection.set(document.uri, vsDiagnostics);
    return warnings;
  }

  /** Publishes diagnostics and open-goal markers from a `ProofRunResult` grouped by file path. */
  publishProofRun(
    result: ProofRunResult,
    resolveFilePath: (relativePath: string) => string = (p) => p,
  ): void {
    const byFile = new Map<string, vscode.Diagnostic[]>();

    const push = (filePath: string, diag: vscode.Diagnostic): void => {
      const resolved = resolveFilePath(filePath);
      const list = byFile.get(resolved);
      if (list) {
        list.push(diag);
      } else {
        byFile.set(resolved, [diag]);
      }
    };

    for (const goal of result.openGoals) {
      if (!goal.location) {
        continue;
      }
      const diag = openGoalToVsCodeDiagnostic(this.api, goal);
      if (diag) {
        push(goal.location.filePath, diag);
      }
    }

    for (const d of result.diagnostics) {
      if (!d.location) {
        continue;
      }
      const range = toVsCodeRange(this.api, d.location);
      const diag = new this.api.Diagnostic(
        range,
        d.message,
        toVsCodeSeverity(this.api, d.severity),
      );
      diag.source = 'rattle-proof';
      push(d.location.filePath, diag);
    }

    for (const [filePath, diags] of byFile) {
      this.collection.set(this.api.Uri.file(filePath), diags);
    }
  }

  clearDocument(uri: vscode.Uri): void {
    this.collection.delete(uri);
  }

  clearAll(): void {
    this.collection.clear();
  }
}
