import * as vscode from 'vscode';
import {
  RattleDiagnosticsController,
  detectDiagnosticFileKind,
} from './diagnostics.js';
import {
  buildRunnerConfigFromSettings,
  convertOutlineToDocumentSymbols,
  discoverBazelTarget,
  resolveFunctionAtCursor,
  resolveWorkspaceFilePath,
  type ExtensionRunnerSettings,
} from './extensionHelpers.js';
import { formatGoalCopyTemplate } from './goalParser.js';
import { GoalViewProvider, PROOF_EXPLORER_VIEW_ID } from './goalViewProvider.js';
import { extractDocumentOutline, type OutlineLanguageId } from './outline.js';
import { ProofRunner, type BazelAction } from './proofRunner.js';
import {
  ANTT_LANGUAGE_ID,
  DEFAULT_RUNNER_TIMEOUT_MS,
  RATTLE_LANGUAGE_ID,
  type CheatWarning,
  type OpenGoal,
  type SourceLocation,
} from './protocol.js';
import { getUnicodeCompletionDescriptors } from './unicodeInput.js';

let activeRunner: ProofRunner | undefined;

function readExtensionSettings(): ExtensionRunnerSettings {
  const cfg = vscode.workspace.getConfiguration('rattle');
  return {
    bazelPath: cfg.get<string>('bazelPath', 'bazel'),
    target: cfg.get<string>('target', ''),
    sshTarget: cfg.get<string>('sshTarget', ''),
    remoteWorkdir: cfg.get<string>('remoteWorkdir', ''),
    sshIdentityFile: cfg.get<string>('sshIdentityFile', ''),
    timeoutMs: cfg.get<number>('timeoutMs', DEFAULT_RUNNER_TIMEOUT_MS),
    warnUnproved: cfg.get<boolean>('warnUnproved', true),
    allowedAxioms: cfg.get<string[]>('allowedAxioms', []),
  };
}

