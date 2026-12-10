// The settings editor tab.
//
// OpenChamber parity: settings open as a separate tab in the IDE's editor
// area (a plain WebviewPanel in ViewColumn.One), not inside the chat
// webview. The panel hosts the same bundled UI with
// `__PICHAMBER_VSCODE__.panelType === 'settings'`, which mounts the
// standalone settings entry (packages/ui/src/apps/renderVSCodeSettingsPanel).
// It reuses the chat webview's proxy origin, so the settings surface talks
// to the same managed server with the same bootstrap.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { assembleWebviewHtml } from './webviewHtml';
import type { ThemeVariant } from './themeSync';

export interface SettingsPanelOptions {
  /** Extension install path; the bundled webview lives under dist/webview. */
  extensionPath: string;
  /** Loopback proxy origin of the running server. */
  getProxyOrigin: () => string;
  getVSCodeWorkspace: () => { folder: string | null; folders: string[] } | null;
  getThemeVariant: () => ThemeVariant | null;
  onLog?: (message: string) => void;
  /** The panel saved shared settings; notify the other webviews. */
  onSettingsChanged?: () => void;
}

const PANEL_VIEW_TYPE = 'pichamber.settings';

export class SettingsPanelManager {
  #options: SettingsPanelOptions;

  #panel: vscode.WebviewPanel | null = null;

  constructor(options: SettingsPanelOptions) {
    this.#options = options;
  }

  get isOpen(): boolean {
    return this.#panel !== null;
  }

  /** Open (or reveal) the settings tab in the editor area. */
  open(): void {
    if (this.#panel) {
      this.#panel.reveal(vscode.ViewColumn.One);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      PANEL_VIEW_TYPE,
      'Settings',
      vscode.ViewColumn.One,
      { retainContextWhenHidden: true },
    );
    this.#panel = panel;
    panel.onDidDispose(() => {
      if (this.#panel === panel) this.#panel = null;
    });
    panel.webview.onDidReceiveMessage?.((message: { type?: string; command?: string }) => {
      if (message?.type !== 'pichamber.command') return;
      // The settings panel is its own webview: a saved setting must reach the
      // chat webview immediately instead of waiting for its next poll.
      if (message.command === 'settingsChanged') {
        this.#options.onLog?.('[settings] panel reported a save; relaying to the chat webview');
        this.#options.onSettingsChanged?.();
      }
      if (message.command === 'closeSettingsPanel') this.close();
    });
    this.#render(panel);
    this.#options.onLog?.('[settings] opened the settings tab');
  }

  close(): void {
    this.#panel?.dispose();
  }

  dispose(): void {
    this.close();
  }

  #render(panel: vscode.WebviewPanel): void {
    const distDir = path.join(this.#options.extensionPath, 'dist', 'webview');
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.file(distDir)],
    };
    panel.webview.html = assembleWebviewHtml({
      distDir,
      proxyOrigin: this.#options.getProxyOrigin(),
      cspSource: panel.webview.cspSource,
      workspaceRoot: this.#options.getVSCodeWorkspace()?.folder ?? undefined,
      themeVariant: this.#options.getThemeVariant() ?? undefined,
      vscodeWorkspace: this.#options.getVSCodeWorkspace() ?? undefined,
      panelType: 'settings',
      assetUri: (relative) =>
        panel.webview.asWebviewUri(vscode.Uri.joinPath(vscode.Uri.file(distDir), relative)).toString(),
    });
  }
}
