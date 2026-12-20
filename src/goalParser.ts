import type {
  CheatWarning,
  GoalFact,
  GoalFactKind,
  OpenGoal,
  OpenGoalStatus,
  ProofDiagnostic,
  SourceLocation,
} from './protocol.js';

/** Structured result produced by parsing raw Rattle `.dev`, AnTT, and verdict output. */
export interface ParsedProofOutput {
  readonly openGoals: readonly OpenGoal[];
  readonly diagnostics: readonly ProofDiagnostic[];
  readonly cheatWarnings: readonly CheatWarning[];
  readonly axioms: readonly string[];
  readonly passedTrial: boolean;
  readonly crateName?: string;
  readonly trialCrateName?: string;
  readonly trialOnlyPrefix?: string;
  readonly trialConflicting?: boolean;
  readonly reportedErrorCount?: number;
}

// CSI sequences (e.g. SGR colors), OSC sequences (hyperlinks/titles), and 2-byte ESC codes.
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_RE = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

const RATTLE_GOAL_ERROR_RE =
  /^error(?:\[[^\]]+\])?:\s+`([^`]+)`\s+has goals\s+(.+)$/;
const GENERIC_DIAGNOSTIC_RE =
  /^(error|warning)(?:\[([^\]]+)\])?:\s+(.+)$/;
const BAZEL_ERROR_RE =
  /^ERROR:\s+(.+)$/;
const BAZEL_LOC_PREFIX_RE =
  /^([^:\s][^:]*):(\d+)(?::(\d+))?:\s*(.+)$/;
const ARROW_LOCATION_RE =
  /^\s*-->\s+(.+?):(\d+):(\d+)\s*$/;
const ANTT_GOAL_HEADER_RE =
  /^([^\s:][^:]*):(\d+):(\d+):\s+(goal|probe)\s+(\S+)\s+in\s+`([^`]+)`\s*$/;
const VERDICT_AXIOM_RE =
  /^axiom\s+([^\s,]+),\s+in\s+(.+)$/;
const TRIAL_PASS_RE =
  /^([A-Za-z0-9_.:-]+)\s+passes its trial(?:,\s+given\s+--only\s+([A-Za-z0-9_.:/-]+))?\.\s+Only a build checks the rest, and gives a verdict\.$/;
const SUMMARY_ERROR_COUNT_RE =
  /^found\s+(\d+)\s+errors?$/i;
const GOAL_HEADER_RE =
  /^(\s*)goal\s+`([^`]+)`:\s*(.*)$/;
const SKELETON_INTRO_RE =
  /^\s*(?:(?:otherwise\s+)?answer each goal in [^,]+,\s*like this:|give those in [^,]+,\s*like this:)\s*$/;
const CRATE_FROM_USE_RE =
  /\bfrom\s+Rattle\.([A-Za-z0-9_-]+)\.crate\./;
const COUNTEREXAMPLE_RE =
  /^--\s*possible counterexample:\s*(.+)$/;
const TACTIC_REFUSAL_RE =
  /^--\s*`([^`]+)`\s+can't prove\b(.*)$/;
const TURNSTILE_RE =
  /^\s*⊢\s*(.*)$/;

function isBlankLine(line: string): boolean {
  for (let i = 0; i < line.length; i += 1) {
    const code = line.charCodeAt(i);
    if (code !== 32 && code !== 9 && code !== 13 && code !== 12 && code !== 11) {
      return false;
    }
  }
  return true;
}

function isSourceGutterLine(line: string): boolean {
  let i = 0;
  const len = line.length;
  while (i < len && (line[i] === ' ' || line[i] === '\t')) {
    i += 1;
  }
  while (i < len && line.charCodeAt(i) >= 48 && line.charCodeAt(i) <= 57) {
    i += 1;
  }
  while (i < len && (line[i] === ' ' || line[i] === '\t')) {
    i += 1;
  }
  return i < len && line[i] === '|';
}

function splitComputedSuffix(body: string): { readonly target: string; readonly computed?: string } {
  if (!body.endsWith(')')) {
    return { target: body };
  }
  const marker = '(computed:';
  const idx = body.lastIndexOf(marker);
  if (idx <= 0 || !/\s/.test(body[idx - 1]!)) {
    return { target: body };
  }
  const afterMarker = body.slice(idx + marker.length, -1);
  if (afterMarker.length === 0 || !/^\s/.test(afterMarker)) {
    return { target: body };
  }
  const computed = afterMarker.trim();
  const target = body.slice(0, idx).trimEnd();
  if (computed.length === 0 || target.length === 0) {
    return { target: body };
  }
  return { target, computed };
}

/** Removes ANSI escape codes and normalizes CRLF/CR line endings to LF. */
export function stripAnsi(input: string): string {
  if (input.length === 0) {
    return '';
  }
  return input
    .replace(ANSI_ESCAPE_RE, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
}

function leadingSpaces(line: string): number {
  let count = 0;
  while (count < line.length) {
    const ch = line[count];
    if (ch === ' ') {
      count += 1;
    } else if (ch === '\t') {
      count += 2;
    } else {
      break;
    }
  }
  return count;
}

function dedentLines(lines: readonly string[]): string {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) {
    return '';
  }
  let minIndent = Infinity;
  for (const line of nonEmpty) {
    const indent = leadingSpaces(line);
    if (indent < minIndent) {
      minIndent = indent;
    }
  }
  if (!Number.isFinite(minIndent)) {
    minIndent = 0;
  }
  return lines
    .map((line) => (line.trim().length === 0 ? '' : line.slice(Math.min(minIndent, line.length))))
    .join('\n')
    .trim();
}

/**
 * Parses a single fact or binder line such as:
 * - `args.a : ℕ`
 * - `requires : a ≤ b`
 * - `x : ℕ ≔ 42 (not in scope)`
 * - `A : Type ℓ (implicit: {A})`
 */
function parseFactLine(rawLine: string, defaultKind: GoalFactKind): GoalFact | null {
  let text = rawLine.trim();
  if (text.length === 0) {
    return null;
  }

  let notInScope = false;
  if (text.endsWith('(not in scope)')) {
    notInScope = true;
    text = text.slice(0, -'(not in scope)'.length).trimEnd();
  }

  let implicitNote: string | undefined;
  if (text.endsWith(')')) {
    const impMarker = '(implicit:';
    const impIdx = text.lastIndexOf(impMarker);
    if (impIdx >= 0) {
      const candidate = text.slice(impIdx);
      const inner = candidate.slice(impMarker.length, -1);
      if (inner.length > 0 && !inner.includes(')') && inner.trim().length > 0) {
        implicitNote = candidate;
        text = text.slice(0, impIdx).trimEnd();
      }
    }
  }

  if (text.startsWith('unfolding ')) {
    const fact: GoalFact = {
      name: text.slice('unfolding '.length).trim() || 'unfolding',
      type: text,
      kind: 'unfolding',
      ...(notInScope ? { notInScope: true } : {}),
      ...(implicitNote !== undefined ? { implicitNote } : {}),
    };
    return fact;
  }

  const colonIdx = text.indexOf(':');
  if (colonIdx <= 0) {
    return null;
  }

  const name = text.slice(0, colonIdx).trim();
  const rest = text.slice(colonIdx + 1).trim();
  if (name.length === 0 || rest.length === 0) {
    return null;
  }

  const defIdx = rest.indexOf('≔');
  if (defIdx >= 0) {
    const typePart = rest.slice(0, defIdx).trim();
    const valuePart = rest.slice(defIdx + 1).trim();
    return {
      name,
      type: typePart || 'unknown',
      value: valuePart,
      kind: 'definition',
      ...(notInScope ? { notInScope: true } : {}),
      ...(implicitNote !== undefined ? { implicitNote } : {}),
    };
  }

  return {
    name,
    type: rest,
    kind: defaultKind,
    ...(notInScope ? { notInScope: true } : {}),
    ...(implicitNote !== undefined ? { implicitNote } : {}),
  };
}

function parseCounterexampleLine(
  body: string,
  facts: readonly GoalFact[],
): readonly GoalFact[] {
  const factTypeByName = new Map<string, string>();
  for (const fact of facts) {
    factTypeByName.set(fact.name, fact.type);
    const dotIdx = fact.name.lastIndexOf('.');
    if (dotIdx >= 0 && dotIdx + 1 < fact.name.length) {
      const shortName = fact.name.slice(dotIdx + 1);
      if (!factTypeByName.has(shortName)) {
        factTypeByName.set(shortName, fact.type);
      }
    }
  }

  const entries: GoalFact[] = [];
  for (const part of body.split(',')) {
    const trimmed = part.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const name = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    if (name.length === 0 || value.length === 0) {
      continue;
    }
    const inferredType = factTypeByName.get(name) ?? 'unknown';
    entries.push({
      name,
      type: inferredType,
      value,
      kind: 'counterexample',
    });
  }
  return entries;
}

function isTopLevelBoundary(line: string): boolean {
  if (line.length === 0) {
    return false;
  }
  if (/^\s/.test(line)) {
    return false;
  }
  return (
    RATTLE_GOAL_ERROR_RE.test(line) ||
    GENERIC_DIAGNOSTIC_RE.test(line) ||
    BAZEL_ERROR_RE.test(line) ||
    ANTT_GOAL_HEADER_RE.test(line) ||
    VERDICT_AXIOM_RE.test(line) ||
    TRIAL_PASS_RE.test(line) ||
    SUMMARY_ERROR_COUNT_RE.test(line)
  );
}

interface PendingGoalDraft {
  name: string;
  targetLines: string[];
  facts: GoalFact[];
  failureNotes: string[];
  counterexample: GoalFact[];
  tacticFailed: boolean;
  startLineIdx: number;
  endLineIdx: number;
}

function makeUniqueGoalId(
  functionName: string,
  goalName: string,
  seenIds: Map<string, number>,
): string {
  const base = `${functionName}:${goalName}`;
  const count = seenIds.get(base) ?? 0;
  seenIds.set(base, count + 1);
  return count === 0 ? base : `${base}#${count + 1}`;
}

function parseRattleGoalBlock(
  lines: readonly string[],
  startIdx: number,
  functionName: string,
  headerReason: string,
  seenIds: Map<string, number>,
): {
  nextIdx: number;
  goals: OpenGoal[];
  crateName?: string;
} {
  let idx = startIdx + 1;
  let location: SourceLocation | undefined;
  let crateName: string | undefined;

  const blockStatus: OpenGoalStatus = headerReason.includes("tactic doesn't prove")
    ? 'tactic-failed'
    : 'unanswered';

  // Collect block lines until the next top-level boundary (or end of input).
  // Allow blank lines inside a block only if the next non-blank line is indented.
  let endIdx = lines.length;
  for (let scan = idx; scan < lines.length; scan += 1) {
    const current = lines[scan] ?? '';
    if (isTopLevelBoundary(current)) {
      endIdx = scan;
      break;
    }
    if (isBlankLine(current)) {
      let lookahead = scan + 1;
      while (lookahead < lines.length && isBlankLine(lines[lookahead] ?? '')) {
        lookahead += 1;
      }
      const nextLine = lines[lookahead];
      if (nextLine === undefined || !/^\s/.test(nextLine)) {
        endIdx = scan;
        break;
      }
      // Advance directly past the contiguous blank run so each line is scanned once (O(n)).
      scan = lookahead - 1;
    }
  }

  let currentFacts: GoalFact[] = [];
  const drafts: PendingGoalDraft[] = [];
  let activeGoal: PendingGoalDraft | null = null;
  let inKnown = false;
  let knownIndent = 0;
  let inSkeleton = false;
  let skeletonIndent = 0;
  const skeletonLines: string[] = [];

  for (let i = idx; i < endIdx; i += 1) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    const indent = leadingSpaces(line);

    if (trimmed.length === 0) {
      if (inSkeleton) {
        skeletonLines.push('');
      }
      continue;
    }

    if (location === undefined) {
      const locMatch = ARROW_LOCATION_RE.exec(line);
      if (locMatch?.[1] && locMatch[2] && locMatch[3]) {
        location = {
          filePath: locMatch[1].trim(),
          line: Number.parseInt(locMatch[2], 10),
          column: Number.parseInt(locMatch[3], 10),
        };
        continue;
      }
    }

    // Skip source code gutter lines (`16 | pub fn ...`, `   | ^^^^^^`).
    if (isSourceGutterLine(line)) {
      continue;
    }

    if (SKELETON_INTRO_RE.test(line)) {
      inKnown = false;
      activeGoal = null;
      inSkeleton = true;
      skeletonIndent = indent;
      continue;
    }

    if (inSkeleton) {
      if (indent > skeletonIndent) {
        skeletonLines.push(line);
        const crateMatch = CRATE_FROM_USE_RE.exec(line);
        if (crateMatch?.[1] && crateName === undefined) {
          crateName = crateMatch[1];
        }
        continue;
      }
      inSkeleton = false;
    }

    if (trimmed === 'known:') {
      inKnown = true;
      knownIndent = indent;
      activeGoal = null;
      currentFacts = [];
      continue;
    }

    const goalMatch = GOAL_HEADER_RE.exec(line);
    if (goalMatch?.[2]) {
      inKnown = false;
      const inlineTarget = (goalMatch[3] ?? '').trim();
      activeGoal = {
        name: goalMatch[2],
        targetLines: inlineTarget.length > 0 ? [inlineTarget] : [],
        facts: [...currentFacts],
        failureNotes: [],
        counterexample: [],
        tacticFailed: blockStatus === 'tactic-failed',
        startLineIdx: i,
        endLineIdx: i,
      };
      drafts.push(activeGoal);
      continue;
    }

    if (inKnown) {
      if (indent > knownIndent) {
        const fact = parseFactLine(line, 'known');
        if (fact) {
          currentFacts.push(fact);
        } else if (currentFacts.length > 0) {
          // Continuation of a multi-line fact type.
          const last = currentFacts[currentFacts.length - 1]!;
          currentFacts[currentFacts.length - 1] = {
            ...last,
            type: `${last.type} ${trimmed}`,
          };
        }
        continue;
      }
      inKnown = false;
    }

    if (activeGoal !== null) {
      if (
        trimmed.startsWith('if a goal is false,') ||
        trimmed.startsWith('otherwise ')
      ) {
        activeGoal = null;
        continue;
      }

      const ceMatch = COUNTEREXAMPLE_RE.exec(trimmed);
      if (ceMatch?.[1]) {
        activeGoal.counterexample.push(...parseCounterexampleLine(ceMatch[1], activeGoal.facts));
        activeGoal.endLineIdx = i;
        continue;
      }

      const tacticMatch = TACTIC_REFUSAL_RE.exec(trimmed);
      if (tacticMatch) {
        activeGoal.tacticFailed = true;
        activeGoal.failureNotes.push(trimmed.replace(/^--\s*/, ''));
        activeGoal.endLineIdx = i;
        continue;
      }

      if (trimmed.startsWith('--')) {
        // Instructional comments such as `-- to prove it by hand, fill the field ...`
        // stay in rawBlock without overriding tactic refusal notes.
        activeGoal.endLineIdx = i;
        continue;
      }

      activeGoal.targetLines.push(trimmed);
      activeGoal.endLineIdx = i;
    }
  }

  const skeleton = dedentLines(skeletonLines);
  const fullRawBlock = lines.slice(startIdx, endIdx).join('\n').trimEnd();
  const goals: OpenGoal[] = [];

  if (drafts.length === 0) {
    // Truncated output before any `goal` section appeared: still surface the open-goal error.
    const id = makeUniqueGoalId(functionName, 'unknown', seenIds);
    goals.push({
      id,
      name: 'unknown',
      functionName,
      ...(crateName !== undefined ? { crateName } : {}),
      source: 'rattle-dev',
      status: blockStatus,
      ...(location !== undefined ? { location } : {}),
      target: headerReason.trim(),
      facts: currentFacts,
      ...(skeleton.length > 0 ? { skeleton } : {}),
      rawBlock: fullRawBlock,
    });
  } else {
    for (const draft of drafts) {
      const id = makeUniqueGoalId(functionName, draft.name, seenIds);
      const status: OpenGoalStatus = draft.tacticFailed ? 'tactic-failed' : blockStatus;
      const target = draft.targetLines.join('\n').trim() || '<truncated goal target>';
      const failureReason =
        draft.failureNotes.length > 0 ? draft.failureNotes.join('\n') : undefined;
      const goal: OpenGoal = {
        id,
        name: draft.name,
        functionName,
        ...(crateName !== undefined ? { crateName } : {}),
        source: 'rattle-dev',
        status,
        ...(location !== undefined ? { location } : {}),
        target,
        facts: draft.facts,
        ...(failureReason !== undefined ? { failureReason } : {}),
        ...(draft.counterexample.length > 0 ? { counterexample: draft.counterexample } : {}),
        ...(skeleton.length > 0 ? { skeleton } : {}),
        rawBlock:
          drafts.length === 1
            ? fullRawBlock
            : lines.slice(draft.startLineIdx, draft.endLineIdx + 1).join('\n').trimEnd(),
      };
      goals.push(goal);
    }
  }

  return {
    nextIdx: endIdx,
    goals,
    ...(crateName !== undefined ? { crateName } : {}),
  };
}

function parseAnttGoalBlock(
  lines: readonly string[],
  startIdx: number,
  match: RegExpExecArray,
  seenIds: Map<string, number>,
): { nextIdx: number; goal: OpenGoal } {
  const filePath = match[1]!;
  const lineNum = Number.parseInt(match[2]!, 10);
  const colNum = Number.parseInt(match[3]!, 10);
  const kindWord = match[4]!;
  const goalName = match[5]!;
  const functionName = match[6]!;

  let endIdx = lines.length;
  for (let scan = startIdx + 1; scan < lines.length; scan += 1) {
    const current = lines[scan] ?? '';
    if (current.trim().length === 0 || isTopLevelBoundary(current) || !/^\s/.test(current)) {
      endIdx = scan;
      break;
    }
  }

  const facts: GoalFact[] = [];
  let sawTurnstile = false;
  const targetLines: string[] = [];
  let computedTarget: string | undefined;
  const failureLines: string[] = [];

  for (let i = startIdx + 1; i < endIdx; i += 1) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }

    if (!sawTurnstile) {
      const tsMatch = TURNSTILE_RE.exec(line);
      if (tsMatch) {
        sawTurnstile = true;
        const body = (tsMatch[1] ?? '').trim();
        const split = splitComputedSuffix(body);
        if (split.computed !== undefined) {
          targetLines.push(split.target);
          computedTarget = split.computed;
        } else if (body.length > 0) {
          targetLines.push(body);
        }
        continue;
      }

      const fact = parseFactLine(line, 'binder');
      if (fact) {
        facts.push(fact);
      } else if (facts.length > 0) {
        const last = facts[facts.length - 1]!;
        facts[facts.length - 1] = {
          ...last,
          type: `${last.type} ${trimmed}`,
        };
      }
      continue;
    }

    failureLines.push(trimmed);
  }

  const isProbe = kindWord === 'probe' || goalName.startsWith('{!');
  const status: OpenGoalStatus = isProbe ? 'probe' : 'hole';
  const id = makeUniqueGoalId(functionName, goalName, seenIds);
  const failureReason = failureLines.length > 0 ? failureLines.join('\n') : undefined;
  const rawBlock = lines.slice(startIdx, endIdx).join('\n').trimEnd();

  const goal: OpenGoal = {
    id,
    name: goalName,
    functionName,
    source: 'antt-check',
    status,
    location: {
      filePath,
      line: lineNum,
      column: colNum,
    },
    target: targetLines.join('\n').trim() || '<truncated goal target>',
    ...(computedTarget !== undefined ? { computedTarget } : {}),
    facts,
    ...(failureReason !== undefined ? { failureReason } : {}),
    rawBlock,
  };

  return { nextIdx: endIdx, goal };
}

