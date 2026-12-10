// PiChamber VS Code extension entry.
//
// Activation wires the pieces together:
//   - PiChamberServerManager: discovers and spawns (or attaches to) the
//     PiChamber server, and owns the loopback proxy the webview talks to.
//   - ChatViewProvider: the activity-bar webview hosting the bundled UI.
//   - ActiveEditorFileBroadcast: pushes the active editor file (path +
//     selection) to the webview for the composer's suggestion chip, and
//     serves the chip's whole-file reads from the editor machine.
//   - PiChamberStatusBar: lifecycle mirror in the status bar.
//   - Commands: open sidebar, start/stop/restart server, show logs.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ChatViewProvider } from './chatViewProvider';
import { onConfigChanged, readConfig } from './config';
import { PiChamberServerManager, type ManagerConfig } from './serverManager';
import { PiChamberStatusBar } from './statusBar';
import { SettingsPanelManager } from './settingsPanel';
import { variantFromColorThemeKind, type ThemeVariant } from './themeSync';
import {
  ActiveEditorFileBroadcast,
  readVSCodeFileForAttachment,
  type ActiveEditorFileBroadcastSurface,
} from './activeEditorFileBroadcast';
import { createWorkspaceSettingsSeeder } from './workspaceSeed';

const WEBVIEW_DIST_SEGMENT = path.join('dist', 'webview');

