import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ANTT_LANGUAGE_ID,
  DEFAULT_RUNNER_TIMEOUT_MS,
  PROTOCOL_VERSION,
  RATTLE_LANGUAGE_ID,
  isSafeArgumentToken,
  isSafeSshHost,
  isSafeSshUser,
  isValidBazelTarget,
  validateRunnerConfig,
  type CheatWarning,
  type GoalFact,
  type OpenGoal,
  type ProofRunResult,
  type RattleRunnerConfig,
} from '../src/protocol.js';

const REPO_ROOT = resolve(__dirname, '..');

describe('src/protocol.ts frozen contracts', () => {
  it('exports stable language and protocol identifiers', () => {
    expect(PROTOCOL_VERSION).toBe('1.0.0');
    expect(RATTLE_LANGUAGE_ID).toBe('rattle');
    expect(ANTT_LANGUAGE_ID).toBe('antt');
    expect(DEFAULT_RUNNER_TIMEOUT_MS).toBe(120_000);
  });

  it('validates canonical Bazel targets and rejects unsafe targets', () => {
    expect(isValidBazelTarget('//example:example.dev')).toBe(true);
    expect(isValidBazelTarget('//compiler/proving/goals:goals.dev')).toBe(true);
    expect(isValidBazelTarget('@rattle//library/std:std.tests.dev')).toBe(true);

    expect(isValidBazelTarget('')).toBe(false);
    expect(isValidBazelTarget('//pkg:target; rm -rf /')).toBe(false);
    expect(isValidBazelTarget('//../escape:target.dev')).toBe(false);
    expect(isValidBazelTarget('-oProxyCommand=sh')).toBe(false);
  });

  it('blocks SSH host/user option injection and control characters', () => {
    expect(isSafeSshHost('build-box.example.com')).toBe(true);
    expect(isSafeSshHost('dev_host_01')).toBe(true);
    expect(isSafeSshHost('-oProxyCommand=id')).toBe(false);
    expect(isSafeSshHost('host name')).toBe(false);
    expect(isSafeSshHost('host;uname')).toBe(false);

    expect(isSafeSshUser('builder')).toBe(true);
    expect(isSafeSshUser('-root')).toBe(false);
    expect(isSafeSshUser('user\nroot')).toBe(false);

    expect(isSafeArgumentToken('--only')).toBe(true);
    expect(isSafeArgumentToken('')).toBe(false);
    expect(isSafeArgumentToken('bad\narg')).toBe(false);
  });

  it('accepts valid local and SSH RattleRunnerConfig objects', () => {
    const localConfig: RattleRunnerConfig = {
      mode: 'local',
      workspaceRoot: '/workspace/rattle-demo',
      bazelBinary: 'bazel',
      target: '//demo:demo.dev',
      onlyPrefix: 'midpoint',
      extraBazelArgs: ['--color=no'],
      extraDevArgs: [],
      timeoutMs: DEFAULT_RUNNER_TIMEOUT_MS,
    };
    expect(validateRunnerConfig(localConfig)).toEqual([]);

    const sshConfig: RattleRunnerConfig = {
      mode: 'ssh',
      workspaceRoot: '/workspace/local',
      bazelBinary: 'bazel',
      target: '//demo:demo.dev',
      timeoutMs: 60_000,
      ssh: {
        host: 'build-node.example.internal',
        user: 'ci-runner',
        port: 2222,
        remoteWorkspaceRoot: '/srv/rattle-demo',
        extraSshArgs: ['-o', 'BatchMode=yes'],
      },
    };
    expect(validateRunnerConfig(sshConfig)).toEqual([]);
  });

  it('rejects invalid runner configs (missing ssh block, bad port, bad prefix, bad timeout)', () => {
    const missingSsh: RattleRunnerConfig = {
      mode: 'ssh',
      workspaceRoot: '/workspace/local',
      bazelBinary: 'bazel',
      target: '//demo:demo.dev',
      timeoutMs: 60_000,
    };
    expect(validateRunnerConfig(missingSsh).length).toBeGreaterThan(0);

    const invalidFields: RattleRunnerConfig = {
      mode: 'ssh',
      workspaceRoot: '/workspace/local',
      bazelBinary: 'bazel --inject',
      target: 'bad target',
      onlyPrefix: '--evil',
      timeoutMs: 100,
      ssh: {
        host: '-oProxyCommand=evil',
        port: 70000,
        remoteWorkspaceRoot: '',
      },
    };
    const errors = validateRunnerConfig(invalidFields);
    expect(errors.length).toBeGreaterThanOrEqual(6);
  });

  it('constructs well-typed OpenGoal, GoalFact, CheatWarning, and ProofRunResult values', () => {
    const fact: GoalFact = {
      name: 'requires',
      type: 'a ≤ b',
      kind: 'known',
    };
    const goal: OpenGoal = {
      id: 'midpoint:overflow_add-sum',
      name: 'overflow_add-sum',
      functionName: 'midpoint',
      crateName: 'example',
      source: 'rattle-dev',
      status: 'tactic-failed',
      location: { filePath: 'src/lib.rt', line: 16, column: 1 },
      target: 'a / 2 + b / 2 < 256',
      facts: [fact],
      failureReason: "`omega` can't prove `overflow_add-sum`",
      counterexample: [
        { name: 'a', type: 'ℕ', value: '255', kind: 'counterexample' },
        { name: 'b', type: 'ℕ', value: '255', kind: 'counterexample' },
      ],
      rawBlock: 'goal `overflow_add-sum`: a / 2 + b / 2 < 256',
    };
    const cheat: CheatWarning = {
      ruleId: 'bazel-proved-false',
      severity: 'error',
      message: 'Target disables formal verification via `proved = False`.',
      location: { filePath: 'BUILD.bazel', line: 5, column: 5 },
      snippet: 'proved = False,',
    };
    const result: ProofRunResult = {
      protocolVersion: PROTOCOL_VERSION,
      runId: 'run-001',
      mode: 'local',
      target: '//example:example.dev',
      onlyPrefix: 'midpoint',
      status: 'open-goals',
      exitCode: 1,
      startedAt: '2026-12-20T00:00:00.000Z',
      durationMs: 420,
      isTrial: true,
      openGoals: [goal],
      diagnostics: [],
      cheatWarnings: [cheat],
      axioms: [],
      stdout: '',
      stderr: goal.rawBlock,
    };

    expect(result.openGoals).toHaveLength(1);
    expect(result.cheatWarnings).toHaveLength(1);
    expect(result.openGoals[0]?.facts[0]?.name).toBe('requires');
  });
});

