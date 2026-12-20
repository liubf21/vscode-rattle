import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { parseProofOutput } from './goalParser.js';
import {
  PROTOCOL_VERSION,
  validateRunnerConfig,
  type ProofDiagnostic,
  type ProofRunResult,
  type ProofRunStatus,
  type RattleRunnerConfig,
} from './protocol.js';

/** Bazel subcommand executed by the proof runner. */
export type BazelAction = 'run' | 'build';

/** Fully validated, shell-free spawn specification (`shell: false`). */
export interface RunnerSpawnSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** Optional UTF-8 data written to child stdin (used in SSH mode to separate data from command). */
  readonly stdinPayload?: string;
}

/**
 * Static POSIX remote entry command for SSH execution.
 * Dynamic workspace paths, executable names, and Bazel arguments are NEVER interpolated
 * into this command; they are transmitted separately over stdin as discrete lines.
 */
export const SSH_STATIC_REMOTE_COMMAND =
  'sh -c \'IFS= read -r wd && [ -n "$wd" ] || exit 2; IFS= read -r bin && [ -n "$bin" ] || exit 2; set --; while IFS= read -r arg; do set -- "$@" "$arg"; done; cd -- "$wd" || exit 2; exec "$bin" "$@" </dev/null\'';

/** Options for building a Bazel / SSH command specification. */
export interface BuildCommandOptions {
  /** Explicit Bazel action; defaults to `'run'` for `.dev` targets and `'build'` otherwise. */
  readonly action?: BazelAction;
}

/** Injectable spawn function signature (matches `child_process.spawn`). */
export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

/** Runtime options for a single proof-checking execution. */
export interface ProofRunOptions extends BuildCommandOptions {
  /** Optional external cancellation signal. */
  readonly signal?: AbortSignal;
  /** Maximum bytes buffered per stream before truncation (default 2 MiB). */
  readonly maxOutputBytes?: number;
  /** Grace period before escalating SIGTERM to SIGKILL (default 2000 ms). */
  readonly killGraceMs?: number;
  /** Optional live stdout chunk listener. */
  readonly onStdout?: (chunk: string) => void;
  /** Optional live stderr chunk listener. */
  readonly onStderr?: (chunk: string) => void;
  /** Optional spawn override for deterministic unit testing. */
  readonly spawnImpl?: SpawnFn;
}

/** Error thrown when a runner configuration fails safety or schema validation. */
export class ProofRunnerValidationError extends Error {
  readonly errors: readonly string[];

  constructor(errors: readonly string[]) {
    super(`Invalid Rattle runner configuration: ${errors.join(' ')}`);
    this.name = 'ProofRunnerValidationError';
    this.errors = errors;
  }
}

const DEFAULT_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const DEFAULT_KILL_GRACE_MS = 2_000;

