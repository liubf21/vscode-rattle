import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type * as vscode from 'vscode';
import { extractRattleOutline, type OutlineSymbol, type OutlineSymbolKind } from './outline.js';
import { validateSafeRunnerConfig, type BazelAction } from './proofRunner.js';
import {
  DEFAULT_RUNNER_TIMEOUT_MS,
  isSafeSshHost,
  isSafeSshUser,
  type RattleRunnerConfig,
  type SshTargetConfig,
} from './protocol.js';

/** Raw VS Code workspace settings read from the `rattle.*` configuration namespace. */
export interface ExtensionRunnerSettings {
  readonly bazelPath: string;
  readonly target: string;
  readonly sshTarget: string;
  readonly remoteWorkdir: string;
  readonly sshIdentityFile: string;
  readonly timeoutMs: number;
  readonly warnUnproved: boolean;
  readonly allowedAxioms: readonly string[];
}

export interface ParsedSshSpec {
  readonly host: string;
  readonly user?: string;
  readonly port?: number;
}

/**
 * Parses `rattle.sshTarget` in `host`, `user@host`, `host:port`, or `user@host:port` form.
 * Rejects whitespace, control characters, option injection (`-...`), and invalid ports.
 */
export function parseSshTargetSpec(
  rawSpec: string,
): { readonly ok: true; readonly value: ParsedSshSpec } | { readonly ok: false; readonly error: string } {
  const trimmed = rawSpec.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: 'SSH target is empty.' };
  }
  if (/\s/.test(trimmed)) {
    return { ok: false, error: `SSH target "${trimmed}" must not contain whitespace.` };
  }

  let user: string | undefined;
  let hostPort = trimmed;
  const atIdx = trimmed.indexOf('@');
  if (atIdx >= 0) {
    if (trimmed.indexOf('@', atIdx + 1) >= 0) {
      return { ok: false, error: `Invalid SSH target "${trimmed}": multiple "@" separators.` };
    }
    user = trimmed.slice(0, atIdx);
    hostPort = trimmed.slice(atIdx + 1);
    if (!isSafeSshUser(user)) {
      return { ok: false, error: `Invalid SSH username "${user}" in "${trimmed}".` };
    }
  }

  let host = hostPort;
  let port: number | undefined;
  const colonIdx = hostPort.lastIndexOf(':');
  // Treat trailing `:digits` as an explicit SSH port (do not confuse with IPv6 addresses).
  if (colonIdx > 0 && hostPort.indexOf(':') === colonIdx) {
    const portRaw = hostPort.slice(colonIdx + 1);
    if (!/^\d+$/.test(portRaw)) {
      return { ok: false, error: `Invalid SSH port "${portRaw}" in "${trimmed}".` };
    }
    const parsedPort = Number.parseInt(portRaw, 10);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      return { ok: false, error: `SSH port ${portRaw} out of range (1..65535).` };
    }
    host = hostPort.slice(0, colonIdx);
    port = parsedPort;
  }

  if (!isSafeSshHost(host)) {
    return { ok: false, error: `Invalid SSH host "${host}" in "${trimmed}".` };
  }

  return {
    ok: true,
    value: {
      host,
      ...(user !== undefined ? { user } : {}),
      ...(port !== undefined ? { port } : {}),
    },
  };
}

/**
 * Normalizes a Bazel target label for the chosen action:
 * - `'run'` ensures a `.dev` suffix
 * - `'build'` strips a trailing `.dev` suffix so full verification verdicts run
 */
export function normalizeTargetForAction(target: string, action: BazelAction): string {
  const trimmed = target.trim();
  if (action === 'run') {
    return trimmed.endsWith('.dev') ? trimmed : `${trimmed}.dev`;
  }
  return trimmed.endsWith('.dev') ? trimmed.slice(0, -4) : trimmed;
}

/**
 * Extracts target names declared by `rattle_library`, `rattle_binary`, or `rattle_logic`
 * rules inside a Bazel `BUILD` / `BUILD.bazel` file.
 */
export function parseRattleTargetsFromBuild(buildContent: string): readonly string[] {
  // Strip single-line `#` comments outside quotes coarsely for rule scanning.
  const withoutComments = buildContent
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*#.*$/, ''))
    .join('\n');

  const ruleRe = /\b(?:rattle_library|rattle_binary|rattle_logic)\s*\(([\s\S]*?)\)/g;
  const nameRe = /\bname\s*=\s*(?:"([^"]+)"|'([^']+)')/;
  const targets: string[] = [];

  let match: RegExpExecArray | null;
  while ((match = ruleRe.exec(withoutComments)) !== null) {
    const body = match[1] ?? '';
    const nameMatch = nameRe.exec(body);
    const name = nameMatch?.[1] ?? nameMatch?.[2];
    if (name && !targets.includes(name)) {
      targets.push(name);
    }
  }

  return targets;
}