function parseGenericDiagnosticBlock(
  lines: readonly string[],
  startIdx: number,
  severity: 'error' | 'warning',
  message: string,
): { nextIdx: number; diagnostic: ProofDiagnostic } {
  let endIdx = startIdx + 1;
  let location: SourceLocation | undefined;

  while (endIdx < lines.length) {
    const current = lines[endIdx] ?? '';
    if (current.trim().length === 0 || isTopLevelBoundary(current) || !/^\s/.test(current)) {
      break;
    }
    if (location === undefined) {
      const locMatch = ARROW_LOCATION_RE.exec(current);
      if (locMatch?.[1] && locMatch[2] && locMatch[3]) {
        location = {
          filePath: locMatch[1].trim(),
          line: Number.parseInt(locMatch[2], 10),
          column: Number.parseInt(locMatch[3], 10),
        };
      }
    }
    endIdx += 1;
  }

  const rawBlock = lines.slice(startIdx, endIdx).join('\n').trimEnd();
  return {
    nextIdx: endIdx,
    diagnostic: {
      severity,
      message: message.trim(),
      ...(location !== undefined ? { location } : {}),
      rawBlock,
    },
  };
}

/**
 * Pure parser for Rattle `.dev`, AnTT hole/probe, Bazel error, and verdict axiom outputs.
 * Gracefully handles ANSI colors, mixed stdout/stderr streams, and truncated output.
 */