// Strict token allowlists for executable paths and remote shell-sensitive arguments.
const SAFE_BINARY_RE = /^[A-Za-z0-9_./+-]+$/;
const SAFE_REMOTE_PATH_RE = /^[A-Za-z0-9_./@:+-]+$/;
const SHELL_META_RE = /[;|&$`<>(){}[\]*?~#\\'"\n\r\t\u0000]/;
const DANGEROUS_SSH_OPTION_RE =
  /^(?:proxycommand|localcommand|permitlocalcommand|remotecommand|match)\b/i;

let runSequence = 0;

function nextRunId(): string {
  runSequence += 1;
  return `run-${Date.now().toString(36)}-${runSequence}`;
}

/** Resolves the default Bazel action from the target suffix when not explicitly specified. */
export function resolveBazelAction(
  config: RattleRunnerConfig,
  explicitAction?: BazelAction,
): BazelAction {
  if (explicitAction !== undefined) {
    return explicitAction;
  }
  return config.target.endsWith('.dev') ? 'run' : 'build';
}

function validateExtraSshArgs(extraSshArgs: readonly string[]): string[] {
  const errors: string[] = [];
  for (let i = 0; i < extraSshArgs.length; i += 1) {
    const arg = extraSshArgs[i]!;
    if (arg === '-F' || arg.startsWith('-F')) {
      errors.push('ssh.extraSshArgs must not override SSH config file with -F.');
      continue;
    }
    if (arg === '-o') {
      const next = extraSshArgs[i + 1];
      if (!next || DANGEROUS_SSH_OPTION_RE.test(next.trim())) {
        errors.push(`ssh.extraSshArgs contains disallowed SSH option: "${next ?? ''}".`);
      }
      i += 1;
      continue;
    }
    if (arg.startsWith('-o')) {
      const optBody = arg.slice(2).trim();
      if (DANGEROUS_SSH_OPTION_RE.test(optBody)) {
        errors.push(`ssh.extraSshArgs contains disallowed SSH option: "${arg}".`);
      }
    }
  }
  return errors;
}

/**
 * Validates both protocol schema and runner-specific command-injection invariants.
 * Returns an empty array when safe to execute.
 */
export function validateSafeRunnerConfig(
  config: RattleRunnerConfig,
  options: BuildCommandOptions = {},
): readonly string[] {
  const errors: string[] = [...validateRunnerConfig(config)];
  const action = resolveBazelAction(config, options.action);

  if (config.bazelBinary.startsWith('-') || !SAFE_BINARY_RE.test(config.bazelBinary)) {
    errors.push(
      `Unsafe bazelBinary "${config.bazelBinary}": must not start with "-" or contain shell metacharacters.`,
    );
  }

  if (action === 'build' && config.onlyPrefix !== undefined) {
    errors.push('onlyPrefix is only supported for "run" (.dev) targets, not "build".');
  }

  if (config.extraBazelArgs !== undefined) {
    for (const arg of config.extraBazelArgs) {
      if (arg === '--') {
        errors.push('extraBazelArgs must not contain bare "--" separator.');
        break;
      }
    }
  }

  if (config.mode === 'ssh' && config.ssh !== undefined) {
    const remoteRoot = config.ssh.remoteWorkspaceRoot;
    if (
      remoteRoot.startsWith('-') ||
      remoteRoot.includes('..') ||
      !SAFE_REMOTE_PATH_RE.test(remoteRoot)
    ) {
      errors.push(
        `Unsafe ssh.remoteWorkspaceRoot "${remoteRoot}": must be a clean path without "..", whitespace, or shell metacharacters.`,
      );
    }

    if (
      config.ssh.identityFile !== undefined &&
      config.ssh.identityFile.startsWith('-')
    ) {
      errors.push('ssh.identityFile must not start with "-".');
    }

    if (config.ssh.extraSshArgs !== undefined) {
      errors.push(...validateExtraSshArgs(config.ssh.extraSshArgs));
    }

    for (const [label, list] of [
      ['extraBazelArgs', config.extraBazelArgs],
      ['extraDevArgs', config.extraDevArgs],
    ] as const) {
      if (list !== undefined) {
        for (const arg of list) {
          if (SHELL_META_RE.test(arg)) {
            errors.push(
              `${label} contains shell metacharacters disallowed in SSH mode: "${arg}".`,
            );
            break;
          }
        }
      }
    }
  }

  return errors;
}

/** Encodes validated remote workspace, binary, and argv as newline-separated stdin records. */
function encodeRemoteStdinPayload(
  remoteWorkspaceRoot: string,
  bazelBinary: string,
  bazelArgs: readonly string[],
): string {
  const fields = [remoteWorkspaceRoot, bazelBinary, ...bazelArgs];
  for (const field of fields) {
    if (field.length === 0 || /[\r\n\u0000]/.test(field)) {
      throw new ProofRunnerValidationError([
        `Remote stdin payload field must be non-empty and free of newlines or NUL bytes: "${field}".`,
      ]);
    }
  }
  return `${fields.join('\n')}\n`;
}

/** Builds the Bazel argument array (`run` or `build`) without invoking any shell. */
export function buildBazelArgs(
  config: RattleRunnerConfig,
  options: BuildCommandOptions = {},
): readonly string[] {
  const action = resolveBazelAction(config, options.action);
  const args: string[] = [action];

  if (config.extraBazelArgs && config.extraBazelArgs.length > 0) {
    args.push(...config.extraBazelArgs);
  }

  args.push(config.target);

  if (action === 'run') {
    const devArgs: string[] = [];
    if (config.onlyPrefix !== undefined) {
      devArgs.push('--only', config.onlyPrefix);
    }
    if (config.extraDevArgs && config.extraDevArgs.length > 0) {
      devArgs.push(...config.extraDevArgs);
    }
    if (devArgs.length > 0) {
      args.push('--', ...devArgs);
    }
  }

  return args;
}

/**
 * Validates `config` and constructs a shell-free `RunnerSpawnSpec` for local or SSH execution.
 * Throws `ProofRunnerValidationError` if any argument fails validation.
 */
export function buildRunnerCommand(
  config: RattleRunnerConfig,
  options: BuildCommandOptions = {},
): RunnerSpawnSpec {
  const errors = validateSafeRunnerConfig(config, options);
  if (errors.length > 0) {
    throw new ProofRunnerValidationError(errors);
  }

  const bazelArgs = buildBazelArgs(config, options);

  if (config.mode === 'local') {
    return {
      command: config.bazelBinary,
      args: bazelArgs,
      cwd: config.workspaceRoot,
    };
  }

  const ssh = config.ssh!;
  const sshArgs: string[] = ['-T'];

  if (ssh.port !== undefined) {
    sshArgs.push('-p', String(ssh.port));
  }
  if (ssh.identityFile !== undefined) {
    sshArgs.push('-i', ssh.identityFile);
  }
  if (ssh.extraSshArgs && ssh.extraSshArgs.length > 0) {
    sshArgs.push(...ssh.extraSshArgs);
  }

  const destination = ssh.user !== undefined ? `${ssh.user}@${ssh.host}` : ssh.host;
  const stdinPayload = encodeRemoteStdinPayload(
    ssh.remoteWorkspaceRoot,
    config.bazelBinary,
    bazelArgs,
  );

  // `--` terminates SSH option parsing so `destination` can never be interpreted as an option.
  // The remote command is completely static; all dynamic parameters flow exclusively via stdin.
  sshArgs.push('--', destination, SSH_STATIC_REMOTE_COMMAND);

  return {
    command: 'ssh',
    args: sshArgs,
    cwd: config.workspaceRoot,
    stdinPayload,
  };
}

class BoundedBuffer {
  private readonly chunks: string[] = [];
  private byteLength = 0;
  private truncated = false;

  constructor(private readonly maxBytes: number) {}

  get isTruncated(): boolean {
    return this.truncated;
  }

  append(chunk: string): void {
    if (this.truncated || chunk.length === 0) {
      return;
    }
    const chunkBytes = Buffer.byteLength(chunk, 'utf8');
    if (this.byteLength + chunkBytes > this.maxBytes) {
      const remaining = Math.max(0, this.maxBytes - this.byteLength);
      if (remaining > 0) {
        this.chunks.push(Buffer.from(chunk, 'utf8').subarray(0, remaining).toString('utf8'));
      }
      this.chunks.push('\n[output truncated: exceeded runner buffer limit]');
      this.byteLength = this.maxBytes;
      this.truncated = true;
      return;
    }
    this.chunks.push(chunk);
    this.byteLength += chunkBytes;
  }

  toString(): string {
    return this.chunks.join('');
  }
}

function terminateChild(child: ChildProcess, graceMs: number): () => void {
  let escalated = false;
  try {
    child.kill('SIGTERM');
  } catch {
    // Process may have already exited.
  }

  const killTimer = setTimeout(() => {
    if (!escalated && child.exitCode === null && child.signalCode === null) {
      escalated = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore already-dead process errors.
      }
    }
  }, graceMs);
  killTimer.unref?.();
  child.once('close', () => {
    clearTimeout(killTimer);
  });

  return () => {
    clearTimeout(killTimer);
  };
}

function extractExpectedTrialCrate(target: string): string | undefined {
  const colonIdx = target.lastIndexOf(':');
  if (colonIdx < 0) {
    return undefined;
  }
  const targetName = target.slice(colonIdx + 1);
  return targetName.endsWith('.dev') && targetName.length > 4
    ? targetName.slice(0, -4)
    : undefined;
}

/**
 * Executes a single Rattle `.dev` or `bazel build` proof check using `spawn(..., { shell: false })`.
 */
export async function runProofCheck(
  config: RattleRunnerConfig,
  options: ProofRunOptions = {},
): Promise<ProofRunResult> {
  const action = resolveBazelAction(config, options.action);
  const spec = buildRunnerCommand(config, { action });
  const runId = nextRunId();
  const startedAtMs = Date.now();
  const startedAt = new Date(startedAtMs).toISOString();
  const isTrial = action === 'run' && config.target.endsWith('.dev');
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const spawnImpl = options.spawnImpl ?? spawn;

  const buildResult = (
    status: ProofRunStatus,
    exitCode: number | null,
    stdout: string,
    stderr: string,
    extraDiagnostics: readonly ProofDiagnostic[] = [],
    wasTruncated = false,
  ): ProofRunResult => {
    const parsed = parseProofOutput(stdout, stderr);
    const diagnostics: ProofDiagnostic[] = [...parsed.diagnostics, ...extraDiagnostics];
    const hasReportedErrors =
      parsed.reportedErrorCount !== undefined && parsed.reportedErrorCount > 0;

    if (wasTruncated) {
      diagnostics.push({
        severity: 'error',
        message:
          'Proof runner output was truncated after exceeding the buffer limit; result cannot be verified.',
      });
    }

    if (hasReportedErrors && parsed.openGoals.length === 0) {
      diagnostics.push({
        severity: 'error',
        message: `Proof runner reported ${parsed.reportedErrorCount} error(s) (exit code ${exitCode ?? 'null'}).`,
      });
    }

    const modeContradiction = !isTrial && parsed.passedTrial;
    if (modeContradiction) {
      diagnostics.push({
        severity: 'error',
        message:
          'Non-trial build run emitted a .dev trial-pass message instead of a full verification build result.',
      });
    }

    const hasErrorDiag = diagnostics.some((d) => d.severity === 'error');

    let finalStatus = status;
    if (finalStatus !== 'cancelled' && finalStatus !== 'timeout') {
      if (wasTruncated || modeContradiction) {
        finalStatus = 'error';
      } else if (parsed.openGoals.length > 0) {
        finalStatus = 'open-goals';
      } else if (exitCode === 0 && !hasErrorDiag && !hasReportedErrors) {
        if (isTrial) {
          const expectedTrialCrate = extractExpectedTrialCrate(config.target);
          if (!parsed.passedTrial) {
            finalStatus = 'error';
            diagnostics.push({
              severity: 'error',
              message:
                'Trial (.dev) run exited with code 0 without matching Rattle trial-pass confirmation output.',
            });
          } else if (parsed.trialConflicting) {
            finalStatus = 'error';
            diagnostics.push({
              severity: 'error',
              message:
                'Trial (.dev) run emitted conflicting trial-pass confirmation lines.',
            });
          } else if (
            expectedTrialCrate !== undefined &&
            parsed.trialCrateName !== expectedTrialCrate
          ) {
            finalStatus = 'error';
            diagnostics.push({
              severity: 'error',
              message: `Trial (.dev) confirmation crate (${parsed.trialCrateName ?? 'unknown'}) did not match requested target crate (${expectedTrialCrate}).`,
            });
          } else if (parsed.trialOnlyPrefix !== config.onlyPrefix) {
            finalStatus = 'error';
            diagnostics.push({
              severity: 'error',
              message: `Trial (.dev) confirmation --only scope (${parsed.trialOnlyPrefix ?? 'none'}) did not match requested scope (${config.onlyPrefix ?? 'none'}).`,
            });
          } else {
            finalStatus = 'passed';
          }
        } else {
          finalStatus = 'passed';
        }
      } else {
        finalStatus = 'error';
        if (diagnostics.length === 0) {
          diagnostics.push({
            severity: 'error',
            message:
              exitCode === null
                ? 'Proof runner terminated abnormally without an exit code.'
                : `Proof runner exited with code ${exitCode} without structured diagnostics.`,
          });
        }
      }
    }

    return {
      protocolVersion: PROTOCOL_VERSION,
      runId,
      mode: config.mode,
      target: config.target,
      ...(config.onlyPrefix !== undefined ? { onlyPrefix: config.onlyPrefix } : {}),
      status: finalStatus,
      exitCode,
      startedAt,
      durationMs: Math.max(0, Date.now() - startedAtMs),
      isTrial,
      openGoals: parsed.openGoals,
      diagnostics,
      cheatWarnings: parsed.cheatWarnings,
      axioms: parsed.axioms,
      stdout,
      stderr,
    };
  };

  if (options.signal?.aborted) {
    return buildResult('cancelled', null, '', '', [
      { severity: 'info', message: 'Proof run was cancelled before starting.' },
    ]);
  }

  return await new Promise<ProofRunResult>((resolve) => {
    const stdoutBuf = new BoundedBuffer(maxOutputBytes);
    const stderrBuf = new BoundedBuffer(maxOutputBytes);
    let settled = false;
    let timedOut = false;
    let cancelled = false;
    let clearKillTimer: (() => void) | undefined;

    let child: ChildProcess;
    try {
      child = spawnImpl(spec.command, [...spec.args], {
        cwd: spec.cwd,
        shell: false,
        stdio: [spec.stdinPayload !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      resolve(
        buildResult('error', null, '', '', [
          { severity: 'error', message: `Failed to spawn ${spec.command}: ${message}` },
        ]),
      );
      return;
    }

    const cleanup = (preserveKillTimer = false): void => {
      clearTimeout(timeoutHandle);
      if (!preserveKillTimer) {
        clearKillTimer?.();
      }
      if (options.signal) {
        options.signal.removeEventListener('abort', onAbort);
      }
    };

    const finish = (
      status: ProofRunStatus,
      exitCode: number | null,
      extraDiagnostics: readonly ProofDiagnostic[] = [],
      preserveKillTimer = false,
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup(preserveKillTimer);
      resolve(
        buildResult(
          status,
          exitCode,
          stdoutBuf.toString(),
          stderrBuf.toString(),
          extraDiagnostics,
          stdoutBuf.isTruncated || stderrBuf.isTruncated,
        ),
      );
    };

    const onAbort = (): void => {
      if (settled || cancelled) {
        return;
      }
      cancelled = true;
      clearKillTimer = terminateChild(child, killGraceMs);
    };

    if (options.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    const timeoutHandle = setTimeout(() => {
      if (settled || timedOut) {
        return;
      }
      timedOut = true;
      clearKillTimer = terminateChild(child, killGraceMs);
    }, config.timeoutMs);
    timeoutHandle.unref?.();

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string | Buffer) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      stdoutBuf.append(text);
      options.onStdout?.(text);
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string | Buffer) => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      stderrBuf.append(text);
      options.onStderr?.(text);
    });

    child.once('error', (err: Error) => {
      finish('error', null, [
        { severity: 'error', message: `Process error (${spec.command}): ${err.message}` },
      ]);
    });

    child.once('close', (code: number | null) => {
      if (cancelled) {
        finish('cancelled', code, [
          { severity: 'info', message: 'Proof run cancelled by user.' },
        ]);
        return;
      }
      if (timedOut) {
        finish('timeout', code, [
          {
            severity: 'error',
            message: `Proof run timed out after ${config.timeoutMs} ms.`,
          },
        ]);
        return;
      }
      finish(code === 0 ? 'passed' : 'error', code);
    });

    if (spec.stdinPayload !== undefined) {
      if (!child.stdin) {
        clearKillTimer = terminateChild(child, killGraceMs);
        finish(
          'error',
          null,
          [
            {
              severity: 'error',
              message: 'Failed to open stdin pipe for remote SSH runner parameters.',
            },
          ],
          true,
        );
        return;
      }

      const handleStdinFailure = (err: Error): void => {
        if (settled) {
          return;
        }
        clearKillTimer = terminateChild(child, killGraceMs);
        finish(
          'error',
          child.exitCode,
          [
            {
              severity: 'error',
              message: `Failed to write remote runner parameters to stdin: ${err.message}`,
            },
          ],
          true,
        );
      };

      child.stdin.once('error', handleStdinFailure);
      try {
        child.stdin.end(spec.stdinPayload, 'utf8');
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        handleStdinFailure(error);
      }
    }
  });
}

/**
 * Stateful runner manager ensuring at most one active proof process per explorer instance
 * with explicit cancellation and safe teardown.
 */
export class ProofRunner {
  private activeAbort: AbortController | null = null;

  constructor(private readonly spawnImpl?: SpawnFn) {}

  get isRunning(): boolean {
    return this.activeAbort !== null;
  }

  /** Cancels any in-flight proof check. Returns true if an active run was signalled. */
  cancel(): boolean {
    if (!this.activeAbort) {
      return false;
    }
    this.activeAbort.abort();
    return true;
  }

  /**
   * Starts a proof check, automatically cancelling any previous in-flight run first.
   */
  async run(
    config: RattleRunnerConfig,
    options: Omit<ProofRunOptions, 'signal'> & { readonly signal?: AbortSignal } = {},
  ): Promise<ProofRunResult> {
    this.cancel();

    const controller = new AbortController();
    this.activeAbort = controller;

    const externalSignal = options.signal;
    const relayAbort = (): void => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', relayAbort, { once: true });
      }
    }

    try {
      return await runProofCheck(config, {
        ...options,
        signal: controller.signal,
        ...(this.spawnImpl !== undefined && options.spawnImpl === undefined
          ? { spawnImpl: this.spawnImpl }
          : {}),
      });
    } finally {
      if (externalSignal) {
        externalSignal.removeEventListener('abort', relayAbort);
      }
      if (this.activeAbort === controller) {
        this.activeAbort = null;
      }
    }
  }

  dispose(): void {
    this.cancel();
  }
}