/**
 * Walks upward from `activeFilePath` to `workspaceRoot` looking for the nearest
 * `BUILD.bazel` or `BUILD` defining a Rattle target, returning a canonical Bazel label.
 */
export function discoverBazelTarget(
  workspaceRoot: string,
  activeFilePath: string | undefined,
  action: BazelAction,
): string | undefined {
  const normalizedRoot = resolve(workspaceRoot);
  let currentDir =
    activeFilePath !== undefined ? dirname(resolve(activeFilePath)) : normalizedRoot;

  // Guard against active files outside the open workspace.
  const initialRel = relative(normalizedRoot, currentDir);
  if (initialRel.startsWith('..') || isAbsolute(initialRel)) {
    currentDir = normalizedRoot;
  }

  while (true) {
    for (const candidate of ['BUILD.bazel', 'BUILD']) {
      const buildPath = resolve(currentDir, candidate);
      if (!existsSync(buildPath)) {
        continue;
      }
      let content: string;
      try {
        content = readFileSync(buildPath, 'utf8');
      } catch {
        continue;
      }
      const names = parseRattleTargetsFromBuild(content);
      const firstName = names[0];
      if (firstName) {
        const relPkg = relative(normalizedRoot, currentDir).split(sep).join('/');
        const baseLabel = relPkg.length > 0 ? `//${relPkg}:${firstName}` : `//:${firstName}`;
        return normalizeTargetForAction(baseLabel, action);
      }
    }

    if (currentDir === normalizedRoot) {
      break;
    }
    const parent = dirname(currentDir);
    if (parent === currentDir) {
      break;
    }
    currentDir = parent;
  }

  return undefined;
}

/**
 * Locates the enclosing Rattle function or method name at a 0-based cursor line
 * using `extractRattleOutline`.
 */
export function resolveFunctionAtCursor(
  source: string,
  cursorLine0Based: number,
): string | undefined {
  const symbols = extractRattleOutline(source);

  function findEnclosing(list: readonly OutlineSymbol[]): string | undefined {
    for (const sym of list) {
      if (cursorLine0Based < sym.range.start.line || cursorLine0Based > sym.range.end.line) {
        continue;
      }
      if (sym.kind === 'function' || sym.kind === 'method') {
        return sym.name;
      }
      const nested = findEnclosing(sym.children);
      if (nested !== undefined) {
        return nested;
      }
    }
    return undefined;
  }

  return findEnclosing(symbols);
}

/**
 * Safely resolves a compiler-reported file path inside `workspaceRoot`,
 * rejecting path traversal outside the workspace boundary.
 */
export function resolveWorkspaceFilePath(
  workspaceRoot: string,
  reportedPath: string,
): string | undefined {
  const trimmed = reportedPath.trim();
  if (trimmed.length === 0 || trimmed.startsWith('<')) {
    return undefined;
  }
  const normalizedRoot = resolve(workspaceRoot);
  const candidate = isAbsolute(trimmed)
    ? resolve(trimmed)
    : resolve(normalizedRoot, trimmed);
  const rel = relative(normalizedRoot, candidate);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    return undefined;
  }
  return candidate;
}

/**
 * Builds and validates a `RattleRunnerConfig` from VS Code extension settings.
 */
