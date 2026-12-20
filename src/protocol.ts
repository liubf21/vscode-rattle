/**
 * Frozen shared TypeScript contracts for `vscode-rattle`.
 *
 * Ownership & Stability:
 * - Established in M0 and frozen for parallel M1a (syntax/outline) and M1b
 *   (Open Goal Proof Explorer, `.dev` runner, parser, and anti-cheat diagnostics)
 *   development.
 * - Zero Node.js or VS Code runtime imports so this module can be imported
 *   directly by the extension host, webview code, and unit tests.
 *
 * Security Contract for Runners:
 * - Implementations consuming `RattleRunnerConfig` MUST execute external tools
 *   via `child_process.execFile` or `child_process.spawn` with explicit
 *   argument arrays (`shell: false`). NEVER interpolate paths, targets,
 *   prefixes, or SSH parameters into a shell command string.
 */

export const PROTOCOL_VERSION = '1.0.0' as const;
export const RATTLE_LANGUAGE_ID = 'rattle' as const;
export const ANTT_LANGUAGE_ID = 'antt' as const;

export const DEFAULT_RUNNER_TIMEOUT_MS = 120_000;
export const MIN_RUNNER_TIMEOUT_MS = 1_000;
export const MAX_RUNNER_TIMEOUT_MS = 3_600_000;

/** 1-based source location in a `.rt`, `.antt`, or `BUILD.bazel` file. */
export interface SourceLocation {
  /** Workspace-relative or normalized file path. */
  readonly filePath: string;
  /** 1-based start line. */
  readonly line: number;
  /** 1-based start column, when available. */
  readonly column?: number;
  /** 1-based end line, when available. */
  readonly endLine?: number;
  /** 1-based end column, when available. */
  readonly endColumn?: number;
}

/** Classification of a context hypothesis or fact available while proving a goal. */
export type GoalFactKind =
  | 'binder'
  | 'known'
  | 'definition'
  | 'field'
  | 'unfolding'
  | 'counterexample';

/** A single known fact, binder, or counterexample entry attached to an open goal. */
export interface GoalFact {
  /** Binder or `known.*` path (e.g. `known.requires`, `args.x`, `hu`). */
  readonly name: string;
  /** Proposition or type expression (e.g. `a ≤ b`, `ℕ`, `u ⊓ a ≡ a`). */
  readonly type: string;
  /** Optional bound definition value (e.g. RHS of `≔`). */
  readonly value?: string;
  /** Fact category. */
  readonly kind: GoalFactKind;
  /** True when AnTT marks this binder as `(not in scope)`. */
  readonly notInScope?: boolean;
  /** Optional implicit binder annotation (e.g. `(implicit: {x})`). */
  readonly implicitNote?: string;
}

/** Tool / phase that emitted an open goal. */
export type OpenGoalSource = 'rattle-dev' | 'antt-check';

/** Classification of why a goal remains open. */
export type OpenGoalStatus =
  | 'unanswered'
  | 'tactic-failed'
  | 'hole'
  | 'probe';

/** A single open proof obligation displayed in the Open Goal Proof Explorer. */
export interface OpenGoal {
  /** Deterministic identifier within a run (e.g. `midpoint:overflow_add-sum`). */
  readonly id: string;
  /** Goal name or hole label (e.g. `returns`, `overflow_add-sum`, `?missing_proof`). */
  readonly name: string;
  /** Enclosing Rattle function or AnTT declaration name. */
  readonly functionName: string;
  /** Crate or module name, if reported. */
  readonly crateName?: string;
  /** Producer of this open goal. */
  readonly source: OpenGoalSource;
  /** Reason the goal is open. */
  readonly status: OpenGoalStatus;
  /** Source location in `.rt` or `.antt`, when available. */
  readonly location?: SourceLocation;
  /** Target proposition / expected type (`⊢ ...`). */
  readonly target: string;
  /** Optional computed/normalized form emitted by AnTT (`(computed: ...)`). */
  readonly computedTarget?: string;
  /** Hypotheses / `known` facts in scope for this goal. */
  readonly facts: readonly GoalFact[];
  /** Tactic refusal or probe mismatch explanation, if present. */
  readonly failureReason?: string;
  /** Optional counterexample assignments emitted by `omega`. */
  readonly counterexample?: readonly GoalFact[];
  /** Suggested AnTT proof or invariant skeleton emitted by Rattle, if present. */
  readonly skeleton?: string;
  /** Verbatim raw compiler output slice for this goal. */
  readonly rawBlock: string;
}

