// The activity-bar webview view. Owns rendering decisions: waiting page
// while the server starts, the bundled UI once it is ready, and a retry page
// when the start failed.
import * as vscode from 'vscode';
import { assembleWebviewHtml } from './webviewHtml';
import type { ServerStatus } from './serverManager';
import { buildThemeMessage, type ThemeVariant } from './themeSync';
import type { VSCodeActiveEditorFile } from './activeEditorFileBroadcast';
import type { WorkspaceSettingsSeeder } from './workspaceSeed';

export interface ChatViewProviderOptions {
  /** Absolute path of the built webview directory (dist/webview). */
  distDir: string;
  /** Current loopback proxy origin; stable across server restarts. */
  getProxyOrigin: () => string;
  /** Idempotent server start (shared with the manager). */
  ensureServer: () => Promise<ServerStatus>;
  /** Current server status without starting anything. */
  getServerStatus: () => ServerStatus;
  /** Log sink for webview-reported failures. */
  onLog?: (message: string) => void;
  /**
   * The VS Code workspace set, read at render time. The UI boots in the
   * first folder (OpenChamber parity: the extension's workspace is the
   * session home) and receives the full set as its runtime config.
   */
  getVSCodeWorkspace?: () => { folder: string | null; folders: string[] } | null;
  /**
   * Current VS Code theme variant, read at render time for the first-paint
   * theme seed. `postThemeVariant` pushes live changes afterwards.
   */
  getThemeVariant?: () => ThemeVariant | null;
  /**
   * Seeds the server's UI settings with the workspace folder once the server
   * is ready, before the webview boots. Without it the UI discards the
   * boot directory when the server settings arrive without `lastDirectory`.
   */
  workspaceSeeder?: WorkspaceSettingsSeeder;
  /**
   * Current active-editor snapshot for the webview's mount handshake
   * (`pichamber.requestActiveEditorFile`). The wrapper refreshes the
   * broadcast first so a freshly mounted document receives the live file,
   * not a pre-mount cache.
   */
  getActiveEditorFile?: () => Promise<VSCodeActiveEditorFile | null>;
  /**
   * Reads a file from the VS Code machine for the webview's attachment flow
   * (the composer's active-editor chip): the webview has no filesystem and
   * the server may be remote, so the extension host owns the bytes.
   */
  readFileForWebview?: (path: string) => Promise<{ content?: Uint8Array; error?: string }>;
}

/** Marker present once the bundled UI document is rendered. */
const APP_HTML_MARKER = '__PICHAMBER_API_BASE_URL__';

const STATUS_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'";

