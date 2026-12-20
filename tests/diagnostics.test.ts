import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RattleDiagnosticsController,
  analyzeAnttSource,
  analyzeBazelBuild,
  analyzeFileContent,
  analyzeRattleSource,
  analyzeVerdictOutput,
  detectDiagnosticFileKind,
  type VsCodeDiagnosticsApi,
} from '../src/diagnostics.js';
import { PROTOCOL_VERSION, type ProofRunResult } from '../src/protocol.js';

const REPO_ROOT = resolve(__dirname, '..');

function readFixture(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, 'fixtures', relPath), 'utf8');
}

describe('detectDiagnosticFileKind', () => {
  it('classifies Bazel, Rattle, AnTT, and unknown files', () => {
    expect(detectDiagnosticFileKind('BUILD.bazel')).toBe('bazel');
    expect(detectDiagnosticFileKind('crates/foo/BUILD')).toBe('bazel');
    expect(detectDiagnosticFileKind('bazel/rules.bzl')).toBe('bazel');
    expect(detectDiagnosticFileKind('src/lib.rt')).toBe('rattle');
    expect(detectDiagnosticFileKind('proofs/Lib.antt')).toBe('antt');
    expect(detectDiagnosticFileKind('README.md')).toBe('unknown');
  });
});

describe('analyzeBazelBuild — anti-cheat rules', () => {
  it('flags proved = False, unproved = [...], and axioms = [...] in BUILD.cheat.bazel', () => {
    const content = readFixture('bazel/BUILD.cheat.bazel');
    const warnings = analyzeBazelBuild(content, 'BUILD.cheat.bazel');

    const rules = warnings.map((w) => w.ruleId);
    expect(rules).toEqual(['bazel-proved-false', 'bazel-axioms', 'bazel-unproved-modules']);

    expect(warnings[0]).toMatchObject({
      ruleId: 'bazel-proved-false',
      severity: 'error',
      location: { filePath: 'BUILD.cheat.bazel', line: 5 },
    });
    expect(warnings[1]).toMatchObject({
      ruleId: 'bazel-axioms',
      severity: 'warning',
      location: { filePath: 'BUILD.cheat.bazel', line: 11 },
    });
    expect(warnings[1]?.message).toContain('Prim.Axiom.lem');
    expect(warnings[1]?.message).toContain('Prim.Axiom.ac');
    expect(warnings[2]).toMatchObject({
      ruleId: 'bazel-unproved-modules',
      severity: 'error',
      location: { filePath: 'BUILD.cheat.bazel', line: 15 },
    });
    expect(warnings[2]?.message).toContain('experimental');
  });

  it('produces zero warnings for BUILD.verified.bazel', () => {
    const content = readFixture('bazel/BUILD.verified.bazel');
    expect(analyzeBazelBuild(content, 'BUILD.verified.bazel')).toEqual([]);
  });

  it('ignores comments, empty lists, and explicitly allowed axioms', () => {
    const content = [
      '# proved = False',
      '# unproved = ["fake"]',
      'rattle_library(',
      '    name = "clean",',
      '    proved = True,',
      '    unproved = [],',
      '    axioms = ["Prim.Axiom.lem"],',
      ')',
    ].join('\n');

    expect(analyzeBazelBuild(content, 'BUILD.bazel', { allowedAxioms: ['Prim.Axiom.lem'] })).toEqual(
      [],
    );

    const withoutAllowlist = analyzeBazelBuild(content, 'BUILD.bazel');
    expect(withoutAllowlist).toHaveLength(1);
    expect(withoutAllowlist[0]?.ruleId).toBe('bazel-axioms');
  });

  it('flags dynamic unproved/axioms variable references', () => {
    const content = [
      'rattle_library(',
      '    name = "dynamic",',
      '    unproved = UNPROVED_MODS,',
      '    axioms = EXTRA_AXIOMS,',
      ')',
    ].join('\n');
    const warnings = analyzeBazelBuild(content, 'BUILD.bazel');
    expect(warnings.map((w) => w.ruleId)).toEqual(['bazel-unproved-modules', 'bazel-axioms']);
  });
});