describe('M0 fixtures integrity', () => {
  it('loads upstream-derived AnTT lexical word table', () => {
    const raw = readFileSync(resolve(REPO_ROOT, 'fixtures/grammar/antt-words.json'), 'utf8');
    const parsed = JSON.parse(raw) as {
      license: string;
      keywords: string[];
      sorts: string[];
      tactics: string[];
    };
    expect(parsed.license).toBe('Apache-2.0');
    expect(parsed.keywords).toContain('elim');
    expect(parsed.keywords).toContain('unfolding');
    expect(parsed.sorts).toEqual(['𝕀', '𝔽']);
    expect(parsed.tactics).toContain('grind_qf');
    expect(parsed.tactics).toContain('omega');
  });

  it('includes minimal Rattle, AnTT, Bazel, and compiler output fixtures', () => {
    const requiredFiles = [
      'fixtures/ATTRIBUTION.md',
      'fixtures/grammar/rattle-tokens.md',
      'fixtures/rattle/max.rt',
      'fixtures/rattle/even_model.rt',
      'fixtures/rattle/borrows_loop.rt',
      'fixtures/rattle/cheat_cases.rt',
      'fixtures/antt/Specs.antt',
      'fixtures/antt/Invariants.antt',
      'fixtures/antt/Lib.antt',
      'fixtures/antt/cheat_cases.antt',
      'fixtures/bazel/BUILD.verified.bazel',
      'fixtures/bazel/BUILD.cheat.bazel',
      'fixtures/outputs/dev-open-goals.txt',
      'fixtures/outputs/dev-pass.txt',
      'fixtures/outputs/antt-holes.txt',
      'fixtures/outputs/verdict-axioms.txt',
    ];

    for (const relPath of requiredFiles) {
      const content = readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
      expect(content.trim().length, `fixture ${relPath} should be non-empty`).toBeGreaterThan(0);
    }
  });
});