export function parseProofOutput(stdout: string, stderr = ''): ParsedProofOutput {
  const cleanedOut = stripAnsi(stdout);
  const cleanedErr = stripAnsi(stderr);
  const combined =
    cleanedOut.length > 0 && cleanedErr.length > 0
      ? `${cleanedOut}\n${cleanedErr}`
      : cleanedOut.length > 0
        ? cleanedOut
        : cleanedErr;

  if (combined.trim().length === 0) {
    return {
      openGoals: [],
      diagnostics: [],
      cheatWarnings: [],
      axioms: [],
      passedTrial: false,
    };
  }

  const lines = combined.split('\n');
  const openGoals: OpenGoal[] = [];
  const diagnostics: ProofDiagnostic[] = [];
  const cheatWarnings: CheatWarning[] = [];
  const axioms: string[] = [];
  const seenIds = new Map<string, number>();

  let passedTrial = false;
  let crateName: string | undefined;
  let trialCrateName: string | undefined;
  let trialOnlyPrefix: string | undefined;
  let trialConflicting = false;
  let reportedErrorCount: number | undefined;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      i += 1;
      continue;
    }

    const trialMatch = TRIAL_PASS_RE.exec(trimmed);
    if (trialMatch?.[1]) {
      const matchedCrate = trialMatch[1];
      const matchedPrefix = trialMatch[2];
      if (
        passedTrial &&
        (trialCrateName !== matchedCrate || trialOnlyPrefix !== matchedPrefix)
      ) {
        trialConflicting = true;
      }
      passedTrial = true;
      crateName = matchedCrate;
      trialCrateName = matchedCrate;
      trialOnlyPrefix = matchedPrefix;
      i += 1;
      continue;
    }

    const summaryMatch = SUMMARY_ERROR_COUNT_RE.exec(trimmed);
    if (summaryMatch?.[1]) {
      const count = Number.parseInt(summaryMatch[1], 10);
      reportedErrorCount =
        reportedErrorCount === undefined ? count : Math.max(reportedErrorCount, count);
      i += 1;
      continue;
    }

    const rattleGoalMatch = RATTLE_GOAL_ERROR_RE.exec(line);
    if (rattleGoalMatch?.[1] && rattleGoalMatch[2]) {
      const parsed = parseRattleGoalBlock(
        lines,
        i,
        rattleGoalMatch[1],
        rattleGoalMatch[2],
        seenIds,
      );
      openGoals.push(...parsed.goals);
      if (parsed.crateName !== undefined && crateName === undefined) {
        crateName = parsed.crateName;
      }
      i = parsed.nextIdx;
      continue;
    }

    const anttGoalMatch = ANTT_GOAL_HEADER_RE.exec(line);
    if (anttGoalMatch) {
      const parsed = parseAnttGoalBlock(lines, i, anttGoalMatch, seenIds);
      openGoals.push(parsed.goal);
      i = parsed.nextIdx;
      continue;
    }

    const axiomMatch = VERDICT_AXIOM_RE.exec(trimmed);
    if (axiomMatch?.[1] && axiomMatch[2]) {
      const axiomName = axiomMatch[1];
      const origin = axiomMatch[2];
      let signature: string | undefined;
      const nextLine = lines[i + 1] ?? '';
      if (i + 1 < lines.length && /^\s/.test(nextLine) && !isBlankLine(nextLine)) {
        signature = nextLine.trim();
      }
      const axiomEntry =
        signature !== undefined
          ? `${axiomName} (in ${origin}): ${signature}`
          : `${axiomName} (in ${origin})`;
      axioms.push(axiomEntry);
      cheatWarnings.push({
        ruleId: 'verdict-axiom',
        severity: 'warning',
        message: `Verdict relies on axiom \`${axiomName}\` (declared in ${origin}).`,
        location: { filePath: '<verdict>', line: i + 1, column: 1 },
        snippet: trimmed,
        suggestion: 'Remove or explicitly justify this axiom in the crate trust boundary.',
      });
      i += signature !== undefined ? 2 : 1;
      continue;
    }

    const bazelMatch = BAZEL_ERROR_RE.exec(line);
    if (bazelMatch?.[1]) {
      const body = bazelMatch[1].trim();
      const locMatch = BAZEL_LOC_PREFIX_RE.exec(body);
      let location: SourceLocation | undefined;
      let message = body;
      if (locMatch?.[1] && locMatch[2] && locMatch[4]) {
        location = {
          filePath: locMatch[1],
          line: Number.parseInt(locMatch[2], 10),
          ...(locMatch[3] !== undefined
            ? { column: Number.parseInt(locMatch[3], 10) }
            : {}),
        };
        message = locMatch[4].trim();
      }
      diagnostics.push({
        severity: 'error',
        message,
        ...(location !== undefined ? { location } : {}),
        rawBlock: line,
      });
      i += 1;
      continue;
    }

    const genericMatch = GENERIC_DIAGNOSTIC_RE.exec(line);
    if (genericMatch?.[1] && genericMatch[3]) {
      const severity = genericMatch[1] === 'warning' ? 'warning' : 'error';
      const codePrefix = genericMatch[2] ? `[${genericMatch[2]}] ` : '';
      const parsed = parseGenericDiagnosticBlock(
        lines,
        i,
        severity,
        `${codePrefix}${genericMatch[3]}`,
      );
      diagnostics.push(parsed.diagnostic);
      i = parsed.nextIdx;
      continue;
    }

    i += 1;
  }

  return {
    openGoals,
    diagnostics,
    cheatWarnings,
    axioms,
    passedTrial,
    ...(crateName !== undefined ? { crateName } : {}),
    ...(trialCrateName !== undefined ? { trialCrateName } : {}),
    ...(trialOnlyPrefix !== undefined ? { trialOnlyPrefix } : {}),
    ...(trialConflicting ? { trialConflicting: true } : {}),
    ...(reportedErrorCount !== undefined ? { reportedErrorCount } : {}),
  };
}

