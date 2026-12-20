import { randomBytes } from 'node:crypto';
import type * as vscode from 'vscode';
import { formatGoalCopyTemplate, groupGoalsByFunction } from './goalParser.js';
import type {
  CheatWarning,
  ExplorerToHostMessage,
  HostToExplorerMessage,
  OpenGoal,
  ProofRunResult,
  SourceLocation,
} from './protocol.js';

/** VS Code WebviewView identifier for the Open Goal Proof Explorer panel. */
export const PROOF_EXPLORER_VIEW_ID = 'rattle.proofExplorer' as const;

/** Host callbacks wired by the extension entrypoint when handling webview actions. */
export interface ProofExplorerHostActions {
  readonly onRunCheck?: (request: {
    readonly target?: string;
    readonly onlyPrefix?: string;
  }) => void | Promise<void>;
  readonly onCancelRun?: () => void;
  readonly onRevealLocation?: (location: SourceLocation) => void | Promise<void>;
  readonly onCopySkeleton?: (goalId: string, skeleton: string) => void | Promise<void>;
}

/** Snapshot of explorer state retained across webview reloads. */
export interface ProofExplorerState {
  readonly isRunning: boolean;
  readonly activeRunId?: string;
  readonly activeTarget?: string;
  readonly activeOnlyPrefix?: string;
  readonly lastResult?: ProofRunResult;
  readonly cheatWarnings: readonly CheatWarning[];
}

/** View-model entry for one function group in the Proof Explorer. */
export interface GroupedGoalSection {
  readonly functionName: string;
  readonly goals: readonly (OpenGoal & { readonly copyTemplate: string })[];
}

/** Escapes HTML special characters for safe static markup interpolation. */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Generates a 128-bit cryptographic nonce for the webview CSP header. */
export function createWebviewNonce(): string {
  return randomBytes(16).toString('hex');
}

/** Groups open goals by function and attaches ready-to-copy AnTT proof templates. */
export function buildGroupedGoalSections(
  goals: readonly OpenGoal[],
): readonly GroupedGoalSection[] {
  const grouped = groupGoalsByFunction(goals);
  const sections: GroupedGoalSection[] = [];
  for (const [functionName, fnGoals] of grouped) {
    sections.push({
      functionName,
      goals: fnGoals.map((goal) => ({
        ...goal,
        copyTemplate: formatGoalCopyTemplate(goal),
      })),
    });
  }
  return sections;
}

function isSourceLocation(value: unknown): value is SourceLocation {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj['filePath'] !== 'string' || obj['filePath'].length === 0) {
    return false;
  }
  if (typeof obj['line'] !== 'number' || !Number.isInteger(obj['line']) || obj['line'] < 1) {
    return false;
  }
  if (
    obj['column'] !== undefined &&
    (typeof obj['column'] !== 'number' || !Number.isInteger(obj['column']) || obj['column'] < 1)
  ) {
    return false;
  }
  return true;
}

/** Strictly validates untrusted messages posted from the webview into the extension host. */
export function parseExplorerMessage(raw: unknown): ExplorerToHostMessage | null {
  if (typeof raw !== 'object' || raw === null) {
    return null;
  }
  const msg = raw as Record<string, unknown>;
  switch (msg['type']) {
    case 'ready':
      return { type: 'ready' };
    case 'cancelRun':
      return { type: 'cancelRun' };
    case 'runCheck': {
      const target = msg['target'];
      const onlyPrefix = msg['onlyPrefix'];
      if (target !== undefined && typeof target !== 'string') {
        return null;
      }
      if (onlyPrefix !== undefined && typeof onlyPrefix !== 'string') {
        return null;
      }
      return {
        type: 'runCheck',
        ...(target !== undefined ? { target } : {}),
        ...(onlyPrefix !== undefined ? { onlyPrefix } : {}),
      };
    }
    case 'revealLocation': {
      if (!isSourceLocation(msg['location'])) {
        return null;
      }
      return {
        type: 'revealLocation',
        location: msg['location'],
      };
    }
    case 'copySkeleton': {
      if (typeof msg['goalId'] !== 'string' || typeof msg['skeleton'] !== 'string') {
        return null;
      }
      return {
        type: 'copySkeleton',
        goalId: msg['goalId'],
        skeleton: msg['skeleton'],
      };
    }
    default:
      return null;
  }
}

