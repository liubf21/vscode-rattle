import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  formatGoalCopyTemplate,
  groupGoalsByFunction,
  parseProofOutput,
  stripAnsi,
} from '../src/goalParser.js';
import {
  GoalViewProvider,
  PROOF_EXPLORER_VIEW_ID,
  buildGroupedGoalSections,
  createWebviewNonce,
  escapeHtml,
  parseExplorerMessage,
  renderProofExplorerHtml,
} from '../src/goalViewProvider.js';
import { PROTOCOL_VERSION, type ProofRunResult } from '../src/protocol.js';

const REPO_ROOT = resolve(__dirname, '..');

function readFixture(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, 'fixtures', relPath), 'utf8');
}

describe('stripAnsi', () => {
  it('strips SGR colors, OSC hyperlinks, and normalizes CRLF', () => {
    const raw =
      '\u001b[1;31merror:\u001b[0m `midpoint` failed\r\n' +
      '\u001b]8;;https://example.com\u0007src/lib.rt:16:1\u001b]8;;\u0007\r';
    expect(stripAnsi(raw)).toBe('error: `midpoint` failed\nsrc/lib.rt:16:1\n');
  });

  it('handles empty strings safely', () => {
    expect(stripAnsi('')).toBe('');
  });
});

describe('parseProofOutput — Rattle .dev fixtures', () => {
  it('parses dev-open-goals.txt into structured goals, facts, counterexamples, and copyable skeletons', () => {
    const raw = readFixture('outputs/dev-open-goals.txt');
    const parsed = parseProofOutput('', raw);

    expect(parsed.passedTrial).toBe(false);
    expect(parsed.crateName).toBe('example');
    expect(parsed.reportedErrorCount).toBe(2);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.openGoals).toHaveLength(2);

    const midpoint = parsed.openGoals[0]!;
    expect(midpoint.id).toBe('midpoint:overflow_add-sum');
    expect(midpoint.functionName).toBe('midpoint');
    expect(midpoint.name).toBe('overflow_add-sum');
    expect(midpoint.crateName).toBe('example');
    expect(midpoint.source).toBe('rattle-dev');
    expect(midpoint.status).toBe('tactic-failed');
    expect(midpoint.location).toEqual({ filePath: 'src/lib.rt', line: 16, column: 1 });
    expect(midpoint.target).toBe('a / 2 + b / 2 < 256');
    expect(midpoint.facts).toHaveLength(5);
    expect(midpoint.facts[0]).toEqual({ name: 'args.a', type: 'ℕ', kind: 'known' });
    expect(midpoint.facts[2]).toEqual({ name: 'requires', type: 'a ≤ b', kind: 'known' });
    expect(midpoint.failureReason).toContain("`omega` can't prove `overflow_add-sum`");
    expect(midpoint.counterexample).toEqual([
      { name: 'a', type: 'ℕ', value: '255', kind: 'counterexample' },
      { name: 'b', type: 'ℕ', value: '255', kind: 'counterexample' },
    ]);
    expect(midpoint.skeleton).toBe(
      [
        'from Rattle.example.crate.needs use midpoint-overflow_add-sum-goal',
        'pub midpoint-overflow_add-sum {𝓁} : midpoint-overflow_add-sum-goal {𝓁}',
        '-- A tactic sees inside an `unfoldable` spec only with the line `unfolding NAME` here.',
        'midpoint-overflow_add-sum known = grind_qf',
      ].join('\n'),
    );

    const maxGoal = parsed.openGoals[1]!;
    expect(maxGoal.id).toBe('max:returns');
    expect(maxGoal.functionName).toBe('max');
    expect(maxGoal.name).toBe('returns');
    expect(maxGoal.status).toBe('unanswered');
    expect(maxGoal.location).toEqual({ filePath: 'src/lib.rt', line: 6, column: 1 });
    expect(maxGoal.target).toBe('result ≡ specs.larger x y');
    expect(maxGoal.facts).toHaveLength(3);
    expect(maxGoal.facts[2]).toEqual({
      name: 'if-x-y.branch',
      type: '(x < y) ⊎ (y ≤ x)',
      kind: 'known',
    });
    expect(maxGoal.skeleton).toContain('pub max-returns {𝓁} : max-returns-goal {𝓁}');
  });

  it('parses dev-pass.txt trial pass output with --only prefix', () => {
    const raw = readFixture('outputs/dev-pass.txt');
    const parsed = parseProofOutput(raw);

    expect(parsed.passedTrial).toBe(true);
    expect(parsed.crateName).toBe('example');
    expect(parsed.trialOnlyPrefix).toBe('midpoint');
    expect(parsed.openGoals).toEqual([]);
    expect(parsed.diagnostics).toEqual([]);
  });

  it('parses trial pass output without --only prefix', () => {
    const parsed = parseProofOutput(
      'core_crate passes its trial. Only a build checks the rest, and gives a verdict.\n',
    );
    expect(parsed.passedTrial).toBe(true);
    expect(parsed.crateName).toBe('core_crate');
    expect(parsed.trialOnlyPrefix).toBeUndefined();
  });

  it('parses antt-holes.txt including binders, computed target, and probe mismatch reason', () => {
    const raw = readFixture('outputs/antt-holes.txt');
    const parsed = parseProofOutput('', raw);

    expect(parsed.openGoals).toHaveLength(1);
    const hole = parsed.openGoals[0]!;
    expect(hole.id).toBe('unit_right:?missing_proof');
    expect(hole.source).toBe('antt-check');
    expect(hole.status).toBe('hole');
    expect(hole.name).toBe('?missing_proof');
    expect(hole.functionName).toBe('unit_right');
    expect(hole.location).toEqual({ filePath: 'src/Holes.antt', line: 19, column: 49 });
    expect(hole.target).toBe('u ⊓ a ≡ a');
    expect(hole.computedTarget).toBe('u ⊓ a ≡ a');
    expect(hole.facts).toHaveLength(5);
    expect(hole.facts[3]).toEqual({ name: 'hu', type: 'IsUnit ◌⊓◌ u', kind: 'binder' });
    expect(hole.failureReason).toContain('the term in the hole does not fit');
  });

  it('parses verdict-axioms.txt into axioms and verdict-axiom cheat warnings', () => {
    const raw = readFixture('outputs/verdict-axioms.txt');
    const parsed = parseProofOutput(raw);

    expect(parsed.axioms).toHaveLength(2);
    expect(parsed.axioms[0]).toContain('Prim.Axiom.lem');
    expect(parsed.axioms[1]).toContain('Prim.Axiom.ac');
    expect(parsed.cheatWarnings).toHaveLength(2);
    expect(parsed.cheatWarnings[0]?.ruleId).toBe('verdict-axiom');
    expect(parsed.cheatWarnings[1]?.ruleId).toBe('verdict-axiom');
  });
});