/** Severity levels for anti-cheat and trust-boundary findings. */
export type CheatSeverity = 'error' | 'warning' | 'info';

/** Stable anti-cheat / trust-boundary rule identifiers. */
export type CheatRuleId =
  | 'bazel-proved-false'
  | 'bazel-unproved-modules'
  | 'bazel-axioms'
  | 'antt-axiom-decl'
  | 'antt-hole'
  | 'antt-probe'
  | 'rattle-rust-dialect'
  | 'rattle-foreign-unsafe'
  | 'rattle-vacuous-contract'
  | 'verdict-axiom';

/** A proof-integrity / anti-cheat diagnostic warning. */
export interface CheatWarning {
  /** Stable rule identifier. */
  readonly ruleId: CheatRuleId;
  /** Severity level. */
  readonly severity: CheatSeverity;
  /** Human-readable explanation of the verification risk. */
  readonly message: string;
  /** Location in `.rt`, `.antt`, `BUILD.bazel`, or verdict output. */
  readonly location: SourceLocation;
  /** Trimmed single-line source excerpt that triggered the rule. */
  readonly snippet: string;
  /** Optional actionable remediation guidance. */
  readonly suggestion?: string;
}

/** Execution backend for running Rattle `.dev` / Bazel targets. */
export type RunnerMode = 'local' | 'ssh';

/**
 * SSH remote execution target configuration.
 * All fields are passed as explicit argv elements to `ssh` (never via a local shell).
 */
export interface SshTargetConfig {
  /** SSH host or `~/.ssh/config` host alias (must not start with `-`). */
  readonly host: string;
  /** Optional SSH username (must not start with `-`). */
  readonly user?: string;
  /** Optional SSH port (`1..65535`). */
  readonly port?: number;
  /** Remote directory containing the Bazel workspace root. */
  readonly remoteWorkspaceRoot: string;
  /** Optional path to an SSH private key file (passed via `-i`). */
  readonly identityFile?: string;
  /** Optional additional SSH argv tokens (e.g. `['-o', 'BatchMode=yes']`). */
  readonly extraSshArgs?: readonly string[];
}

/**
 * Runner configuration for executing Rattle incremental proof checks (`.dev`)
 * either locally via Bazel or on a remote host over SSH.
 */
export interface RattleRunnerConfig {
  /** Execution mode: `'local'` or `'ssh'`. */
  readonly mode: RunnerMode;
  /** Local workspace root directory. */
  readonly workspaceRoot: string;
  /** Bazel executable name or path (e.g. `'bazel'` or `'bazelisk'`). */
  readonly bazelBinary: string;
  /** Bazel target label (e.g. `'//my_crate:my_crate.dev'`). */
  readonly target: string;
  /** Optional function prefix passed after `-- --only <prefix>`. */
  readonly onlyPrefix?: string;
  /** Optional extra Bazel CLI flags passed as discrete argv elements. */
  readonly extraBazelArgs?: readonly string[];
  /** Optional extra flags passed after `--` to the `.dev` runner. */
  readonly extraDevArgs?: readonly string[];
  /** Process timeout in milliseconds (`1_000..3_600_000`). */
  readonly timeoutMs: number;
  /** Remote SSH configuration; required when `mode === 'ssh'`. */
  readonly ssh?: SshTargetConfig;
}