export const activate = (context: vscode.ExtensionContext): void => {
  const outputChannel = vscode.window.createOutputChannel('PiChamber Server');
  context.subscriptions.push(outputChannel);
  const onLog = (message: string): void =>
    outputChannel.appendLine(`[${new Date().toISOString()}] ${message}`);

  const readManagerConfig = (): ManagerConfig => {
    const config = readConfig();
    return {
      serverUrl: config.serverUrl,
      serverPath: config.serverPath,
      runtimePath: config.runtimePath,
      port: config.port,
      uiPassword: config.uiPassword,
      workspaceRoots: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
    };
  };

  const statusBar = new PiChamberStatusBar();
  const manager = new PiChamberServerManager({
    getConfig: readManagerConfig,
    onLog,
    onStatusChange: (status) => statusBar.update(status),
    vscodeNodeCommand: process.execPath,
    extensionPath: context.extensionPath,
  });

  const readThemeVariant = (): ThemeVariant | null => {
    if (!readConfig().themeSync) return null;
    return variantFromColorThemeKind(vscode.window.activeColorTheme.kind, vscode.ColorThemeKind);
  };

  const readVSCodeWorkspace = (): { folder: string | null; folders: string[] } => {
    const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
    return { folder: folders[0] ?? null, folders };
  };

  // --- Active editor file (OpenChamber parity) ------------------------------
  // The composer's suggestion chip needs the editor's active file. The
  // broadcast module is vscode-free; these surfaces map the real APIs onto
  // its structural shapes.
  const toEditorLike = (editor: vscode.TextEditor | undefined) => {
    if (!editor) return undefined;
    return {
      document: {
        uri: {
          scheme: editor.document.uri.scheme,
          fsPath: editor.document.uri.fsPath,
        },
      },
      selection: {
        isEmpty: editor.selection.isEmpty,
        start: { line: editor.selection.start.line },
        end: { line: editor.selection.end.line },
      },
      getSelectionText: (): string => editor.document.getText(editor.selection),
    };
  };

  const statFileSize = async (fsPath: string): Promise<number | null> => {
    try {
      const stat = await vscode.workspace.fs.stat(vscode.Uri.file(fsPath));
      return stat.size;
    } catch {
      return null;
    }
  };

  const broadcastSurface: ActiveEditorFileBroadcastSurface = {
    onDidChangeActiveTextEditor: (listener) =>
      vscode.window.onDidChangeActiveTextEditor(() => listener()),
    onDidChangeTextEditorSelection: (listener) =>
      vscode.window.onDidChangeTextEditorSelection(() => listener()),
    getActiveTextEditor: () => toEditorLike(vscode.window.activeTextEditor),
    statFileSize,
    relativePath: (fsPath) => vscode.workspace.asRelativePath(vscode.Uri.file(fsPath), false),
  };

  // The provider and the broadcast reference each other (the provider answers
  // the webview's mount handshake through the broadcast; the broadcast posts
  // through the provider). The holder breaks the construction cycle.
  let activeEditorFiles: ActiveEditorFileBroadcast | null = null;

  const provider = new ChatViewProvider({
    distDir: path.join(context.extensionPath, WEBVIEW_DIST_SEGMENT),
    getProxyOrigin: () => manager.getProxyOrigin(),
    ensureServer: () => manager.ensureStarted(),
    getServerStatus: () => manager.getStatus(),
    onLog,
    getVSCodeWorkspace: readVSCodeWorkspace,
    getThemeVariant: readThemeVariant,
    workspaceSeeder: createWorkspaceSettingsSeeder(fetch, onLog),
    getActiveEditorFile: async () => (activeEditorFiles ? activeEditorFiles.refresh() : null),
    readFileForWebview: (filePath) =>
      readVSCodeFileForAttachment({
        statFileSize,
        readFileBytes: async (fsPath) => {
          try {
            return await vscode.workspace.fs.readFile(vscode.Uri.file(fsPath));
          } catch {
            return null;
          }
        },
      }, filePath),
  });

  activeEditorFiles = new ActiveEditorFileBroadcast(broadcastSurface, (file) => {
    provider.postToWebview({
      type: 'pichamber.command',
      command: 'activeEditorFile',
      payload: file,
    });
  });
  context.subscriptions.push(activeEditorFiles);

  // OpenChamber parity: settings open as their own editor-area tab.
  const settingsPanel = new SettingsPanelManager({
    extensionPath: context.extensionPath,
    getProxyOrigin: () => manager.getProxyOrigin(),
    getVSCodeWorkspace: readVSCodeWorkspace,
    getThemeVariant: readThemeVariant,
    onLog,
    onSettingsChanged: () => {
      onLog('[settings] forwarded settingsChanged to the chat webview');
      provider.postToWebview({ type: 'pichamber.command', command: 'settingsChanged' });
    },
  });

  // OpenChamber parity: the workspace folder is the session home. When the
  // folder set changes, reload the UI so it boots in the new workspace.
  context.subscriptions.push(vscode.workspace.onDidChangeWorkspaceFolders(() => {
    void provider.render({ force: true });
  }));

  // Theme sync: follow VS Code's color theme like the OpenChamber extension.
  context.subscriptions.push(vscode.window.onDidChangeActiveColorTheme(() => {
    const variant = readThemeVariant();
    if (variant) provider.postThemeVariant(variant);
  }));

  // When the server becomes ready outside a render's own await (for example
  // the auto-start on activation), swap the waiting page for the UI.
  context.subscriptions.push(new vscode.Disposable(
    manager.onStatusChange((status) => provider.handleServerStatusChange(status)),
  ));

  const notifyFailedStart = (state: { state: string; error: string }): void => {
    if (state.state !== 'failed') return;
    void vscode.window
      .showErrorMessage('PiChamber server failed to start.', 'Show Logs')
      .then((choice) => {
        if (choice === 'Show Logs') outputChannel.show(true);
      });
  };

  context.subscriptions.push(
    // retainContextWhenHidden keeps the webview (and its live sessions,
    // terminals, and streams) alive while the sidebar is hidden.
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    statusBar,
    provider,
    onConfigChanged(() => {
      void (async () => {
        await manager.applyConfig();
        await provider.render();
      })();
    }),
    new vscode.Disposable(() => {
      settingsPanel.dispose();
      void manager.dispose();
    }),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('pichamber.openSidebar', () =>
      vscode.commands.executeCommand(`${ChatViewProvider.viewType}.focus`)),
    vscode.commands.registerCommand('pichamber.startServer', async () => {
      const status = await manager.ensureStarted();
      notifyFailedStart(status);
      await provider.render();
    }),
    vscode.commands.registerCommand('pichamber.stopServer', async () => {
      await manager.stop();
      // Stay stopped: render the stopped page instead of re-ensuring.
      provider.renderStopped();
    }),
    vscode.commands.registerCommand('pichamber.restartServer', async () => {
      await manager.restart();
      await provider.render({ force: true });
    }),
    vscode.commands.registerCommand('pichamber.showLogs', () => outputChannel.show(true)),
    // OpenChamber parity: the settings surface opens as an editor-area tab
    // (WebviewPanel), not inside the chat webview. The server must be up for
    // the panel's settings data; start it first when needed.
    vscode.commands.registerCommand('pichamber.openSettings', async () => {
      const status = await manager.ensureStarted();
      if (status.state !== 'ready') {
        const choice = await vscode.window.showErrorMessage(
          'PiChamber settings need the server, and it failed to start.',
          'Show Logs',
        );
        if (choice === 'Show Logs') outputChannel.show(true);
        return;
      }
      settingsPanel.open();
    }),
    // OpenChamber parity: the titlebar "Run on several models" button (beside
    // settings) forwards into the chat webview, which opens the launch dialog.
    vscode.commands.registerCommand('pichamber.runOnSeveralModels', () => {
      provider.postToWebview({ type: 'pichamber.command', command: 'runOnSeveralModels' });
    }),
  );

  if (readConfig().autoStart) {
    void manager.ensureStarted().then(notifyFailedStart);
  }
};

export const deactivate = (): void => {
  // Disposal is subscription-driven; the manager kills the server tree.
};