/**
 * Returns the exact compiler-suggested AnTT paste block if available,
 * or synthesizes a clean fallback proof template when compiler output was truncated.
 */
export function formatGoalCopyTemplate(goal: OpenGoal): string {
  if (goal.skeleton && goal.skeleton.trim().length > 0) {
    return goal.skeleton.trim();
  }

  const lines: string[] = [
    `-- Goal \`${goal.name}\` in \`${goal.functionName}\``,
  ];
  for (const fact of goal.facts) {
    lines.push(`--   ${fact.name} : ${fact.type}`);
  }
  lines.push(`--   ⊢ ${goal.target}`);

  if (goal.source === 'rattle-dev') {
    const crate = goal.crateName ?? 'CRATE';
    const defName = `${goal.functionName}-${goal.name}`;
    lines.push(`from Rattle.${crate}.crate.needs use ${defName}-goal`);
    lines.push(`pub ${defName} {𝓁} : ${defName}-goal {𝓁}`);
    lines.push(`${defName} known = ?${goal.name.replace(/[^A-Za-z0-9_-]/g, '_')}`);
  } else {
    lines.push(`-- Fill hole ${goal.name} in ${goal.functionName}`);
  }

  return lines.join('\n');
}

/** Groups open goals by enclosing function / declaration name while preserving encounter order. */
export function groupGoalsByFunction(
  goals: readonly OpenGoal[],
): ReadonlyMap<string, readonly OpenGoal[]> {
  const grouped = new Map<string, OpenGoal[]>();
  for (const goal of goals) {
    const bucket = grouped.get(goal.functionName);
    if (bucket) {
      bucket.push(goal);
    } else {
      grouped.set(goal.functionName, [goal]);
    }
  }
  return grouped;
}