/** Terminal state of a proof-checking execution. */
export type ProofRunStatus =
  | 'passed'
  | 'open-goals'
  | 'error'
  | 'timeout'
  | 'cancelled';

/** Non-goal compiler or runner diagnostic produced during a run. */
export interface ProofDiagnostic {
  readonly severity: 'error' | 'warning' | 'info';
  readonly message: string;
  readonly location?: SourceLocation;
  readonly rawBlock?: string;
}

/** Complete structured output of a Rattle `.dev` or AnTT proof run. */
export interface ProofRunResult {
  /** Protocol schema version. */
  readonly protocolVersion: typeof PROTOCOL_VERSION;
  /** Unique identifier for this proof run. */
  readonly runId: string;
  /** Execution backend used. */
  readonly mode: RunnerMode;
  /** Bazel target label or file path checked. */
  readonly target: string;
  /** Optional `--only` prefix applied to this run. */
  readonly onlyPrefix?: string;
  /** Outcome status. */
  readonly status: ProofRunStatus;
  /** Child process exit code, or `null` if killed/timed out/failed to spawn. */
  readonly exitCode: number | null;
  /** ISO-8601 UTC timestamp when the run began. */
  readonly startedAt: string;
  /** Elapsed duration in milliseconds. */
  readonly durationMs: number;
  /** True when run against a `.dev` trial target (does not produce a full verdict). */
  readonly isTrial: boolean;
  /** Parsed open proof goals. */
  readonly openGoals: readonly OpenGoal[];
  /** Other compiler, syntax, borrow-checker, or runner diagnostics. */
  readonly diagnostics: readonly ProofDiagnostic[];
  /** Anti-cheat and trust-boundary warnings found during the run or scan. */
  readonly cheatWarnings: readonly CheatWarning[];
  /** Axiom statements emitted by a verdict check, if any. */
  readonly axioms: readonly string[];
  /** Raw captured stdout. */
  readonly stdout: string;
  /** Raw captured stderr. */
  readonly stderr: string;
}

/** Messages sent from the VS Code extension host to the Proof Explorer webview. */
export type HostToExplorerMessage =
  | { readonly type: 'runStarted'; readonly runId: string; readonly target: string; readonly onlyPrefix?: string }
  | { readonly type: 'runCompleted'; readonly result: ProofRunResult }
  | { readonly type: 'cheatScanUpdated'; readonly warnings: readonly CheatWarning[] }
  | { readonly type: 'clear' };

/** Messages sent from the Proof Explorer webview to the VS Code extension host. */
export type ExplorerToHostMessage =
  | { readonly type: 'ready' }
  | { readonly type: 'runCheck'; readonly target?: string; readonly onlyPrefix?: string }
  | { readonly type: 'cancelRun' }
  | { readonly type: 'revealLocation'; readonly location: SourceLocation }
  | { readonly type: 'copySkeleton'; readonly goalId: string; readonly skeleton: string };

// ---------------------------------------------------------------------------
// Pure validation helpers (zero external dependencies)
// ---------------------------------------------------------------------------

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const BAZEL_TARGET_RE = /^(?:@[A-Za-z0-9_.-]*)?\/\/[A-Za-z0-9_./-]*:[A-Za-z0-9_./+-]+$/;
const SAFE_SSH_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const SAFE_SSH_USER_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const SAFE_PREFIX_RE = /^[A-Za-z0-9_.:/-]+$/;

/** Returns true if `value` is non-empty and free of ASCII control characters. */
export function isSafeArgumentToken(value: string): boolean {
  return value.length > 0 && !CONTROL_CHAR_RE.test(value);
}

/** Validates a canonical Bazel target label such as `//pkg:crate.dev` or `@repo//pkg:name.dev`. */
export function isValidBazelTarget(target: string): boolean {
  return BAZEL_TARGET_RE.test(target) && !target.includes('..');
}