describe('parseProofOutput — edge cases, ANSI, truncation, and compiler errors', () => {
  it('handles ANSI-colored output identically to plain text', () => {
    const plain = readFixture('outputs/dev-open-goals.txt');
    const colored = plain
      .replace(/error:/g, '\u001b[1;31merror:\u001b[0m')
      .replace(/goal/g, '\u001b[33mgoal\u001b[0m');
    const parsed = parseProofOutput('', colored);

    expect(parsed.openGoals).toHaveLength(2);
    expect(parsed.openGoals[0]?.id).toBe('midpoint:overflow_add-sum');
    expect(parsed.openGoals[1]?.id).toBe('max:returns');
  });

  it('handles truncated output gracefully without crashing', () => {
    const truncated = [
      'error: `drain` has goals that proofs/ doesn\'t answer',
      '  --> src/lib.rt:20:1',
      '    known:',
      '      args.count : ℕ',
      '    goal `loop-count-init`:',
    ].join('\n');

    const parsed = parseProofOutput('', truncated);
    expect(parsed.openGoals).toHaveLength(1);
    expect(parsed.openGoals[0]?.functionName).toBe('drain');
    expect(parsed.openGoals[0]?.name).toBe('loop-count-init');
    expect(parsed.openGoals[0]?.target).toBe('<truncated goal target>');
    expect(parsed.openGoals[0]?.facts).toEqual([
      { name: 'args.count', type: 'ℕ', kind: 'known' },
    ]);

    // Fallback copy template works when skeleton was truncated away.
    const fallback = formatGoalCopyTemplate(parsed.openGoals[0]!);
    expect(fallback).toContain('pub drain-loop-count-init');
    expect(fallback).toContain('args.count : ℕ');
  });

  it('handles truncated error header before any goal line appears', () => {
    const truncatedHeader = [
      'error: `broken` has goals that its tactic doesn\'t prove',
      '  --> src/lib.rt:42:5',
    ].join('\n');
    const parsed = parseProofOutput('', truncatedHeader);
    expect(parsed.openGoals).toHaveLength(1);
    expect(parsed.openGoals[0]?.functionName).toBe('broken');
    expect(parsed.openGoals[0]?.status).toBe('tactic-failed');
    expect(parsed.openGoals[0]?.location).toEqual({ filePath: 'src/lib.rt', line: 42, column: 5 });
  });

  it('parses multiple goals under one function and disambiguates duplicate hole IDs', () => {
    const output = [
      'error: `drain` has goals that proofs/ doesn\'t answer',
      '  --> src/lib.rt:14:1',
      '    known:',
      '      args.count : ℕ ≔ 10 (not in scope)',
      '      unfolding specs.step',
      '    goal `loop-init`:',
      '      count ≡ 10',
      '    goal `loop-preserved`:',
      '      count - 1 < count',
      '    give those in proofs/Invariants.antt, like this:',
      '      abbrev pub drain {𝓁} : drain-given {𝓁, _}',
      '      drain = record { loop = λ now. now.count ≡ 0; }',
      '',
      'src/A.antt:10:5: goal ? in `lemma`',
      '    x : ℕ (implicit: {x})',
      '  ⊢ x ≡ x',
      '',
      'src/A.antt:12:5: goal ? in `lemma`',
      '    x : ℕ',
      '  ⊢ x + 0 ≡ x',
    ].join('\n');

    const parsed = parseProofOutput(output);
    expect(parsed.openGoals).toHaveLength(4);
    expect(parsed.openGoals[0]?.id).toBe('drain:loop-init');
    expect(parsed.openGoals[1]?.id).toBe('drain:loop-preserved');
    expect(parsed.openGoals[0]?.facts[0]).toEqual({
      name: 'args.count',
      type: 'ℕ',
      value: '10',
      kind: 'definition',
      notInScope: true,
    });
    expect(parsed.openGoals[0]?.facts[1]?.kind).toBe('unfolding');
    expect(parsed.openGoals[0]?.skeleton).toContain('abbrev pub drain');
    expect(parsed.openGoals[2]?.id).toBe('lemma:?');
    expect(parsed.openGoals[2]?.facts[0]?.implicitNote).toBe('(implicit: {x})');
    expect(parsed.openGoals[3]?.id).toBe('lemma:?#2');

    const grouped = groupGoalsByFunction(parsed.openGoals);
    expect([...grouped.keys()]).toEqual(['drain', 'lemma']);
    expect(grouped.get('drain')).toHaveLength(2);
    expect(grouped.get('lemma')).toHaveLength(2);
  });

  it('parses general Rust/Rattle compiler errors and Bazel ERROR lines', () => {
    const stderr = [
      'ERROR: demo/BUILD.bazel:12:5: Target //demo:demo.dev failed to build',
      'error[E0308]: mismatched types',
      '  --> src/lib.rt:9:12',
      '   |',
      ' 9 |     return true;',
      '   |            ^^^^ expected `u8`, found `bool`',
      '',
      'warning: unused variable: `tmp`',
      '  --> src/lib.rt:4:9',
    ].join('\n');

    const parsed = parseProofOutput('', stderr);
    expect(parsed.openGoals).toEqual([]);
    expect(parsed.diagnostics).toHaveLength(3);
    expect(parsed.diagnostics[0]).toMatchObject({
      severity: 'error',
      location: { filePath: 'demo/BUILD.bazel', line: 12, column: 5 },
    });
    expect(parsed.diagnostics[1]).toMatchObject({
      severity: 'error',
      message: '[E0308] mismatched types',
      location: { filePath: 'src/lib.rt', line: 9, column: 12 },
    });
    expect(parsed.diagnostics[2]).toMatchObject({
      severity: 'warning',
      message: 'unused variable: `tmp`',
      location: { filePath: 'src/lib.rt', line: 4, column: 9 },
    });
  });

  it('scales linearly on 40k blank lines, 40k binder spaces, and 40k gutter spaces without blocking', () => {
    const blanksInput =
      "error: `f` has goals that proofs/ doesn't answer\n" +
      '\n'.repeat(40_000) +
      '  known:\n    args.a : ℕ\n';
    const t0 = performance.now();
    const blanksParsed = parseProofOutput('', blanksInput);
    const blanksMs = performance.now() - t0;
    expect(blanksParsed.openGoals).toHaveLength(1);
    expect(blanksParsed.openGoals[0]?.facts).toEqual([
      { name: 'args.a', type: 'ℕ', kind: 'known' },
    ]);
    expect(blanksMs).toBeLessThan(150);

    const binderInput =
      'src/A.antt:1:1: goal ?h in `f`\n' +
      `  x :${' '.repeat(40_000)}ℕ\n` +
      '  ⊢ x ≡ x\n';
    const t1 = performance.now();
    const binderParsed = parseProofOutput('', binderInput);
    const binderMs = performance.now() - t1;
    expect(binderParsed.openGoals).toHaveLength(1);
    expect(binderParsed.openGoals[0]?.facts).toEqual([
      { name: 'x', type: 'ℕ', kind: 'binder' },
    ]);
    expect(binderMs).toBeLessThan(150);

    const gutterInput =
      "error: `f` has goals that proofs/ doesn't answer\n" +
      `${' '.repeat(40_000)}not-a-gutter\n`;
    const t2 = performance.now();
    parseProofOutput('', gutterInput);
    const gutterMs = performance.now() - t2;
    expect(gutterMs).toBeLessThan(150);

    const computedInput = `src/A.antt:1:1: goal ?h in \`f\`\n  ⊢ a${' '.repeat(40_000)}b\n`;
    const t3 = performance.now();
    const computedParsed = parseProofOutput('', computedInput);
    const computedMs = performance.now() - t3;
    expect(computedParsed.openGoals).toHaveLength(1);
    expect(computedMs).toBeLessThan(150);
  });
});