describe('analyzeAnttSource — axioms, holes, and probes', () => {
  it('flags axiom declarations, holes, and probes in cheat_cases.antt', () => {
    const content = readFixture('antt/cheat_cases.antt');
    const warnings = analyzeAnttSource(content, 'cheat_cases.antt');

    expect(warnings.map((w) => w.ruleId)).toEqual([
      'antt-axiom-decl',
      'antt-hole',
      'antt-probe',
    ]);
    expect(warnings[0]).toMatchObject({
      ruleId: 'antt-axiom-decl',
      severity: 'error',
      location: { filePath: 'cheat_cases.antt', line: 5 },
    });
    expect(warnings[1]).toMatchObject({
      ruleId: 'antt-hole',
      severity: 'warning',
      location: { filePath: 'cheat_cases.antt', line: 8 },
    });
    expect(warnings[2]).toMatchObject({
      ruleId: 'antt-probe',
      severity: 'warning',
      location: { filePath: 'cheat_cases.antt', line: 11 },
    });
  });

  it('produces zero warnings for clean AnTT fixtures', () => {
    expect(analyzeAnttSource(readFixture('antt/Specs.antt'), 'Specs.antt')).toEqual([]);
    expect(analyzeAnttSource(readFixture('antt/Invariants.antt'), 'Invariants.antt')).toEqual([]);
    expect(analyzeAnttSource(readFixture('antt/Lib.antt'), 'Lib.antt')).toEqual([]);
  });

  it('ignores axioms, holes, and probes inside comments and string/byte literals', () => {
    const content = [
      '-- axiom fake_comment : ℕ',
      '{- nested {- ?hidden_hole {! probe !} -} axiom nested : ℕ -}',
      'pub msg : String',
      'msg = "?not_a_hole {! not_a_probe !}"',
      "pub q : Byte = b'?'",
    ].join('\n');
    expect(analyzeAnttSource(content, 'Clean.antt')).toEqual([]);
  });
});

describe('analyzeRattleSource — dialect escapes, foreign/unsafe, and vacuous contracts', () => {
  it('flags all verification escapes in cheat_cases.rt', () => {
    const content = readFixture('rattle/cheat_cases.rt');
    const warnings = analyzeRattleSource(content, 'cheat_cases.rt');

    expect(warnings.map((w) => w.ruleId)).toEqual([
      'rattle-rust-dialect',
      'rattle-foreign-unsafe',
      'rattle-vacuous-contract',
      'rattle-vacuous-contract',
      'rattle-foreign-unsafe',
    ]);
    expect(warnings[0]?.severity).toBe('error');
    expect(warnings[0]?.location.line).toBe(3);
    expect(warnings[1]?.location.line).toBe(5);
    expect(warnings[2]?.location.line).toBe(10);
    expect(warnings[3]?.location.line).toBe(16);
    expect(warnings[4]?.location.line).toBe(22);
  });

  it('produces zero false positives on verified Rattle fixtures (including panics_only_if { ⊥ })', () => {
    expect(analyzeRattleSource(readFixture('rattle/max.rt'), 'max.rt')).toEqual([]);
    expect(analyzeRattleSource(readFixture('rattle/even_model.rt'), 'even_model.rt')).toEqual([]);
    expect(analyzeRattleSource(readFixture('rattle/borrows_loop.rt'), 'borrows_loop.rt')).toEqual(
      [],
    );
  });

  it('does not flag extern "Rattle" or commented-out escapes, and does flag asm fn / panics_only_if { ⊤ }', () => {
    const content = [
      '// #![dialect(Rust)]',
      '/* unsafe fn commented() {} */',
      'extern "Rattle" {',
      '    fn verified_import(x: u8) -> u8;',
      '}',
      'pub fn allow_all_panics(x: u8) -> u8',
      '    panics_only_if { ⊤ }',
      '{ x }',
      'asm fn raw_asm() {}',
    ].join('\n');
    const warnings = analyzeRattleSource(content, 'mixed.rt');
    expect(warnings.map((w) => w.ruleId)).toEqual([
      'rattle-vacuous-contract',
      'rattle-foreign-unsafe',
    ]);
  });
});