/**
 * Renders the self-contained Proof Explorer HTML document with strict CSP
 * and DOM-safe (non-innerHTML) client rendering.
 */
export function renderProofExplorerHtml(cspSource: string, nonce: string): string {
  const safeCspSource = escapeHtml(cspSource);
  const safeNonce = escapeHtml(nonce);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${safeCspSource} 'nonce-${safeNonce}'; script-src 'nonce-${safeNonce}';"
  />
  <title>Rattle Proof Explorer</title>
  <style nonce="${safeNonce}">
    :root {
      color-scheme: light dark;
    }
    body {
      margin: 0;
      padding: 10px 12px 24px;
      font-family: var(--vscode-font-family, sans-serif);
      font-size: var(--vscode-font-size, 13px);
      color: var(--vscode-foreground);
      background: var(--vscode-sideBar-background, var(--vscode-editor-background));
      line-height: 1.45;
    }
    .toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.25));
      margin-bottom: 10px;
    }
    .status-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.02em;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
    }
    .badge-passed {
      background: var(--vscode-testing-iconPassed, #2e7d32);
      color: #ffffff;
    }
    .badge-open {
      background: var(--vscode-editorWarning-foreground, #b8860b);
      color: #111111;
    }
    .badge-error {
      background: var(--vscode-editorError-foreground, #c62828);
      color: #ffffff;
    }
    .badge-running {
      background: var(--vscode-progressBar-background, #1976d2);
      color: #ffffff;
    }
    .actions {
      display: flex;
      gap: 6px;
    }
    button {
      border: 1px solid transparent;
      border-radius: 3px;
      padding: 4px 9px;
      font-size: 12px;
      cursor: pointer;
      color: var(--vscode-button-foreground);
      background: var(--vscode-button-background);
    }
    button:hover:not(:disabled) {
      background: var(--vscode-button-hoverBackground);
    }
    button.secondary {
      color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
      background: var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.18));
    }
    button.secondary:hover:not(:disabled) {
      background: var(--vscode-button-secondaryHoverBackground, rgba(128, 128, 128, 0.28));
    }
    button:disabled {
      opacity: 0.5;
      cursor: default;
    }
    .meta {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      margin-bottom: 10px;
      word-break: break-word;
    }
    .banner {
      border-left: 3px solid var(--vscode-editorWarning-foreground, #d29922);
      background: var(--vscode-editorWidget-background, rgba(128, 128, 128, 0.1));
      padding: 8px 10px;
      border-radius: 3px;
      margin-bottom: 10px;
    }
    .banner-error {
      border-left-color: var(--vscode-editorError-foreground, #d32f2f);
    }
    .banner-title {
      font-weight: 600;
      margin-bottom: 4px;
    }
    .fn-group {
      border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.25));
      border-radius: 4px;
      margin-bottom: 10px;
      overflow: hidden;
    }
    .fn-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 10px;
      background: var(--vscode-sideBarSectionHeader-background, rgba(128, 128, 128, 0.12));
    }
    .fn-title {
      font-family: var(--vscode-editor-font-family, monospace);
      font-weight: 600;
      font-size: 12px;
    }
    .goal-card {
      padding: 8px 10px;
      border-top: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.2));
    }
    .goal-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
      margin-bottom: 6px;
    }
    .goal-name {
      font-family: var(--vscode-editor-font-family, monospace);
      font-weight: 600;
    }
    .loc-link {
      background: transparent;
      color: var(--vscode-textLink-foreground, #3794ff);
      padding: 0;
      border: none;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      text-decoration: underline;
    }
    .loc-link:hover {
      background: transparent;
      color: var(--vscode-textLink-activeForeground, #3794ff);
    }
    .target-box {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
      padding: 6px 8px;
      border-radius: 3px;
      background: var(--vscode-textCodeBlock-background, rgba(128, 128, 128, 0.14));
      white-space: pre-wrap;
      word-break: break-word;
      margin-bottom: 6px;
    }
    .failure-note {
      color: var(--vscode-editorError-foreground, #f14c4c);
      font-size: 12px;
      margin-bottom: 6px;
      white-space: pre-wrap;
    }
    details {
      margin-top: 6px;
    }
    summary {
      cursor: pointer;
      font-size: 12px;
      font-weight: 600;
      user-select: none;
    }
    .facts-list {
      margin: 4px 0 0;
      padding: 0;
      list-style: none;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 12px;
    }
    .facts-list li {
      padding: 2px 6px;
      border-radius: 2px;
    }
    .facts-list li:nth-child(odd) {
      background: rgba(128, 128, 128, 0.08);
    }
    .fact-muted {
      opacity: 0.65;
      font-style: italic;
    }
    .skeleton-pre {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      padding: 6px 8px;
      border-radius: 3px;
      background: var(--vscode-textCodeBlock-background, rgba(128, 128, 128, 0.14));
      overflow-x: auto;
      white-space: pre;
      margin: 6px 0 0;
    }
    .goal-actions {
      display: flex;
      gap: 6px;
      margin-top: 6px;
      flex-wrap: wrap;
    }
    .empty-state {
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
      padding: 16px 4px;
      text-align: center;
    }
    .warn-item {
      margin-top: 6px;
      font-size: 12px;
    }
    .warn-snippet {
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      opacity: 0.85;
    }
  </style>
</head>
<body>
  <div id="root"></div>
  <script nonce="${safeNonce}">
    (function () {
      const vscode = acquireVsCodeApi();
      const root = document.getElementById('root');

      const state = {
        isRunning: false,
        activeTarget: null,
        activeOnlyPrefix: null,
        lastResult: null,
        cheatWarnings: [],
      };

      function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
      }

      function formatFallbackTemplate(goal) {
        if (goal.skeleton && goal.skeleton.trim().length > 0) {
          return goal.skeleton.trim();
        }
        const lines = ['-- Goal \`' + goal.name + '\` in \`' + goal.functionName + '\`'];
        for (const f of goal.facts || []) {
          lines.push('--   ' + f.name + ' : ' + f.type);
        }
        lines.push('--   ⊢ ' + goal.target);
        if (goal.source === 'rattle-dev') {
          const crate = goal.crateName || 'CRATE';
          const defName = goal.functionName + '-' + goal.name;
          lines.push('from Rattle.' + crate + '.crate.needs use ' + defName + '-goal');
          lines.push('pub ' + defName + ' {𝓁} : ' + defName + '-goal {𝓁}');
          lines.push(defName + ' known = ?' + goal.name.replace(/[^A-Za-z0-9_-]/g, '_'));
        }
        return lines.join('\\n');
      }

      function statusMeta() {
        if (state.isRunning) {
          return { label: 'Running...', cls: 'badge badge-running' };
        }
        if (!state.lastResult) {
          return { label: 'Idle', cls: 'badge' };
        }
        const r = state.lastResult;
        switch (r.status) {
          case 'passed':
            return {
              label: r.isTrial ? 'Trial Passed' : 'Build Succeeded',
              cls: 'badge badge-passed',
            };
          case 'open-goals':
            return {
              label: r.openGoals.length + ' Open Goal' + (r.openGoals.length === 1 ? '' : 's'),
              cls: 'badge badge-open',
            };
          case 'timeout':
            return { label: 'Timed Out', cls: 'badge badge-error' };
          case 'cancelled':
            return { label: 'Cancelled', cls: 'badge' };
          default:
            return { label: 'Error', cls: 'badge badge-error' };
        }
      }

      function renderLocationButton(loc) {
        const label = loc.filePath + ':' + loc.line + (loc.column ? ':' + loc.column : '');
        const btn = el('button', 'loc-link', label);
        btn.type = 'button';
        btn.addEventListener('click', () => {
          vscode.postMessage({ type: 'revealLocation', location: loc });
        });
        return btn;
      }

      function render() {
        root.textContent = '';

        // 1. Toolbar
        const toolbar = el('div', 'toolbar');
        const statusRow = el('div', 'status-row');
        const st = statusMeta();
        statusRow.appendChild(el('span', st.cls, st.label));
        if (state.lastResult && state.lastResult.isTrial && !state.isRunning) {
          statusRow.appendChild(el('span', 'badge', 'Trial (.dev)'));
        }
        toolbar.appendChild(statusRow);

        const actions = el('div', 'actions');
        const runBtn = el('button', '', 'Run Check');
        runBtn.type = 'button';
        runBtn.disabled = state.isRunning;
        runBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'runCheck' });
        });
        actions.appendChild(runBtn);

        const cancelBtn = el('button', 'secondary', 'Cancel');
        cancelBtn.type = 'button';
        cancelBtn.disabled = !state.isRunning;
        cancelBtn.addEventListener('click', () => {
          vscode.postMessage({ type: 'cancelRun' });
        });
        actions.appendChild(cancelBtn);

        toolbar.appendChild(actions);
        root.appendChild(toolbar);

        // 2. Run metadata
        if (state.isRunning && state.activeTarget) {
          const suffix = state.activeOnlyPrefix ? ' --only ' + state.activeOnlyPrefix : '';
          root.appendChild(el('div', 'meta', 'Target: ' + state.activeTarget + suffix));
        } else if (state.lastResult) {
          const r = state.lastResult;
          const parts = [r.target];
          if (r.onlyPrefix) parts.push('--only ' + r.onlyPrefix);
          parts.push(r.mode);
          parts.push(r.durationMs + ' ms');
          root.appendChild(el('div', 'meta', parts.join(' · ')));
        }

        // 3. Anti-cheat & verdict axiom banner
        const combinedWarnings = [];
        for (const w of state.cheatWarnings || []) combinedWarnings.push(w);
        if (state.lastResult && state.lastResult.cheatWarnings) {
          for (const w of state.lastResult.cheatWarnings) combinedWarnings.push(w);
        }
        if (combinedWarnings.length > 0) {
          const hasError = combinedWarnings.some((w) => w.severity === 'error');
          const banner = el('div', hasError ? 'banner banner-error' : 'banner');
          const details = document.createElement('details');
          details.open = true;
          details.appendChild(
            el(
              'summary',
              'banner-title',
              'Proof Integrity Warnings (' + combinedWarnings.length + ')',
            ),
          );
          for (const w of combinedWarnings) {
            const item = el('div', 'warn-item');
            item.appendChild(el('strong', '', '[' + w.ruleId + '] '));
            item.appendChild(document.createTextNode(w.message + ' '));
            if (w.location && w.location.filePath && w.location.filePath !== '<verdict>') {
              item.appendChild(renderLocationButton(w.location));
            }
            if (w.snippet) {
              item.appendChild(el('div', 'warn-snippet', w.snippet));
            }
            details.appendChild(item);
          }
          banner.appendChild(details);
          root.appendChild(banner);
        }

        // 4. Open goals grouped by function
        const goals = (state.lastResult && state.lastResult.openGoals) || [];
        if (goals.length > 0) {
          const grouped = new Map();
          for (const g of goals) {
            const list = grouped.get(g.functionName) || [];
            list.push(g);
            grouped.set(g.functionName, list);
          }

          for (const [fnName, fnGoals] of grouped.entries()) {
            const section = el('div', 'fn-group');
            const header = el('div', 'fn-header');
            header.appendChild(
              el('span', 'fn-title', fnName + ' (' + fnGoals.length + ')'),
            );

            const runOnlyBtn = el('button', 'secondary', 'Run --only ' + fnName);
            runOnlyBtn.type = 'button';
            runOnlyBtn.disabled = state.isRunning;
            runOnlyBtn.addEventListener('click', () => {
              vscode.postMessage({ type: 'runCheck', onlyPrefix: fnName });
            });
            header.appendChild(runOnlyBtn);
            section.appendChild(header);

            for (const goal of fnGoals) {
              const card = el('div', 'goal-card');

              const gHead = el('div', 'goal-header');
              const left = el('div', 'status-row');
              left.appendChild(el('span', 'goal-name', goal.name));
              left.appendChild(
                el(
                  'span',
                  goal.status === 'tactic-failed' ? 'badge badge-error' : 'badge badge-open',
                  goal.status,
                ),
              );
              gHead.appendChild(left);
              if (goal.location) {
                gHead.appendChild(renderLocationButton(goal.location));
              }
              card.appendChild(gHead);

              const targetText =
                '⊢ ' +
                goal.target +
                (goal.computedTarget ? '\\n(computed: ' + goal.computedTarget + ')' : '');
              card.appendChild(el('div', 'target-box', targetText));

              if (goal.failureReason) {
                card.appendChild(el('div', 'failure-note', goal.failureReason));
              }

              if (goal.counterexample && goal.counterexample.length > 0) {
                const ceText =
                  'Counterexample: ' +
                  goal.counterexample
                    .map((c) => c.name + ' = ' + (c.value || '?'))
                    .join(', ');
                card.appendChild(el('div', 'failure-note', ceText));
              }

              // Expandable facts / hypotheses
              const facts = goal.facts || [];
              if (facts.length > 0) {
                const factsDetails = document.createElement('details');
                factsDetails.open = true;
                factsDetails.appendChild(
                  el('summary', '', 'Known Facts & Hypotheses (' + facts.length + ')'),
                );
                const ul = el('ul', 'facts-list');
                for (const fact of facts) {
                  let line = fact.name + ' : ' + fact.type;
                  if (fact.value !== undefined) line += ' ≔ ' + fact.value;
                  if (fact.implicitNote) line += ' ' + fact.implicitNote;
                  if (fact.notInScope) line += ' (not in scope)';
                  const li = el('li', fact.notInScope ? 'fact-muted' : '', line);
                  ul.appendChild(li);
                }
                factsDetails.appendChild(ul);
                card.appendChild(factsDetails);
              }

              // Copyable AnTT template
              const template = formatFallbackTemplate(goal);
              const skelDetails = document.createElement('details');
              skelDetails.appendChild(el('summary', '', 'Goal Proof Template'));
              skelDetails.appendChild(el('pre', 'skeleton-pre', template));
              card.appendChild(skelDetails);

              const cardActions = el('div', 'goal-actions');
              const copyBtn = el('button', '', 'Copy Goal Template');
              copyBtn.type = 'button';
              copyBtn.addEventListener('click', () => {
                vscode.postMessage({
                  type: 'copySkeleton',
                  goalId: goal.id,
                  skeleton: template,
                });
                copyBtn.textContent = 'Copied!';
                setTimeout(() => {
                  copyBtn.textContent = 'Copy Goal Template';
                }, 1500);
              });
              cardActions.appendChild(copyBtn);
              card.appendChild(cardActions);

              section.appendChild(card);
            }

            root.appendChild(section);
          }
        }

        // 5. General diagnostics
        const diagnostics = (state.lastResult && state.lastResult.diagnostics) || [];
        if (diagnostics.length > 0) {
          const diagBanner = el('div', 'banner banner-error');
          diagBanner.appendChild(
            el('div', 'banner-title', 'Diagnostics (' + diagnostics.length + ')'),
          );
          for (const d of diagnostics) {
            const item = el('div', 'warn-item');
            item.appendChild(el('strong', '', '[' + d.severity + '] '));
            item.appendChild(document.createTextNode(d.message + ' '));
            if (d.location) {
              item.appendChild(renderLocationButton(d.location));
            }
            diagBanner.appendChild(item);
          }
          root.appendChild(diagBanner);
        }

        // 6. Empty / passed state
        if (!state.isRunning && goals.length === 0 && diagnostics.length === 0) {
          if (state.lastResult && state.lastResult.status === 'passed') {
            const hasCaveats =
              (state.lastResult.axioms && state.lastResult.axioms.length > 0) ||
              (state.lastResult.cheatWarnings && state.lastResult.cheatWarnings.length > 0);
            const msg = state.lastResult.isTrial
              ? 'Trial passed with 0 open goals. Run bazel build for a full build check.'
              : hasCaveats
                ? 'Bazel build succeeded with 0 open goals, but axioms or proof integrity warnings were reported. Review warnings before treating as verified.'
                : 'Bazel build succeeded with 0 reported errors or open goals. Check BUILD.bazel proof settings and verdict outputs to confirm full verification.';
            root.appendChild(el('div', 'empty-state', msg));
          } else if (!state.lastResult) {
            root.appendChild(
              el('div', 'empty-state', 'Run a Rattle .dev check to inspect open proof goals.'),
            );
          }
        }
      }

      window.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || typeof msg.type !== 'string') return;
        switch (msg.type) {
          case 'runStarted':
            state.isRunning = true;
            state.activeTarget = msg.target || null;
            state.activeOnlyPrefix = msg.onlyPrefix || null;
            render();
            break;
          case 'runCompleted':
            state.isRunning = false;
            state.lastResult = msg.result;
            render();
            break;
          case 'cheatScanUpdated':
            state.cheatWarnings = Array.isArray(msg.warnings) ? msg.warnings : [];
            render();
            break;
          case 'clear':
            state.isRunning = false;
            state.activeTarget = null;
            state.activeOnlyPrefix = null;
            state.lastResult = null;
            state.cheatWarnings = [];
            render();
            break;
        }
      });

      render();
      vscode.postMessage({ type: 'ready' });
    })();
  </script>