describe('GoalViewProvider & Proof Explorer HTML/protocol', () => {
  it('renders strict CSP HTML with syntactically valid inline script and escaped attributes', () => {
    const nonce = createWebviewNonce();
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);

    const html = renderProofExplorerHtml('vscode-webview://origin"injected', nonce);
    expect(html).toContain('default-src \'none\'');
    expect(html).toContain(`script-src 'nonce-${nonce}'`);
    expect(html).not.toContain('vscode-webview://origin"injected');
    expect(html).toContain('vscode-webview://origin&quot;injected');
    expect(escapeHtml('<script>"&\'' )).toBe('&lt;script&gt;&quot;&amp;&#39;');

    const scriptMatch = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch?.[1]).toBeDefined();
    // Validate the generated webview client script parses cleanly as JS.
    expect(() => new Function(scriptMatch![1]!)).not.toThrow();

    // Non-trial build must report Bazel build success rather than overclaiming full verification.
    expect(html).toContain("'Build Succeeded'");
    expect(html).toContain("'Trial Passed'");
    expect(html).not.toContain("'Verified'");
    expect(html).not.toContain('All proof obligations verified with 0 open goals.');
  });

  it('validates incoming webview messages and rejects malformed payloads', () => {
    expect(parseExplorerMessage({ type: 'ready' })).toEqual({ type: 'ready' });
    expect(parseExplorerMessage({ type: 'cancelRun' })).toEqual({ type: 'cancelRun' });
    expect(parseExplorerMessage({ type: 'runCheck', onlyPrefix: 'midpoint' })).toEqual({
      type: 'runCheck',
      onlyPrefix: 'midpoint',
    });
    expect(
      parseExplorerMessage({
        type: 'revealLocation',
        location: { filePath: 'src/lib.rt', line: 16, column: 1 },
      }),
    ).toEqual({
      type: 'revealLocation',
      location: { filePath: 'src/lib.rt', line: 16, column: 1 },
    });
    expect(
      parseExplorerMessage({
        type: 'copySkeleton',
        goalId: 'max:returns',
        skeleton: 'max-returns known = grind_qf',
      }),
    ).toEqual({
      type: 'copySkeleton',
      goalId: 'max:returns',
      skeleton: 'max-returns known = grind_qf',
    });

    expect(parseExplorerMessage(null)).toBeNull();
    expect(parseExplorerMessage({ type: 'unknown' })).toBeNull();
    expect(parseExplorerMessage({ type: 'runCheck', onlyPrefix: 123 })).toBeNull();
    expect(parseExplorerMessage({ type: 'revealLocation', location: { filePath: '', line: 0 } })).toBeNull();
    expect(parseExplorerMessage({ type: 'copySkeleton', goalId: 'a' })).toBeNull();
  });

  it('tracks state, replays on ready, groups goals, and dispatches host callbacks', async () => {
    const onRunCheck = vi.fn();
    const onCancelRun = vi.fn();
    const onRevealLocation = vi.fn();
    const onCopySkeleton = vi.fn();

    const provider = new GoalViewProvider({
      onRunCheck,
      onCancelRun,
      onRevealLocation,
      onCopySkeleton,
    });
    expect(GoalViewProvider.viewType).toBe(PROOF_EXPLORER_VIEW_ID);

    const parsed = parseProofOutput('', readFixture('outputs/dev-open-goals.txt'));
    const sections = buildGroupedGoalSections(parsed.openGoals);
    expect(sections.map((s) => s.functionName)).toEqual(['midpoint', 'max']);
    expect(sections[0]?.goals[0]?.copyTemplate).toContain('midpoint-overflow_add-sum');

    const result: ProofRunResult = {
      protocolVersion: PROTOCOL_VERSION,
      runId: 'run-1',
      mode: 'local',
      target: '//example:example.dev',
      status: 'open-goals',
      exitCode: 1,
      startedAt: '2026-12-20T00:00:00.000Z',
      durationMs: 120,
      isTrial: true,
      openGoals: parsed.openGoals,
      diagnostics: [],
      cheatWarnings: [],
      axioms: [],
      stdout: '',
      stderr: '',
    };

    provider.notifyRunStarted('run-1', '//example:example.dev', 'midpoint');
    expect(provider.getState().isRunning).toBe(true);
    expect(provider.getState().activeOnlyPrefix).toBe('midpoint');

    // Starting a new run without onlyPrefix must clear stale activeOnlyPrefix.
    provider.notifyRunStarted('run-2', '//example:example.dev');
    expect(provider.getState().activeOnlyPrefix).toBeUndefined();

    provider.notifyRunCompleted(result);
    expect(provider.getState().isRunning).toBe(false);
    expect(provider.getState().lastResult?.openGoals).toHaveLength(2);

    const posted: unknown[] = [];
    let receiveHandler: ((msg: unknown) => void) | undefined;
    const mockView = {
      webview: {
        options: {},
        cspSource: 'vscode-webview://test',
        html: '',
        postMessage: (msg: unknown) => {
          posted.push(msg);
          return Promise.resolve(true);
        },
        onDidReceiveMessage: (cb: (msg: unknown) => void) => {
          receiveHandler = cb;
          return { dispose: () => {} };
        },
      },
      onDidDispose: () => ({ dispose: () => {} }),
    };

    provider.resolveWebviewView(mockView as never);
    expect(mockView.webview.html).toContain('Rattle Proof Explorer');
    expect(receiveHandler).toBeDefined();

    await provider.handleWebviewMessage({ type: 'ready' });
    expect(posted.some((m) => (m as { type?: string }).type === 'runCompleted')).toBe(true);

    await provider.handleWebviewMessage({ type: 'runCheck', onlyPrefix: 'max' });
    expect(onRunCheck).toHaveBeenCalledWith({ onlyPrefix: 'max' });

    await provider.handleWebviewMessage({ type: 'cancelRun' });
    expect(onCancelRun).toHaveBeenCalledTimes(1);

    await provider.handleWebviewMessage({
      type: 'revealLocation',
      location: { filePath: 'src/lib.rt', line: 6, column: 1 },
    });
    expect(onRevealLocation).toHaveBeenCalledWith({ filePath: 'src/lib.rt', line: 6, column: 1 });

    await provider.handleWebviewMessage({
      type: 'copySkeleton',
      goalId: 'max:returns',
      skeleton: 'max-returns known = grind_qf',
    });
    expect(onCopySkeleton).toHaveBeenCalledWith('max:returns', 'max-returns known = grind_qf');

    provider.clear();
    expect(provider.getState().lastResult).toBeUndefined();
    expect(provider.getState().cheatWarnings).toEqual([]);
  });
});
