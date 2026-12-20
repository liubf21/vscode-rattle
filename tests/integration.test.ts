import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RattleDiagnosticsController,
  analyzeFileContent,
  type VsCodeDiagnosticsApi,
} from '../src/diagnostics.js';
import {
  buildRunnerConfigFromSettings,
  convertOutlineToDocumentSymbols,
  discoverBazelTarget,
  normalizeTargetForAction,
  parseRattleTargetsFromBuild,
  parseSshTargetSpec,
  resolveFunctionAtCursor,
  resolveWorkspaceFilePath,
  type ExtensionRunnerSettings,
  type VsCodeSymbolApi,
} from '../src/extensionHelpers.js';
import { formatGoalCopyTemplate, parseProofOutput } from '../src/goalParser.js';
import { GoalViewProvider, PROOF_EXPLORER_VIEW_ID } from '../src/goalViewProvider.js';
import { extractDocumentOutline } from '../src/outline.js';
import { SSH_STATIC_REMOTE_COMMAND, buildRunnerCommand } from '../src/proofRunner.js';
import { DEFAULT_RUNNER_TIMEOUT_MS, PROTOCOL_VERSION, type ProofRunResult } from '../src/protocol.js';

const REPO_ROOT = resolve(__dirname, '..');

function readFixture(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

describe('package.json extension manifest integrity', () => {
  interface PackageManifest {
    name: string;
    publisher?: string;
    main: string;
    activationEvents: string[];
    contributes: {
      languages: Array<{ id: string; extensions: string[]; configuration?: string }>;
      grammars: Array<{ language: string; scopeName: string; path: string }>;
      snippets: Array<{ language: string; path: string }>;
      viewsContainers: { activitybar: Array<{ id: string; icon: string }> };
      views: Record<string, Array<{ id: string; type: string }>>;
      commands: Array<{ command: string; title: string }>;
      configuration: { properties: Record<string, { type: string; default?: unknown }> };
    };
  }

  const pkg = JSON.parse(readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf8')) as PackageManifest;

  it('declares all required languages, grammars, snippets, views, commands, and settings', () => {
    expect(pkg.publisher).toBeTruthy();
    expect(pkg.main).toBe('./dist/extension.js');

    expect(pkg.activationEvents).toEqual(
      expect.arrayContaining([
        'onLanguage:rattle',
        'onLanguage:antt',
        `onView:${PROOF_EXPLORER_VIEW_ID}`,
      ]),
    );

    // Every contributed asset path must exist on disk.
    for (const lang of pkg.contributes.languages) {
      expect(lang.configuration).toBeTruthy();
      expect(existsSync(resolve(REPO_ROOT, lang.configuration!))).toBe(true);
    }
    for (const grammar of pkg.contributes.grammars) {
      expect(existsSync(resolve(REPO_ROOT, grammar.path))).toBe(true);
    }
    for (const snippet of pkg.contributes.snippets) {
      expect(existsSync(resolve(REPO_ROOT, snippet.path))).toBe(true);
    }
    for (const container of pkg.contributes.viewsContainers.activitybar) {
      expect(existsSync(resolve(REPO_ROOT, container.icon))).toBe(true);
    }

    const viewIds = Object.values(pkg.contributes.views)
      .flat()
      .map((v) => v.id);
    expect(viewIds).toContain(PROOF_EXPLORER_VIEW_ID);

    const commandIds = pkg.contributes.commands.map((c) => c.command);
    expect(commandIds).toEqual(
      expect.arrayContaining([
        'rattle.runDev',
        'rattle.runBuild',
        'rattle.runOnlyFunction',
        'rattle.copyGoal',
        'rattle.cancelRun',
        'rattle.scanCheatWarnings',
      ]),
    );

    const configKeys = Object.keys(pkg.contributes.configuration.properties);
    expect(configKeys).toEqual(
      expect.arrayContaining([
        'rattle.bazelPath',
        'rattle.sshTarget',
        'rattle.remoteWorkdir',
        'rattle.warnUnproved',
      ]),
    );
  });
});

describe('src/extensionHelpers.ts wiring helpers', () => {
  it('parses valid SSH target specs and rejects option/command injection', () => {
    expect(parseSshTargetSpec('linux-box.example.com')).toEqual({
      ok: true,
      value: { host: 'linux-box.example.com' },
    });
    expect(parseSshTargetSpec('dev@linux-box.example.com')).toEqual({
      ok: true,
      value: { user: 'dev', host: 'linux-box.example.com' },
    });
    expect(parseSshTargetSpec('dev@linux-box.example.com:2222')).toEqual({
      ok: true,
      value: { user: 'dev', host: 'linux-box.example.com', port: 2222 },
    });
    expect(parseSshTargetSpec('buildbox:2200')).toEqual({
      ok: true,
      value: { host: 'buildbox', port: 2200 },
    });

    expect(parseSshTargetSpec('-oProxyCommand=id').ok).toBe(false);
    expect(parseSshTargetSpec('user@host;rm -rf /').ok).toBe(false);
    expect(parseSshTargetSpec('user@host:99999').ok).toBe(false);
    expect(parseSshTargetSpec('a@b@c').ok).toBe(false);
    expect(parseSshTargetSpec('   ').ok).toBe(false);
  });

  it('normalizes targets and discovers Rattle targets from BUILD.bazel fixtures', () => {
    expect(normalizeTargetForAction('//pkg:crate', 'run')).toBe('//pkg:crate.dev');
    expect(normalizeTargetForAction('//pkg:crate.dev', 'run')).toBe('//pkg:crate.dev');
    expect(normalizeTargetForAction('//pkg:crate.dev', 'build')).toBe('//pkg:crate');

    const verifiedBuild = readFixture('fixtures/bazel/BUILD.verified.bazel');
    const cheatBuild = readFixture('fixtures/bazel/BUILD.cheat.bazel');
    expect(parseRattleTargetsFromBuild(verifiedBuild).length).toBeGreaterThan(0);
    expect(parseRattleTargetsFromBuild(cheatBuild).length).toBeGreaterThan(0);

    const tempRoot = mkdtempSync(join(tmpdir(), 'vscode-rattle-m2-'));
    try {
      const crateDir = join(tempRoot, 'crates', 'demo');
      const srcDir = join(crateDir, 'src');
      mkdirSync(srcDir, { recursive: true });
      writeFileSync(join(crateDir, 'BUILD.bazel'), verifiedBuild, 'utf8');
      const rtFile = join(srcDir, 'lib.rt');
      writeFileSync(rtFile, readFixture('fixtures/rattle/max.rt'), 'utf8');

      const firstTarget = parseRattleTargetsFromBuild(verifiedBuild)[0]!;
      expect(discoverBazelTarget(tempRoot, rtFile, 'run')).toBe(
        `//crates/demo:${firstTarget}.dev`,
      );
      expect(discoverBazelTarget(tempRoot, rtFile, 'build')).toBe(
        `//crates/demo:${firstTarget}`,
      );
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('resolves enclosing Rattle functions/methods at cursor and blocks workspace path escapes', () => {
    const maxSource = readFixture('fixtures/rattle/max.rt');
    const lines = maxSource.split('\n');
    const midpointLine = lines.findIndex((l) => l.includes('prove! {'));
    expect(midpointLine).toBeGreaterThan(0);
    expect(resolveFunctionAtCursor(maxSource, midpointLine)).toBe('midpoint');

    const modelSource = readFixture('fixtures/rattle/even_model.rt');
    const valueLine = modelSource.split('\n').findIndex((l) => l.includes('self.n'));
    expect(valueLine).toBeGreaterThan(0);
    expect(resolveFunctionAtCursor(modelSource, valueLine)).toBe('value');

    expect(resolveWorkspaceFilePath('/workspace/demo', 'src/lib.rt')).toBe(
      resolve('/workspace/demo', 'src/lib.rt'),
    );
    expect(resolveWorkspaceFilePath('/workspace/demo', '../../etc/passwd')).toBeUndefined();
    expect(resolveWorkspaceFilePath('/workspace/demo', '<verdict>')).toBeUndefined();
  });

  it('builds safe local and SSH runner configs feeding directly into buildRunnerCommand', () => {
    const baseSettings: ExtensionRunnerSettings = {
      bazelPath: 'bazelisk',
      target: '//demo:demo',
      sshTarget: '',
      remoteWorkdir: '',
      sshIdentityFile: '',
      timeoutMs: DEFAULT_RUNNER_TIMEOUT_MS,
      warnUnproved: true,
      allowedAxioms: [],
    };

    const localBuilt = buildRunnerConfigFromSettings(baseSettings, {
      workspaceRoot: '/workspace/demo',
      target: '//demo:demo',
      action: 'run',
      onlyPrefix: 'midpoint',
    });
    expect(localBuilt.ok).toBe(true);
    if (localBuilt.ok) {
      const spec = buildRunnerCommand(localBuilt.config, { action: 'run' });
      expect(spec.command).toBe('bazelisk');
      expect(spec.args).toEqual(['run', '//demo:demo.dev', '--', '--only', 'midpoint']);
    }

    const sshBuilt = buildRunnerConfigFromSettings(
      {
        ...baseSettings,
        sshTarget: 'builder@linux-host.example:2222',
        remoteWorkdir: '/srv/rattle-demo',
      },
      {
        workspaceRoot: '/workspace/demo',
        target: '//demo:demo.dev',
        action: 'build',
      },
    );
    expect(sshBuilt.ok).toBe(true);
    if (sshBuilt.ok) {
      const spec = buildRunnerCommand(sshBuilt.config, { action: 'build' });
      expect(spec.command).toBe('ssh');
      expect(spec.args).toContain('-p');
      expect(spec.args).toContain('2222');
      expect(spec.args).toContain('builder@linux-host.example');
      expect(spec.args[spec.args.length - 1]).toBe(SSH_STATIC_REMOTE_COMMAND);
      expect(spec.stdinPayload).toContain('/srv/rattle-demo\n');
      expect(spec.stdinPayload).toContain('//demo:demo\n');
    }

    const missingRemote = buildRunnerConfigFromSettings(
      {
        ...baseSettings,
        sshTarget: 'builder@linux-host.example',
        remoteWorkdir: '',
      },
      {
        workspaceRoot: '/workspace/demo',
        target: '//demo:demo.dev',
        action: 'run',
      },
    );
    expect(missingRemote.ok).toBe(false);
  });

  it('converts Rattle and AnTT outlines into VS Code DocumentSymbol trees', () => {
    class MockRange {
      constructor(
        public readonly startLine: number,
        public readonly startCharacter: number,
        public readonly endLine: number,
        public readonly endCharacter: number,
      ) {}
    }
    class MockDocumentSymbol {
      children: MockDocumentSymbol[] = [];
      constructor(
        public readonly name: string,
        public readonly detail: string,
        public readonly kind: number,
        public readonly range: MockRange,
        public readonly selectionRange: MockRange,
      ) {}
    }
    const mockApi = {
      Range: MockRange,
      DocumentSymbol: MockDocumentSymbol,
      SymbolKind: {
        Module: 1,
        Function: 2,
        Method: 3,
        Struct: 4,
        Enum: 5,
        Interface: 6,
        Class: 7,
        TypeParameter: 8,
        Constant: 9,
        Field: 10,
        Property: 11,
        Event: 12,
        Constructor: 13,
        Operator: 14,
      },
    } as unknown as VsCodeSymbolApi;

    const rtOutline = extractDocumentOutline(readFixture('fixtures/rattle/even_model.rt'), 'rattle');
    const rtDocSymbols = convertOutlineToDocumentSymbols(mockApi, rtOutline);
    expect(rtDocSymbols).toHaveLength(4);
    expect(rtDocSymbols[0]?.children).toHaveLength(1);

    const anttOutline = extractDocumentOutline(readFixture('fixtures/antt/Specs.antt'), 'antt');
    const anttDocSymbols = convertOutlineToDocumentSymbols(mockApi, anttOutline);
    expect(anttDocSymbols).toHaveLength(6);
    expect(anttDocSymbols[0]?.children).toHaveLength(2);
  });
});

describe('End-to-end M1a + M1b real-fixture cross-check', () => {
  it('passes verified fixtures with zero anti-cheat warnings and flags cheat fixtures cleanly', () => {
    const cleanFixtures = [
      'fixtures/rattle/max.rt',
      'fixtures/rattle/borrows_loop.rt',
      'fixtures/rattle/even_model.rt',
      'fixtures/antt/Specs.antt',
      'fixtures/antt/Lib.antt',
      'fixtures/antt/Invariants.antt',
      'fixtures/bazel/BUILD.verified.bazel',
    ];
    for (const relPath of cleanFixtures) {
      const warnings = analyzeFileContent(readFixture(relPath), relPath);
      expect(warnings, `expected 0 anti-cheat warnings for ${relPath}`).toEqual([]);
    }

    expect(
      analyzeFileContent(readFixture('fixtures/rattle/cheat_cases.rt'), 'fixtures/rattle/cheat_cases.rt').length,
    ).toBeGreaterThanOrEqual(4);
    expect(
      analyzeFileContent(readFixture('fixtures/antt/cheat_cases.antt'), 'fixtures/antt/cheat_cases.antt').length,
    ).toBeGreaterThanOrEqual(3);
    expect(
      analyzeFileContent(
        readFixture('fixtures/bazel/BUILD.cheat.bazel'),
        'fixtures/bazel/BUILD.cheat.bazel',
      ).length,
    ).toBeGreaterThanOrEqual(3);
  });

  it('wires parsed compiler output through GoalViewProvider and RattleDiagnosticsController', () => {
    const rawDev = readFixture('fixtures/outputs/dev-open-goals.txt');
    const parsed = parseProofOutput('', rawDev);
    expect(parsed.openGoals).toHaveLength(2);

    const result: ProofRunResult = {
      protocolVersion: PROTOCOL_VERSION,
      runId: 'm2-integration-1',
      mode: 'local',
      target: '//example:example.dev',
      status: 'open-goals',
      exitCode: 1,
      startedAt: '2026-12-20T00:00:00.000Z',
      durationMs: 120,
      isTrial: true,
      openGoals: parsed.openGoals,
      diagnostics: parsed.diagnostics,
      cheatWarnings: parsed.cheatWarnings,
      axioms: parsed.axioms,
      stdout: '',
      stderr: rawDev,
    };

    const provider = new GoalViewProvider();
    provider.notifyRunCompleted(result);
    expect(provider.getState().lastResult?.openGoals).toHaveLength(2);
    expect(formatGoalCopyTemplate(parsed.openGoals[0]!)).toContain('midpoint-overflow_add-sum');

    const published = new Map<string, unknown[]>();
    class MockRange {
      constructor(
        public readonly startLine: number,
        public readonly startCharacter: number,
        public readonly endLine: number,
        public readonly endCharacter: number,
      ) {}
    }
    class MockDiagnostic {
      source?: string;
      code?: string;
      constructor(
        public readonly range: MockRange,
        public readonly message: string,
        public readonly severity?: number,
      ) {}
    }
    const mockDiagApi = {
      Range: MockRange,
      Diagnostic: MockDiagnostic,
      DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2 },
      Uri: { file: (p: string) => ({ fsPath: p }) },
    } as unknown as VsCodeDiagnosticsApi;
    const mockCollection = {
      set: (uri: { fsPath: string }, diags: unknown[]) => {
        published.set(uri.fsPath, diags);
      },
      delete: () => undefined,
      clear: () => published.clear(),
    };

    const controller = new RattleDiagnosticsController(
      mockDiagApi,
      mockCollection as never,
    );
    controller.publishProofRun(result, (p) => resolve('/workspace/example', p));
    expect(published.get(resolve('/workspace/example', 'src/lib.rt'))?.length).toBe(2);
  });

  it('keeps README free of personal GitHub repository links and local paths while preserving attribution', () => {
    const readme = readFixture('README.md');
    expect(readme).toContain('Trifold');
    expect(readme).not.toMatch(/github\.com\/[^/\s)]+\/trifold\b/i);
    expect(readme).not.toMatch(/\/Users\/|\/home\//);
  });
});