const buildStatusPage = (title: string, detail: string, retry: boolean): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${STATUS_PAGE_CSP}" />
<style>
  body { margin: 0; height: 100vh; display: flex; align-items: center; justify-content: center;
    font-family: var(--vscode-font-family, system-ui, sans-serif); font-size: 13px;
    color: var(--vscode-foreground, #ccc); background: var(--vscode-sideBar-background, #1e1e1e); }
  .card { max-width: 320px; text-align: center; padding: 16px; }
  h1 { font-size: 14px; font-weight: 600; margin: 0 0 8px; }
  p { margin: 0 0 12px; line-height: 1.5; color: var(--vscode-descriptionForeground, #999);
    overflow-wrap: anywhere; }
  button { background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #fff);
    border: none; padding: 6px 14px; border-radius: 2px; cursor: pointer; font-size: 13px; }
  button:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
</style>
</head>
<body>
<div class="card">
  <h1>${title}</h1>
  <p>${detail}</p>
  ${retry ? '<button id="pichamber-retry">Try again</button>' : ''}
</div>
${retry ? `<script>
  const vscodeApi = acquireVsCodeApi();
  document.getElementById('pichamber-retry').addEventListener('click', () => vscodeApi.postMessage({ type: 'pichamber.retry' }));
</script>` : ''}
</body>
</html>`;

const escapeHtmlText = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export class ChatViewProvider implements vscode.WebviewViewProvider {
  static readonly viewType = 'pichamber.chatView';

  #options: ChatViewProviderOptions;

  #view: vscode.WebviewView | null = null;

  #renderToken = 0;

  #messageListener: vscode.Disposable | null = null;

  #themeVariant: ThemeVariant | null = null;

  constructor(options: ChatViewProviderOptions) {
    this.#options = options;
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.#view = view;
    view.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.file(this.#options.distDir)],
    };
    this.#messageListener?.dispose();
    this.#messageListener = view.webview.onDidReceiveMessage((message: {
      type?: string;
      message?: string;
      source?: string;
      line?: number;
      stack?: string;
      requestId?: string;
      path?: string;
    }) => {
      if (message?.type === 'pichamber.retry') {
        void this.render();
        return;
      }
      if (message?.type === 'pichamber.webviewError') {
        // The injected collector surfaced a webview-side failure; a silent
        // sidebar is undiagnosable without it.
        const where = message.source ? ` (${message.source}:${message.line ?? 0})` : '';
        this.#options.onLog?.(`[webview] ${message.message ?? 'error'}${where}${message.stack ? `\n${message.stack}` : ''}`);
        return;
      }
      if (message?.type === 'pichamber.requestActiveEditorFile') {
        // Mount handshake: the freshly loaded bundle had no listener when
        // earlier editor broadcasts fired, so it asks for the current file.
        void this.#options.getActiveEditorFile?.().then((file) => {
          this.postToWebview({
            type: 'pichamber.command',
            command: 'activeEditorFile',
            payload: file ?? null,
          });
        });
        return;
      }
      if (message?.type === 'pichamber.readFile') {
        void this.#handleFileReadRequest(message.requestId, message.path);
      }
    });
    void this.render();
  }

  /**
   * Re-render the view against the current server state, starting the server
   * when needed. Stale renders are discarded by a token so overlapping calls
   * (config change + retry click) cannot interleave HTML writes.
   *
   * `force` reloads even when the bundled UI is already rendered (restarts);
   * without it, a ready view that already shows the app is left untouched so
   * status-driven renders never reload live sessions.
   */
  async render(options: { force?: boolean } = {}): Promise<void> {
    const view = this.#view;
    if (!view) return;
    const token = ++this.#renderToken;
    const current = this.#options.getServerStatus();
    if (!options.force
      && current.state === 'ready'
      && view.webview.html.includes(APP_HTML_MARKER)) {
      return;
    }
    view.webview.html = buildStatusPage('PiChamber', 'Starting the PiChamber server…', false);

    const status = await this.#options.ensureServer();

    // Seed the workspace folder into the server settings before the webview
    // boots: the UI's settings listener discards an unconfirmed boot
    // directory when the server settings arrive without `lastDirectory`.
    const vscodeWorkspace = this.#options.getVSCodeWorkspace?.() ?? null;
    const workspaceRoot = vscodeWorkspace?.folder ?? null;
    if (status.state === 'ready' && this.#options.workspaceSeeder) {
      if (workspaceRoot) {
        const seeded = await this.#options.workspaceSeeder.seedIfNeeded({
          proxyOrigin: this.#options.getProxyOrigin(),
          workspaceRoot,
          serverUrl: status.url,
        });
        this.#options.onLog?.(`[view] workspace seed for ${workspaceRoot}: ${seeded ? 'ok' : 'FAILED'}`);
      } else {
        this.#options.onLog?.('[view] no VS Code workspace folder open; the UI starts without a folder');
      }
      // The seed is a network await: re-check staleness before writing HTML.
      if (token !== this.#renderToken || this.#view !== view) return;
    }

    if (token !== this.#renderToken || this.#view !== view) return;

    if (status.state === 'ready') {
      const distDir = this.#options.distDir;
      try {
        view.webview.html = assembleWebviewHtml({
          distDir,
          proxyOrigin: this.#options.getProxyOrigin(),
          cspSource: view.webview.cspSource,
          workspaceRoot: workspaceRoot ?? undefined,
          themeVariant: this.#options.getThemeVariant?.() ?? this.#themeVariant ?? undefined,
          vscodeWorkspace: vscodeWorkspace ?? undefined,
          assetUri: (relative) =>
            view.webview.asWebviewUri(vscode.Uri.joinPath(vscode.Uri.file(distDir), relative)).toString(),
        });
      } catch (error) {
        // A missing or corrupt webview build must not leave the pane blank
        // or reject the render promise; show the reason with a retry.
        view.webview.html = buildStatusPage(
          'PiChamber webview build missing',
          `${escapeHtmlText(error instanceof Error ? error.message : String(error))} Run "bun run vscode:build" in packages/vscode.`,
          true,
        );
      }
      return;
    }

    const detail = status.error
      ? escapeHtmlText(status.error)
      : 'The server is not running.';
    view.webview.html = buildStatusPage(
      status.state === 'failed' ? 'PiChamber server failed to start' : 'PiChamber',
      `${detail} Check the "PiChamber Server" output channel for logs.`,
      true,
    );
  }

  /**
   * Render the stopped page without starting anything: the explicit stop
   * command must stay stopped until the user acts.
   */
  renderStopped(): void {
    const view = this.#view;
    if (!view) return;
    // Invalidate any render in flight so a late ensureServer cannot overwrite
    // the stopped page.
    this.#renderToken += 1;
    const status = this.#options.getServerStatus();
    if (status.state === 'ready') {
      void this.render({ force: true });
      return;
    }
    view.webview.html = buildStatusPage(
      'PiChamber',
      'The server is stopped. Use "PiChamber: Start Server", or press Try again.',
      true,
    );
  }

  /**
   * Status-driven re-render: when the server reaches ready (for example after
   * a start begun elsewhere), replace the waiting page. `failed` is skipped
   * because the render flow that started the server already reports it, and
   * re-rendering on failure would retry in a loop.
   */
  handleServerStatusChange(status: ServerStatus): void {
    if (status.state === 'ready') {
      void this.render();
    }
  }

  /**
   * Serves the webview's active-editor chip file read: validate the request,
   * read through the injected host function, and answer with base64 content
   * (the webview bridge decodes it) or the read error. Responses are keyed
   * by the request id; a missing/invalid request is silently dropped.
   */
  async #handleFileReadRequest(requestId: unknown, path: unknown): Promise<void> {
    if (typeof requestId !== 'string' || requestId === '') return;
    if (typeof path !== 'string' || path.trim() === '') return;
    const read = this.#options.readFileForWebview;
    if (!read) return;
    const result = await read(path);
    if (result.content !== undefined) {
      this.postToWebview({
        type: 'pichamber.fileContent',
        requestId,
        contentBase64: Buffer.from(result.content).toString('base64'),
      });
      return;
    }
    this.postToWebview({
      type: 'pichamber.fileContent',
      requestId,
      error: result.error ?? 'The file could not be read.',
    });
  }

  /**
   * Push a VS Code theme variant to the loaded UI. The webview entry applies
   * it through the theme system's own storage-sync hook (localStorage
   * `themeMode` + a synthetic `storage` event). With no view yet, the variant
   * is remembered and the next render seeds it into the bootstrap instead.
   */
  postThemeVariant(variant: ThemeVariant): void {
    this.#themeVariant = variant;
    this.#view?.webview.postMessage(buildThemeMessage(variant));
  }

  /** Post an arbitrary message to the loaded UI (no-op without a view). */
  postToWebview(message: { type: string; [key: string]: unknown }): void {
    this.#view?.webview.postMessage(message);
  }

  dispose(): void {
    this.#messageListener?.dispose();
    this.#messageListener = null;
    this.#view = null;
  }
}