/** Validates an SSH host / config alias, blocking option injection (`-o...`) and whitespace. */
export function isSafeSshHost(host: string): boolean {
  return SAFE_SSH_HOST_RE.test(host);
}

/** Validates an SSH username, blocking option injection and whitespace. */
export function isSafeSshUser(user: string): boolean {
  return SAFE_SSH_USER_RE.test(user);
}

/**
 * Validates a `RattleRunnerConfig` before execution.
 * Returns an empty array if valid, or a list of human-readable error strings.
 */
export function validateRunnerConfig(config: RattleRunnerConfig): readonly string[] {
  const errors: string[] = [];

  if (config.mode !== 'local' && config.mode !== 'ssh') {
    errors.push(`Unsupported runner mode: ${String(config.mode)}`);
  }
  if (!isSafeArgumentToken(config.workspaceRoot)) {
    errors.push('workspaceRoot must be a non-empty path without control characters.');
  }
  if (!isSafeArgumentToken(config.bazelBinary) || /\s/.test(config.bazelBinary)) {
    errors.push('bazelBinary must be a non-empty executable name or path without whitespace or control characters.');
  }
  if (!isValidBazelTarget(config.target)) {
    errors.push(`Invalid Bazel target label: "${config.target}". Expected e.g. "//pkg:crate.dev".`);
  }
  if (config.onlyPrefix !== undefined) {
    if (!SAFE_PREFIX_RE.test(config.onlyPrefix) || config.onlyPrefix.startsWith('-')) {
      errors.push(`Invalid onlyPrefix: "${config.onlyPrefix}".`);
    }
  }
  if (
    !Number.isInteger(config.timeoutMs) ||
    config.timeoutMs < MIN_RUNNER_TIMEOUT_MS ||
    config.timeoutMs > MAX_RUNNER_TIMEOUT_MS
  ) {
    errors.push(
      `timeoutMs must be an integer between ${MIN_RUNNER_TIMEOUT_MS} and ${MAX_RUNNER_TIMEOUT_MS}.`,
    );
  }

  for (const [label, list] of [
    ['extraBazelArgs', config.extraBazelArgs],
    ['extraDevArgs', config.extraDevArgs],
  ] as const) {
    if (list !== undefined) {
      for (const arg of list) {
        if (!isSafeArgumentToken(arg)) {
          errors.push(`${label} contains an empty or control-character argument.`);
          break;
        }
      }
    }
  }

  if (config.mode === 'ssh') {
    if (!config.ssh) {
      errors.push('ssh configuration is required when mode is "ssh".');
    } else {
      if (!isSafeSshHost(config.ssh.host)) {
        errors.push(`Invalid SSH host: "${config.ssh.host}".`);
      }
      if (config.ssh.user !== undefined && !isSafeSshUser(config.ssh.user)) {
        errors.push(`Invalid SSH user: "${config.ssh.user}".`);
      }
      if (
        config.ssh.port !== undefined &&
        (!Number.isInteger(config.ssh.port) || config.ssh.port < 1 || config.ssh.port > 65535)
      ) {
        errors.push(`Invalid SSH port: ${String(config.ssh.port)}. Must be 1..65535.`);
      }
      if (!isSafeArgumentToken(config.ssh.remoteWorkspaceRoot)) {
        errors.push('ssh.remoteWorkspaceRoot must be a non-empty path without control characters.');
      }
      if (
        config.ssh.identityFile !== undefined &&
        !isSafeArgumentToken(config.ssh.identityFile)
      ) {
        errors.push('ssh.identityFile must not be empty or contain control characters.');
      }
      if (config.ssh.extraSshArgs !== undefined) {
        for (const arg of config.ssh.extraSshArgs) {
          if (!isSafeArgumentToken(arg)) {
            errors.push('ssh.extraSshArgs contains an empty or control-character argument.');
            break;
          }
        }
      }
    }
  }

  return errors;
}