describe('analyzeVerdictOutput, analyzeFileContent, and RattleDiagnosticsController', () => {
  it('parses verdict-axioms.txt warnings', () => {
    const warnings = analyzeVerdictOutput(readFixture('outputs/verdict-axioms.txt'));
    expect(warnings).toHaveLength(2);
    expect(warnings.every((w) => w.ruleId === 'verdict-axiom')).toBe(true);
  });

  it('dispatches automatically via analyzeFileContent', () => {
    expect(
      analyzeFileContent(readFixture('bazel/BUILD.cheat.bazel'), 'pkg/BUILD.bazel').length,
    ).toBe(3);
    expect(analyzeFileContent(readFixture('rattle/cheat_cases.rt'), 'src/lib.rt').length).toBe(5);
    expect(analyzeFileContent(readFixture('antt/cheat_cases.antt'), 'proofs/A.antt').length).toBe(
      3,
    );
    expect(analyzeFileContent('proved = False', 'notes.txt')).toEqual([]);
  });

  it('publishes static anti-cheat diagnostics and live proof-run diagnostics to VS Code collection', () => {
    class MockRange {
      constructor(
        public startLine: number,
        public startCharacter: number,
        public endLine: number,
        public endCharacter: number,
      ) {}
    }
    class MockDiagnostic {
      public source?: string;
      public code?: string;
      constructor(
        public range: MockRange,
        public message: string,
        public severity?: number,
      ) {}
    }

    const api = {
      Range: MockRange,
      Diagnostic: MockDiagnostic,
      DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2 },
      Uri: {
        file: (fsPath: string) => ({ fsPath, toString: () => `file://${fsPath}` }),
      },
    } as unknown as VsCodeDiagnosticsApi;

    const store = new Map<string, unknown[]>();
    const collection = {
      set: (uri: { fsPath: string }, diags: unknown[]) => store.set(uri.fsPath, diags),
      delete: (uri: { fsPath: string }) => store.delete(uri.fsPath),
      clear: () => store.clear(),
    };

    const controller = new RattleDiagnosticsController(api, collection as never);
    const uri = { fsPath: '/workspace/BUILD.bazel' };
    const warnings = controller.scanDocument({
      uri: uri as never,
      getText: () => readFixture('bazel/BUILD.cheat.bazel'),
    });

    expect(warnings).toHaveLength(3);
    const published = store.get('/workspace/BUILD.bazel') as MockDiagnostic[];
    expect(published).toHaveLength(3);
    expect(published[0]?.source).toBe('rattle-anticheat');
    expect(published[0]?.code).toBe('bazel-proved-false');
    expect(published[0]?.severity).toBe(0);

    const runResult: ProofRunResult = {
      protocolVersion: PROTOCOL_VERSION,
      runId: 'run-diag',
      mode: 'local',
      target: '//demo:demo.dev',
      status: 'open-goals',
      exitCode: 1,
      startedAt: '2026-12-20T00:00:00.000Z',
      durationMs: 50,
      isTrial: true,
      openGoals: [
        {
          id: 'midpoint:overflow_add-sum',
          name: 'overflow_add-sum',
          functionName: 'midpoint',
          source: 'rattle-dev',
          status: 'tactic-failed',
          location: { filePath: 'src/lib.rt', line: 16, column: 1 },
          target: 'a / 2 + b / 2 < 256',
          facts: [],
          failureReason: "`omega` can't prove `overflow_add-sum`",
          rawBlock: '',
        },
      ],
      diagnostics: [
        {
          severity: 'warning',
          message: 'unused binding',
          location: { filePath: 'src/lib.rt', line: 4, column: 9 },
        },
      ],
      cheatWarnings: [],
      axioms: [],
      stdout: '',
      stderr: '',
    };

    controller.publishProofRun(runResult, (rel) => `/workspace/${rel}`);
    const libDiags = store.get('/workspace/src/lib.rt') as MockDiagnostic[];
    expect(libDiags).toHaveLength(2);
    expect(libDiags[0]?.code).toBe('open-goal:tactic-failed');
    expect(libDiags[0]?.severity).toBe(0);
    expect(libDiags[1]?.severity).toBe(1);

    controller.clearDocument(uri as never);
    expect(store.has('/workspace/BUILD.bazel')).toBe(false);
    controller.clearAll();
    expect(store.size).toBe(0);
  });
});