export function buildRunnerConfigFromSettings(
  settings: ExtensionRunnerSettings,
  params: {
    readonly workspaceRoot: string;
    readonly target: string;
    readonly action: BazelAction;
    readonly onlyPrefix?: string;
  },
): { readonly ok: true; readonly config: RattleRunnerConfig } | { readonly ok: false; readonly errors: readonly string[] } {
  const bazelBinary = settings.bazelPath.trim() || 'bazel';
  const normalizedTarget = normalizeTargetForAction(params.target, params.action);
  const timeoutMs =
    Number.isInteger(settings.timeoutMs) && settings.timeoutMs > 0
      ? settings.timeoutMs
      : DEFAULT_RUNNER_TIMEOUT_MS;

  const sshRaw = settings.sshTarget.trim();
  let mode: 'local' | 'ssh' = 'local';
  let sshConfig: SshTargetConfig | undefined;

  if (sshRaw.length > 0) {
    mode = 'ssh';
    const parsedSsh = parseSshTargetSpec(sshRaw);
    if (!parsedSsh.ok) {
      return { ok: false, errors: [parsedSsh.error] };
    }
    const remoteWorkdir = settings.remoteWorkdir.trim();
    if (remoteWorkdir.length === 0) {
      return {
        ok: false,
        errors: [
          'rattle.remoteWorkdir must be configured when rattle.sshTarget is set.',
        ],
      };
    }
    const identityFile = settings.sshIdentityFile.trim();
    sshConfig = {
      host: parsedSsh.value.host,
      ...(parsedSsh.value.user !== undefined ? { user: parsedSsh.value.user } : {}),
      ...(parsedSsh.value.port !== undefined ? { port: parsedSsh.value.port } : {}),
      remoteWorkspaceRoot: remoteWorkdir,
      ...(identityFile.length > 0 ? { identityFile } : {}),
    };
  }

  const config: RattleRunnerConfig = {
    mode,
    workspaceRoot: params.workspaceRoot,
    bazelBinary,
    target: normalizedTarget,
    ...(params.onlyPrefix !== undefined && params.onlyPrefix.length > 0
      ? { onlyPrefix: params.onlyPrefix }
      : {}),
    timeoutMs,
    ...(sshConfig !== undefined ? { ssh: sshConfig } : {}),
  };

  const errors = validateSafeRunnerConfig(config, { action: params.action });
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, config };
}

/** Minimal VS Code Symbol constructors needed to convert `OutlineSymbol` trees. */
export interface VsCodeSymbolApi {
  readonly Range: new (
    startLine: number,
    startCharacter: number,
    endLine: number,
    endCharacter: number,
  ) => vscode.Range;
  readonly DocumentSymbol: new (
    name: string,
    detail: string,
    kind: vscode.SymbolKind,
    range: vscode.Range,
    selectionRange: vscode.Range,
  ) => vscode.DocumentSymbol;
  readonly SymbolKind: {
    readonly Module: vscode.SymbolKind;
    readonly Function: vscode.SymbolKind;
    readonly Method: vscode.SymbolKind;
    readonly Struct: vscode.SymbolKind;
    readonly Enum: vscode.SymbolKind;
    readonly Interface: vscode.SymbolKind;
    readonly Class: vscode.SymbolKind;
    readonly TypeParameter: vscode.SymbolKind;
    readonly Constant: vscode.SymbolKind;
    readonly Field: vscode.SymbolKind;
    readonly Property: vscode.SymbolKind;
    readonly Event: vscode.SymbolKind;
    readonly Constructor: vscode.SymbolKind;
    readonly Operator: vscode.SymbolKind;
  };
}

function mapOutlineKind(
  api: VsCodeSymbolApi,
  kind: OutlineSymbolKind,
): vscode.SymbolKind {
  switch (kind) {
    case 'module':
      return api.SymbolKind.Module;
    case 'function':
    case 'abbrev':
    case 'def':
    case 'axiom':
      return api.SymbolKind.Function;
    case 'method':
      return api.SymbolKind.Method;
    case 'struct':
    case 'record':
      return api.SymbolKind.Struct;
    case 'enum':
    case 'data':
      return api.SymbolKind.Enum;
    case 'trait':
      return api.SymbolKind.Interface;
    case 'impl':
      return api.SymbolKind.Class;
    case 'type':
      return api.SymbolKind.TypeParameter;
    case 'constant':
      return api.SymbolKind.Constant;
    case 'field':
      return api.SymbolKind.Field;
    case 'ghost':
      return api.SymbolKind.Property;
    case 'contract':
      return api.SymbolKind.Event;
    case 'constructor':
      return api.SymbolKind.Constructor;
    case 'operator':
      return api.SymbolKind.Operator;
  }
}

/** Converts pure `OutlineSymbol` nodes recursively into VS Code `DocumentSymbol` instances. */
export function convertOutlineToDocumentSymbols(
  api: VsCodeSymbolApi,
  symbols: readonly OutlineSymbol[],
): vscode.DocumentSymbol[] {
  return symbols.map((sym) => {
    const range = new api.Range(
      sym.range.start.line,
      sym.range.start.character,
      sym.range.end.line,
      sym.range.end.character,
    );
    const selectionRange = new api.Range(
      sym.selectionRange.start.line,
      sym.selectionRange.start.character,
      sym.selectionRange.end.line,
      sym.selectionRange.end.character,
    );
    const docSymbol = new api.DocumentSymbol(
      sym.name,
      sym.detail ?? '',
      mapOutlineKind(api, sym.kind),
      range,
      selectionRange,
    );
    docSymbol.children = convertOutlineToDocumentSymbols(api, sym.children);
    return docSymbol;
  });
}