function getWorkspaceRoot(activeUri?: vscode.Uri): string | undefined {
  if (activeUri) {
    const folder = vscode.workspace.getWorkspaceFolder(activeUri);
    if (folder) {
      return folder.uri.fsPath;
    }
  }
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

function createOutlineProvider(languageId: OutlineLanguageId): vscode.DocumentSymbolProvider {
  return {
    provideDocumentSymbols(document: vscode.TextDocument): vscode.DocumentSymbol[] {
      const symbols = extractDocumentOutline(document.getText(), languageId);
      return convertOutlineToDocumentSymbols(vscode, symbols);
    },
  };
}

function createUnicodeCompletionProvider(): vscode.CompletionItemProvider {
  return {
    provideCompletionItems(
      document: vscode.TextDocument,
      position: vscode.Position,
    ): vscode.CompletionItem[] {
      const lineText = document.lineAt(position.line).text;
      const descriptors = getUnicodeCompletionDescriptors(lineText, position.character);
      return descriptors.map((desc) => {
        const item = new vscode.CompletionItem(desc.label, vscode.CompletionItemKind.Operator);
        item.insertText = desc.insertText;
        item.detail = desc.detail;
        item.filterText = desc.filterText;
        item.sortText = desc.sortText;
        item.range = new vscode.Range(
          position.line,
          desc.startColumn,
          position.line,
          desc.endColumn,
        );
        return item;
      });
    },
  };
}

/**
 * Activates the Rattle & AnTT VS Code extension:
 * - DocumentSymbol outline & backslash-to-Unicode completion for `.rt` and `.antt`
 * - Static anti-cheat & trust-boundary DiagnosticsCollection
 * - Open Goal Proof Explorer webview and incremental `.dev` / `bazel build` runner
 */
export function activate(context: vscode.ExtensionContext): void {
  const outputChannel = vscode.window.createOutputChannel('Rattle Proof Runner');
  const antiCheatCollection = vscode.languages.createDiagnosticCollection('rattle-anticheat');
  const proofDiagnosticsCollection = vscode.languages.createDiagnosticCollection('rattle-proof');
  const proofDiagnostics = new RattleDiagnosticsController(vscode, proofDiagnosticsCollection);

  const runner = new ProofRunner();
  activeRunner = runner;

  const warningsByFile = new Map<string, readonly CheatWarning[]>();

  const getAntiCheatController = (): RattleDiagnosticsController => {
    const settings = readExtensionSettings();
    return new RattleDiagnosticsController(vscode, antiCheatCollection, {
      allowedAxioms: settings.allowedAxioms,
    });
  };

  const syncAggregatedWarnings = (explorer: GoalViewProvider): void => {
    const all: CheatWarning[] = [];
    for (const list of warningsByFile.values()) {
      all.push(...list);
    }
    explorer.notifyCheatScanUpdated(all);
  };

  const scanDocumentIfEnabled = (
    document: vscode.TextDocument,
    explorer: GoalViewProvider,
  ): readonly CheatWarning[] => {
    const settings = readExtensionSettings();
    if (!settings.warnUnproved) {
      antiCheatCollection.clear();
      warningsByFile.clear();
      explorer.notifyCheatScanUpdated([]);
      return [];
    }
    if (document.uri.scheme !== 'file') {
      return [];
    }
    if (detectDiagnosticFileKind(document.uri.fsPath) === 'unknown') {
      return [];
    }
    const controller = getAntiCheatController();
    const warnings = controller.scanDocument(document);
    if (warnings.length > 0) {
      warningsByFile.set(document.uri.fsPath, warnings);
    } else {
      warningsByFile.delete(document.uri.fsPath);
    }
    syncAggregatedWarnings(explorer);
    return warnings;
  };

  const scanWorkspaceAntiCheat = async (explorer: GoalViewProvider): Promise<number> => {
    const settings = readExtensionSettings();
    antiCheatCollection.clear();
    warningsByFile.clear();

    if (!settings.warnUnproved) {
      explorer.notifyCheatScanUpdated([]);
      return 0;
    }

    const uris = await vscode.workspace.findFiles(
      '**/*.{rt,antt,bazel,bzl}',
      '**/{node_modules,.git,bazel-*,dist}/**',
      500,
    );
    const buildUris = await vscode.workspace.findFiles(
      '**/BUILD',
      '**/{node_modules,.git,bazel-*,dist}/**',
      200,
    );

    const seen = new Set<string>();
    const allUris = [...uris, ...buildUris].filter((u) => {
      if (seen.has(u.fsPath)) {
        return false;
      }
      seen.add(u.fsPath);
      return true;
    });

    const controller = getAntiCheatController();
    let total = 0;
    for (const uri of allUris) {
      try {
        const doc = await vscode.workspace.openTextDocument(uri);
        const warnings = controller.scanDocument(doc);
        if (warnings.length > 0) {
          warningsByFile.set(uri.fsPath, warnings);
          total += warnings.length;
        }
      } catch {
        // Skip unreadable files gracefully.
      }
    }
    syncAggregatedWarnings(explorer);
    return total;
  };

  const revealSourceLocation = async (location: SourceLocation): Promise<void> => {
    const root = getWorkspaceRoot(vscode.window.activeTextEditor?.document.uri);
    if (!root) {
      return;
    }
    const resolved = resolveWorkspaceFilePath(root, location.filePath);
    if (!resolved) {
      void vscode.window.showWarningMessage(
        `Cannot open path outside workspace: ${location.filePath}`,
      );
      return;
    }
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(resolved));
      const editor = await vscode.window.showTextDocument(doc, { preview: true });
      const lineIdx = Math.max(0, location.line - 1);
      const colIdx = Math.max(0, (location.column ?? 1) - 1);
      const pos = new vscode.Position(lineIdx, colIdx);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void vscode.window.showErrorMessage(`Failed to open ${location.filePath}: ${msg}`);
    }
  };

  const executeProofCheck = async (
    action: BazelAction,
    opts: { readonly target?: string; readonly onlyPrefix?: string } = {},
  ): Promise<void> => {
    const activeUri = vscode.window.activeTextEditor?.document.uri;
    const workspaceRoot = getWorkspaceRoot(activeUri);
    if (!workspaceRoot) {
      void vscode.window.showErrorMessage(
        'Open a Rattle workspace folder before running a proof check.',
      );
      return;
    }

    const settings = readExtensionSettings();
    let target = opts.target?.trim() || settings.target.trim();
    if (target.length === 0) {
      target = discoverBazelTarget(workspaceRoot, activeUri?.fsPath, action) ?? '';
    }
    if (target.length === 0) {
      const prompted = await vscode.window.showInputBox({
        prompt:
          action === 'run'
            ? 'Enter Bazel .dev target label (e.g. //my_crate:my_crate.dev)'
            : 'Enter Bazel build target label (e.g. //my_crate:my_crate)',
        placeHolder: action === 'run' ? '//example:example.dev' : '//example:example',
      });
      if (!prompted) {
        return;
      }
      target = prompted.trim();
    }

    const built = buildRunnerConfigFromSettings(settings, {
      workspaceRoot,
      target,
      action,
      ...(opts.onlyPrefix !== undefined ? { onlyPrefix: opts.onlyPrefix } : {}),
    });

    if (!built.ok) {
      void vscode.window.showErrorMessage(
        `Invalid Rattle runner configuration: ${built.errors.join(' ')}`,
      );
      return;
    }

    const runPreviewId = `run-${Date.now().toString(36)}`;
    outputChannel.clear();
    outputChannel.appendLine(
      `[rattle] Starting bazel ${action} ${built.config.target}` +
        (built.config.onlyPrefix ? ` --only ${built.config.onlyPrefix}` : '') +
        ` (${built.config.mode})`,
    );
    goalViewProvider.notifyRunStarted(
      runPreviewId,
      built.config.target,
      built.config.onlyPrefix,
    );

    const result = await runner.run(built.config, {
      action,
      onStdout: (chunk) => outputChannel.append(chunk),
      onStderr: (chunk) => outputChannel.append(chunk),
    });

    proofDiagnosticsCollection.clear();
    proofDiagnostics.publishProofRun(result, (relPath) => {
      return resolveWorkspaceFilePath(workspaceRoot, relPath) ?? relPath;
    });
    goalViewProvider.notifyRunCompleted(result);

    if (result.status === 'passed') {
      const hasIntegrityCaveats =
        result.axioms.length > 0 || result.cheatWarnings.length > 0;
      void vscode.window.showInformationMessage(
        result.isTrial
          ? `Rattle trial passed (${built.config.target}). Run full bazel build for verdict.`
          : hasIntegrityCaveats
            ? `Bazel build succeeded (${built.config.target}) with ${result.axioms.length} axiom(s) / ${result.cheatWarnings.length} integrity warning(s). Review Proof Explorer before treating as verified.`
            : `Bazel build succeeded (${built.config.target}) with 0 reported errors or open goals. Confirm BUILD.bazel proof settings and verdict outputs.`,
      );
    } else if (result.status === 'open-goals') {
      void vscode.window.showWarningMessage(
        `Rattle found ${result.openGoals.length} open proof goal(s) in ${built.config.target}.`,
      );
    } else if (result.status === 'error' || result.status === 'timeout') {
      outputChannel.show(true);
      void vscode.window.showErrorMessage(
        `Rattle proof check finished with status "${result.status}". See Output > Rattle Proof Runner.`,
      );
    }
  };

  const goalViewProvider = new GoalViewProvider({
    onRunCheck: async (req) => {
      await executeProofCheck('run', req);
    },
    onCancelRun: () => {
      runner.cancel();
    },
    onRevealLocation: revealSourceLocation,
    onCopySkeleton: async (_goalId, skeleton) => {
      await vscode.env.clipboard.writeText(skeleton);
      void vscode.window.showInformationMessage('Copied AnTT goal proof template to clipboard.');
    },
  });

  // 1. Language providers (DocumentSymbol outline & backslash Unicode completion)
  const unicodeProvider = createUnicodeCompletionProvider();
  context.subscriptions.push(
    outputChannel,
    antiCheatCollection,
    proofDiagnosticsCollection,
    { dispose: () => runner.dispose() },
    vscode.languages.registerDocumentSymbolProvider(
      { language: RATTLE_LANGUAGE_ID },
      createOutlineProvider(RATTLE_LANGUAGE_ID),
    ),
    vscode.languages.registerDocumentSymbolProvider(
      { language: ANTT_LANGUAGE_ID },
      createOutlineProvider(ANTT_LANGUAGE_ID),
    ),
    vscode.languages.registerCompletionItemProvider(
      [{ language: RATTLE_LANGUAGE_ID }, { language: ANTT_LANGUAGE_ID }],
      unicodeProvider,
      '\\',
    ),
    vscode.window.registerWebviewViewProvider(PROOF_EXPLORER_VIEW_ID, goalViewProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  // 2. Commands
  context.subscriptions.push(
    vscode.commands.registerCommand('rattle.runDev', async () => {
      await executeProofCheck('run');
    }),
    vscode.commands.registerCommand('rattle.runBuild', async () => {
      await executeProofCheck('build');
    }),
    vscode.commands.registerCommand('rattle.runOnlyFunction', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== RATTLE_LANGUAGE_ID) {
        void vscode.window.showWarningMessage(
          'Place the cursor inside a Rattle (.rt) function to run --only.',
        );
        return;
      }
      const fnName = resolveFunctionAtCursor(
        editor.document.getText(),
        editor.selection.active.line,
      );
      if (!fnName) {
        void vscode.window.showWarningMessage(
          'Could not detect an enclosing Rattle function at the cursor position.',
        );
        return;
      }
      await executeProofCheck('run', { onlyPrefix: fnName });
    }),
    vscode.commands.registerCommand('rattle.copyGoal', async () => {
      const goals: readonly OpenGoal[] = goalViewProvider.getState().lastResult?.openGoals ?? [];
      if (goals.length === 0) {
        void vscode.window.showInformationMessage(
          'No open proof goals available. Run a Rattle .dev check first.',
        );
        return;
      }
      let selected: OpenGoal | undefined = goals[0];
      if (goals.length > 1) {
        const picked = await vscode.window.showQuickPick(
          goals.map((g) => ({
            label: `${g.functionName} :: ${g.name}`,
            description: g.status,
            detail: `⊢ ${g.target}`,
            goal: g,
          })),
          { placeHolder: 'Select an open goal to copy as an AnTT proof template' },
        );
        selected = picked?.goal;
      }
      if (!selected) {
        return;
      }
      const template = formatGoalCopyTemplate(selected);
      await vscode.env.clipboard.writeText(template);
      void vscode.window.showInformationMessage(
        `Copied AnTT template for ${selected.functionName}:${selected.name}.`,
      );
    }),
    vscode.commands.registerCommand('rattle.cancelRun', () => {
      if (runner.cancel()) {
        void vscode.window.showInformationMessage('Cancelled active Rattle proof check.');
      }
    }),
    vscode.commands.registerCommand('rattle.scanCheatWarnings', async () => {
      const count = await scanWorkspaceAntiCheat(goalViewProvider);
      void vscode.window.showInformationMessage(
        count === 0
          ? 'Rattle proof integrity scan found 0 anti-cheat warnings.'
          : `Rattle proof integrity scan found ${count} warning(s). Check Problems & Proof Explorer.`,
      );
    }),
  );

  // 3. Static anti-cheat document lifecycle listeners
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => {
      scanDocumentIfEnabled(doc, goalViewProvider);
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      scanDocumentIfEnabled(doc, goalViewProvider);
    }),
    vscode.workspace.onDidChangeTextDocument((event) => {
      scanDocumentIfEnabled(event.document, goalViewProvider);
    }),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      antiCheatCollection.delete(doc.uri);
      warningsByFile.delete(doc.uri.fsPath);
      syncAggregatedWarnings(goalViewProvider);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration('rattle.warnUnproved') ||
        event.affectsConfiguration('rattle.allowedAxioms')
      ) {
        for (const doc of vscode.workspace.textDocuments) {
          scanDocumentIfEnabled(doc, goalViewProvider);
        }
      }
    }),
  );

  // Initial pass over already-open documents
  for (const doc of vscode.workspace.textDocuments) {
    scanDocumentIfEnabled(doc, goalViewProvider);
  }
}

export function deactivate(): void {
  activeRunner?.dispose();
  activeRunner = undefined;
}