</body>
</html>`;
}

/**
 * VS Code `WebviewViewProvider` implementing the interactive Open Goal Proof Explorer.
 * Retains proof state across sidebar hide/show cycles and enforces strict message validation.
 */
export class GoalViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = PROOF_EXPLORER_VIEW_ID;

  private view: vscode.WebviewView | undefined;
  private state: ProofExplorerState = {
    isRunning: false,
    cheatWarnings: [],
  };

  constructor(private readonly actions: ProofExplorerHostActions = {}) {}

  /** Returns the current immutable explorer state snapshot. */
  getState(): ProofExplorerState {
    return this.state;
  }

  /** Attaches and renders the Proof Explorer webview when VS Code opens the sidebar panel. */
  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
    };

    const nonce = createWebviewNonce();
    webviewView.webview.html = renderProofExplorerHtml(webviewView.webview.cspSource, nonce);

    webviewView.webview.onDidReceiveMessage((raw: unknown) => {
      void this.handleWebviewMessage(raw);
    });

    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = undefined;
      }
    });
  }

  /** Handles an incoming webview message after strict runtime validation. */
  async handleWebviewMessage(raw: unknown): Promise<void> {
    const message = parseExplorerMessage(raw);
    if (!message) {
      return;
    }

    switch (message.type) {
      case 'ready':
        this.syncStateToWebview();
        break;
      case 'runCheck':
        await this.actions.onRunCheck?.({
          ...(message.target !== undefined ? { target: message.target } : {}),
          ...(message.onlyPrefix !== undefined ? { onlyPrefix: message.onlyPrefix } : {}),
        });
        break;
      case 'cancelRun':
        this.actions.onCancelRun?.();
        break;
      case 'revealLocation':
        await this.actions.onRevealLocation?.(message.location);
        break;
      case 'copySkeleton':
        await this.actions.onCopySkeleton?.(message.goalId, message.skeleton);
        break;
    }
  }

  notifyRunStarted(runId: string, target: string, onlyPrefix?: string): void {
    this.state = {
      isRunning: true,
      activeRunId: runId,
      activeTarget: target,
      ...(onlyPrefix !== undefined ? { activeOnlyPrefix: onlyPrefix } : {}),
      ...(this.state.lastResult !== undefined ? { lastResult: this.state.lastResult } : {}),
      cheatWarnings: this.state.cheatWarnings,
    };
    this.postMessage({
      type: 'runStarted',
      runId,
      target,
      ...(onlyPrefix !== undefined ? { onlyPrefix } : {}),
    });
  }

  notifyRunCompleted(result: ProofRunResult): void {
    this.state = {
      isRunning: false,
      lastResult: result,
      cheatWarnings: this.state.cheatWarnings,
    };
    this.postMessage({
      type: 'runCompleted',
      result,
    });
  }

  notifyCheatScanUpdated(warnings: readonly CheatWarning[]): void {
    this.state = {
      ...this.state,
      cheatWarnings: [...warnings],
    };
    this.postMessage({
      type: 'cheatScanUpdated',
      warnings,
    });
  }

  clear(): void {
    this.state = {
      isRunning: false,
      cheatWarnings: [],
    };
    this.postMessage({ type: 'clear' });
  }

  private syncStateToWebview(): void {
    if (this.state.cheatWarnings.length > 0) {
      this.postMessage({
        type: 'cheatScanUpdated',
        warnings: this.state.cheatWarnings,
      });
    }
    if (this.state.lastResult) {
      this.postMessage({
        type: 'runCompleted',
        result: this.state.lastResult,
      });
    }
    if (this.state.isRunning && this.state.activeRunId && this.state.activeTarget) {
      this.postMessage({
        type: 'runStarted',
        runId: this.state.activeRunId,
        target: this.state.activeTarget,
        ...(this.state.activeOnlyPrefix !== undefined
          ? { onlyPrefix: this.state.activeOnlyPrefix }
          : {}),
      });
    }
  }

  private postMessage(message: HostToExplorerMessage): void {
    void this.view?.webview.postMessage(message);
  }
}
