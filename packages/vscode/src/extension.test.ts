// Headless activation test: a fake `vscode` module plus a fixture server CLI
// drive the real extension wiring — activate() → discovery → runtime pick →
// spawn → health → proxy → webview HTML → commands → stop. The UI bundle is
// not required: without dist/webview the provider falls back to its error
// page, and the proxy/health assertions still prove the transport chain.
import { afterAll, describe, expect, mock, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// ---- fake vscode ---------------------------------------------------------

interface FakeStatusBarItem {
  text: string;
  tooltip: string;
  command: string | undefined;
  backgroundColor: unknown;
  show(): void;
  hide(): void;
  dispose(): void;
}

interface FakeWebviewView {
  webview: {
    html: string;
    options: Record<string, unknown>;
    cspSource: string;
    asWebviewUri(uri: { toString(): string }): { toString(): string };
    onDidReceiveMessage(callback: (message: unknown) => void): { dispose(): void };
    postMessage(message: unknown): void;
    dispose(): void;
  };
  onDidDispose(callback: () => void): { dispose(): void };
  visible: boolean;
  postedMessages: unknown[];
  /** Webview→host callbacks captured from resolveWebviewView. */
  messageCallbacks: Array<(message: unknown) => void>;
}

const createdStatusItems: FakeStatusBarItem[] = [];
const registeredCommands = new Map<string, (...args: never[]) => unknown>();
const registeredProviders = new Map<string, { provider: { resolveWebviewView(view: FakeWebviewView): void; dispose?(): void }; options: unknown }>();
const outputChannels: Array<{ name: string; lines: string[]; show(): void; dispose(): void }> = [];

interface FakeWebviewPanel {
  viewType: string;
  title: string;
  viewColumn: number;
  webview: {
    html: string;
    options: Record<string, unknown>;
    cspSource: string;
    asWebviewUri(uri: { toString(): string }): { toString(): string };
  };
  onDidDispose(callback: () => void): { dispose(): void };
  reveal(column?: number, preserveFocus?: boolean): void;
  dispose(): void;
}

const createdPanels: FakeWebviewPanel[] = [];
const makeFakePanel = (viewType: string, title: string, viewColumn: number): FakeWebviewPanel => {
  const panel: FakeWebviewPanel = {
    viewType,
    title,
    viewColumn,
    webview: {
      html: '',
      options: {},
      cspSource: 'https://fake.vscode-cdn.net',
      asWebviewUri(uri: { toString(): string }): { toString(): string } {
        return { toString: () => `https://fake.vscode-cdn.net/${uri.toString().replace(/^file:\/\//, '')}` };
      },
    },
    onDidDispose(): { dispose(): void } {
      return new FakeDisposable(() => {});
    },
    reveal(): void {},
    dispose(): void {},
  };
  createdPanels.push(panel);
  return panel;
};

class FakeThemeColor {
  id: string;

  constructor(id: string) {
    this.id = id;
  }
}

class FakeDisposable {
  #call: () => void;

  constructor(call: () => void) {
    this.#call = call;
  }

  dispose(): void {
    this.#call();
  }
}

const fakeUri = (fsPath: string): { fsPath: string; scheme: string; toString(): string } => ({
  fsPath,
  scheme: 'file',
  toString: () => `file://${fsPath}`,
});

const testConfig = new Map<string, unknown>();
let fakeWorkspaceFolders: Array<{ uri: { fsPath: string } }> | undefined;
// Mirrors vscode.ColorThemeKind; tests flip the kind to simulate theme changes.
const FAKE_COLOR_THEME_KIND = { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 };
let fakeActiveColorThemeKind = FAKE_COLOR_THEME_KIND.Dark;
let colorThemeChangeListener: ((event: { kind: number }) => void) | null = null;

// Active-editor fakes (the extension's broadcast surface reads these).
interface FakeTextEditor {
  document: {
    uri: { scheme: string; fsPath: string; toString(): string };
    getText(range: unknown): string;
  };
  selection: { isEmpty: boolean; start: { line: number }; end: { line: number } };
}
let fakeActiveTextEditor: FakeTextEditor | undefined;
let activeEditorChangeListener: (() => void) | null = null;

const fakeEditorFor = (
  fsPath: string,
  selection?: { startLine: number; endLine: number; text: string },
): FakeTextEditor => ({
  document: {
    uri: fakeUri(fsPath),
    getText: () => selection?.text ?? '',
  },
  selection: selection
    ? {
      isEmpty: false,
      start: { line: selection.startLine - 1 },
      end: { line: selection.endLine - 1 },
    }
    : { isEmpty: true, start: { line: 0 }, end: { line: 0 } },
});

const fakeVscode = {
  window: {
    createOutputChannel(name: string): { name: string; appendLine(line: string): void; show(): void; dispose(): void } {
      const channel = {
        name,
        lines: [] as string[],
        appendLine(line: string): void {
          channel.lines.push(line);
        },
        show(): void {},
        dispose(): void {},
      };
      outputChannels.push(channel);
      return channel;
    },
    createStatusBarItem(): FakeStatusBarItem {
      const item: FakeStatusBarItem = {
        text: '',
        tooltip: '',
        command: undefined,
        backgroundColor: undefined,
        show(): void {},
        hide(): void {},
        dispose(): void {},
      };
      createdStatusItems.push(item);
      return item;
    },
    registerWebviewViewProvider(viewType: string, provider: never, options: unknown): FakeDisposable {
      registeredProviders.set(viewType, { provider, options });
      return new FakeDisposable(() => registeredProviders.delete(viewType));
    },
    get activeColorTheme(): { kind: number } {
      return { kind: fakeActiveColorThemeKind };
    },
    onDidChangeActiveColorTheme(callback: (event: { kind: number }) => void): FakeDisposable {
      colorThemeChangeListener = callback;
      return new FakeDisposable(() => {
        colorThemeChangeListener = null;
      });
    },
    get activeTextEditor(): FakeTextEditor | undefined {
      return fakeActiveTextEditor;
    },
    onDidChangeActiveTextEditor(callback: () => void): FakeDisposable {
      activeEditorChangeListener = callback;
      return new FakeDisposable(() => {
        activeEditorChangeListener = null;
      });
    },
    onDidChangeTextEditorSelection(): FakeDisposable {
      // Selection events are exercised by the broadcast module's own tests;
      // the wiring tests only drive the active-editor change.
      return new FakeDisposable(() => {});
    },
    createWebviewPanel(viewType: string, title: string, viewColumn: number): FakeWebviewPanel {
      return makeFakePanel(viewType, title, viewColumn);
    },
  },
  ViewColumn: { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 },
  ColorThemeKind: FAKE_COLOR_THEME_KIND,
  workspace: {
    getConfiguration(): { get(key: string, defaultValue?: unknown): unknown } {
      return {
        get(key: string, defaultValue?: unknown): unknown {
          return testConfig.has(key) ? testConfig.get(key) : defaultValue;
        },
      };
    },
    onDidChangeConfiguration(): FakeDisposable {
      return new FakeDisposable(() => {});
    },
    onDidChangeWorkspaceFolders(): FakeDisposable {
      return new FakeDisposable(() => {});
    },
    get workspaceFolders(): typeof fakeWorkspaceFolders {
      return fakeWorkspaceFolders;
    },
    asRelativePath(uri: { fsPath: string }): string {
      const folder = fakeWorkspaceFolders?.[0]?.uri.fsPath.replace(/\\/g, '/');
      const target = uri.fsPath.replace(/\\/g, '/');
      if (folder && target.startsWith(`${folder}/`)) return target.slice(folder.length + 1);
      return uri.fsPath;
    },
    fs: {
      stat(uri: { fsPath: string }): { size: number } {
        return { size: statSync(uri.fsPath).size };
      },
      readFile(uri: { fsPath: string }): Uint8Array {
        return new Uint8Array(readFileSync(uri.fsPath));
      },
    },
  },
  commands: {
    registerCommand(id: string, callback: (...args: never[]) => unknown): FakeDisposable {
      registeredCommands.set(id, callback);
      return new FakeDisposable(() => registeredCommands.delete(id));
    },
    async executeCommand(): Promise<void> {},
  },
  Disposable: FakeDisposable,
  ThemeColor: FakeThemeColor,
  StatusBarAlignment: { Left: 1, Right: 2 },
  Uri: {
    file: fakeUri,
    joinPath(base: { fsPath: string }, ...segments: string[]): unknown {
      return fakeUri(path.join(base.fsPath, ...segments));
    },
  },
  ExtensionMode: { Production: 1, Development: 2, Test: 3 },
};

mock.module('vscode', () => fakeVscode);

const extension = await import('./extension');

// ---- fixture server --------------------------------------------------------

const tempRoot = mkdtempSync(path.join(tmpdir(), 'pichamber-vscode-extension-'));
const fixturePackageDir = path.join(tempRoot, 'fixture-web');
mkdirSync(path.join(fixturePackageDir, 'bin'), { recursive: true });
writeFileSync(
  path.join(fixturePackageDir, 'bin', 'cli.js'),
  [
    '// Fixture @pi-chamber/web CLI: serves /health, accepts ui-settings PUTs,',
    '// and stays alive. PUT bodies are appended to requests.log in the cwd.',
    "const http = require('node:http');",
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    'const args = process.argv.slice(2);',
    'const getArg = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ""; };',
    'const port = Number(getArg("--port")) || 0;',
    'const server = http.createServer((req, res) => {',
    '  if (req.url.startsWith("/health")) {',
    '    res.writeHead(200, { "content-type": "application/json" });',
    '    res.end(JSON.stringify({ status: "ok", fixture: true }));',
    '    return;',
    '  }',
    '  if (req.method === "PUT" && req.url.startsWith("/api/pi/ui-settings")) {',
    '    let body = "";',
    '    req.setEncoding("utf-8");',
    '    req.on("data", (chunk) => { body += chunk; });',
    '    req.on("end", () => {',
    '      try { fs.appendFileSync(path.join(process.cwd(), "requests.log"), `PUT ${req.url} ${body}\\n`); } catch (error) {}',
    '      res.writeHead(200, { "content-type": "application/json" });',
    '      res.end(JSON.stringify({ ok: true }));',
    '    });',
    '    return;',
    '  }',
    '  res.writeHead(404); res.end("not found");',
    '});',
    'server.listen(port, "127.0.0.1", () => console.log("fixture ready " + server.address().port));',
  ].join('\n'),
);

const makeFakeView = (): FakeWebviewView => {
  const postedMessages: unknown[] = [];
  const messageCallbacks: Array<(message: unknown) => void> = [];
  return {
    webview: {
      html: '',
      options: {},
      cspSource: 'https://fake.vscode-cdn.net',
      asWebviewUri(uri: { toString(): string }): { toString(): string } {
        return { toString: () => `https://fake.vscode-cdn.net/${uri.toString().replace(/^file:\/\//, '')}` };
      },
      onDidReceiveMessage(callback: (message: unknown) => void): { dispose(): void } {
        messageCallbacks.push(callback);
        return new FakeDisposable(() => {});
      },
      postMessage(message: unknown): void {
        postedMessages.push(message);
      },
      dispose(): void {},
    },
    onDidDispose(): { dispose(): void } {
      return new FakeDisposable(() => {});
    },
    visible: true,
    postedMessages,
    messageCallbacks,
  };
};

const waitUntil = async (predicate: () => boolean, timeoutMs: number, label: string): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for ${label}`);
};

const createdContexts: Array<{ subscriptions: Array<{ dispose(): void }> }> = [];

const makeContext = () => {
  const context = {
    subscriptions: [] as Array<{ dispose(): void }>,
    extensionPath: path.resolve(__dirname, '..'),
  };
  createdContexts.push(context);
  return context;
};

const disposeContexts = async (): Promise<void> => {
  for (const context of createdContexts.splice(0)) {
    for (const subscription of context.subscriptions) {
      try {
        subscription.dispose();
      } catch {
        // Best-effort cleanup.
      }
    }
  }
  // Let killed child processes release the fixture directory (Windows keeps
  // cwd-locked directories busy for a moment).
  await new Promise((resolve) => setTimeout(resolve, 500));
};

// The provider renders the built webview shell; on a machine that never ran
// build:webview, drop in a minimal stand-in so the assembly path still runs.
const ensureWebviewDist = (): void => {
  const distIndex = path.resolve(__dirname, '..', 'dist', 'webview', 'index.html');
  if (existsSync(distIndex)) return;
  mkdirSync(path.dirname(distIndex), { recursive: true });
  writeFileSync(
    distIndex,
    '<!doctype html><html><head><script type="module" src="/assets/main.js"></script></head>'
    + '<body><div id="root"></div></body></html>',
  );
};

// ---- tests -----------------------------------------------------------------

afterAll(async () => {
  await disposeContexts();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
});

describe('extension activation', () => {
  test('spawns the managed server, serves it through the proxy, and stops on command', async () => {
    testConfig.set('serverPath', fixturePackageDir);
    testConfig.set('port', 0);
    testConfig.set('autoStart', true);

    ensureWebviewDist();
    fakeWorkspaceFolders = [{ uri: { fsPath: 'C:/ws/project' } }];
    const context = makeContext();
    extension.activate(context as never);

    // Commands and the view provider are wired.
    expect(registeredCommands.has('pichamber.openSidebar')).toBe(true);
    expect(registeredCommands.has('pichamber.startServer')).toBe(true);
    expect(registeredCommands.has('pichamber.stopServer')).toBe(true);
    expect(registeredCommands.has('pichamber.restartServer')).toBe(true);
    expect(registeredCommands.has('pichamber.showLogs')).toBe(true);
    const registration = registeredProviders.get('pichamber.chatView');
    expect(registration).toBeDefined();
    // retainContextWhenHidden keeps sessions alive across sidebar hides.
    expect((registration?.options as { webviewOptions?: { retainContextWhenHidden?: boolean } } | undefined)
      ?.webviewOptions?.retainContextWhenHidden).toBe(true);

    // The view renders against the started server.
    const view = makeFakeView();
    registration?.provider.resolveWebviewView(view as never);
    await waitUntil(
      () => view.webview.html.includes('__PICHAMBER_API_BASE_URL__') || view.webview.html.includes('failed to start'),
      30_000,
      'webview html with bootstrap config',
    );
    expect(view.webview.html).toContain('__PICHAMBER_API_BASE_URL__=');
    expect(view.webview.html).toContain("window.__PICHAMBER_SURFACE__='desktop'");
    // OpenChamber parity: the UI boots in the VS Code workspace folder.
    expect(view.webview.html).toContain(`window.localStorage.setItem('lastDirectory',"C:/ws/project")`);
    // The UI's VS Code chrome gates read the injected runtime config.
    expect(view.webview.html).toContain('window.__PICHAMBER_VSCODE__={"workspaceFolder":"C:/ws/project","workspaceFolders":["C:/ws/project"]}');
    // The workspace folder also reaches the SERVER settings (through the
    // proxy), so the UI's reconciliation confirms the boot directory
    // instead of discarding it to "Don't work in a folder".
    await waitUntil(() => {
      try {
        return existsSync(path.join(fixturePackageDir, 'requests.log'));
      } catch {
        return false;
      }
    }, 10_000, 'workspace settings seed to reach the fixture');
    const seedLog = readFileSync(path.join(fixturePackageDir, 'requests.log'), 'utf-8');
    expect(seedLog).toContain('PUT /api/pi/ui-settings');
    expect(seedLog).toContain('C:/ws/project');
    fakeWorkspaceFolders = undefined;

    // The settings command opens a dedicated editor-area tab (OpenChamber
    // parity), not a message into the chat webview.
    const panelsBefore = createdPanels.length;
    await (registeredCommands.get('pichamber.openSettings') as () => Promise<void>)();
    expect(createdPanels).toHaveLength(panelsBefore + 1);
    const settingsPanel = createdPanels.at(-1);
    expect(settingsPanel?.viewType).toBe('pichamber.settings');
    expect(settingsPanel?.title).toBe('Settings');
    expect(settingsPanel?.viewColumn).toBe(1);
    expect(settingsPanel?.webview.html).toContain('"panelType":"settings"');
    expect(settingsPanel?.webview.html).toContain('__PICHAMBER_API_BASE_URL__=');

    // The bootstrap origin is the loopback proxy, and the proxy reaches the
    // fixture server's /health.
    const proxyOrigin = /__PICHAMBER_API_BASE_URL__="([^"]+)"/.exec(view.webview.html)?.[1] ?? '';
    expect(proxyOrigin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const health = await fetch(`${proxyOrigin}/health`, { signal: AbortSignal.timeout(5_000) });
    expect(health.status).toBe(200);
    const body = await health.json() as { status: string; fixture?: boolean };
    expect(body.status).toBe('ok');
    expect(body.fixture).toBe(true);

    // The status bar reflects ready.
    const statusBar = createdStatusItems.at(-1);
    expect(statusBar?.text).toContain('$(pass-filled)');

    // Stop command kills the server and the status bar reflects it.
    await (registeredCommands.get('pichamber.stopServer') as () => Promise<void>)();
    await waitUntil(() => statusBar?.text.includes('$(debug-stop)') === true, 10_000, 'stopped status');
    // Stopping must stay stopped: no automatic restart behind the scenes.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(statusBar?.text).toContain('$(debug-stop)');
    expect(view.webview.html).toContain('The server is stopped.');
    // The proxy stays up but has no target now: it answers 503 locally
    // (or the connection is refused once disposal tears it down).
    let stoppedStatus: number | null = null;
    try {
      const response = await fetch(`${proxyOrigin}/health`, { signal: AbortSignal.timeout(3_000) });
      stoppedStatus = response.status;
    } catch {
      stoppedStatus = null;
    }
    expect(stoppedStatus === null || stoppedStatus === 503).toBe(true);

    await disposeContexts();
  }, 60_000);

  test('restart command brings a stopped server back on a fresh port', async () => {
    testConfig.set('serverPath', fixturePackageDir);
    testConfig.set('port', 0);
    testConfig.set('autoStart', false);

    ensureWebviewDist();
    const context = makeContext();
    extension.activate(context as never);

    const view = makeFakeView();
    registeredProviders.get('pichamber.chatView')?.provider.resolveWebviewView(view as never);
    await waitUntil(
      () => view.webview.html.includes('__PICHAMBER_API_BASE_URL__') || view.webview.html.includes('failed to start'),
      30_000,
      'webview html after first start',
    );
    const firstOrigin = /__PICHAMBER_API_BASE_URL__="([^"]+)"/.exec(view.webview.html)?.[1] ?? '';
    expect(firstOrigin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const firstHealth = await fetch(`${firstOrigin}/health`, { signal: AbortSignal.timeout(5_000) });
    expect(firstHealth.status).toBe(200);

    // The restart command re-renders (force) and the proxy origin is stable
    // across restarts by design.
    await (registeredCommands.get('pichamber.restartServer') as () => Promise<void>)();
    const restartedOrigin = /__PICHAMBER_API_BASE_URL__="([^"]+)"/.exec(view.webview.html)?.[1] ?? '';
    expect(restartedOrigin).toBe(firstOrigin);
    const restartedHealth = await fetch(`${restartedOrigin}/health`, { signal: AbortSignal.timeout(8_000) });
    expect(restartedHealth.status).toBe(200);

    await disposeContexts();
  }, 90_000);

  test('syncs the VS Code theme variant into the UI', async () => {
    fakeActiveColorThemeKind = FAKE_COLOR_THEME_KIND.Light;
    ensureWebviewDist();
    const context = makeContext();
    extension.activate(context as never);

    const view = makeFakeView();
    registeredProviders.get('pichamber.chatView')?.provider.resolveWebviewView(view as never);
    await waitUntil(
      () => view.webview.html.includes('__PICHAMBER_API_BASE_URL__') || view.webview.html.includes('failed to start'),
      30_000,
      'webview html',
    );
    // First paint: the bootstrap seeds the light theme mode.
    expect(view.webview.html).toContain(`window.localStorage.setItem('themeMode','light')`);

    // VS Code switches to a dark high-contrast theme.
    fakeActiveColorThemeKind = FAKE_COLOR_THEME_KIND.HighContrast;
    colorThemeChangeListener?.({ kind: FAKE_COLOR_THEME_KIND.HighContrast });
    expect(view.postedMessages).toEqual([{ type: 'pichamber.theme', variant: 'dark' }]);

    // With themeSync disabled the extension stops pushing variants.
    await disposeContexts();
    testConfig.set('themeSync', false);
    const context2 = makeContext();
    extension.activate(context2 as never);
    const view2 = makeFakeView();
    registeredProviders.get('pichamber.chatView')?.provider.resolveWebviewView(view2 as never);
    await waitUntil(
      () => view2.webview.html.includes('__PICHAMBER_API_BASE_URL__') || view2.webview.html.includes('failed to start'),
      30_000,
      'webview html (themeSync off)',
    );
    expect(view2.webview.html).not.toContain('themeMode');
    testConfig.delete('themeSync');
    fakeActiveColorThemeKind = FAKE_COLOR_THEME_KIND.Dark;

    await disposeContexts();
  }, 90_000);

  test('broadcasts the active editor file and serves the chip file reads', async () => {
    testConfig.set('serverPath', fixturePackageDir);
    testConfig.set('port', 0);
    testConfig.set('autoStart', false);

    ensureWebviewDist();
    const fixtureFile = path.join(tempRoot, 'editor-note.ts');
    writeFileSync(fixtureFile, 'export const note = 1;\n');
    const fixtureFsPath = fixtureFile.replace(/\\/g, '/');
    // The workspace folder is the fixture directory, so the broadcast's
    // relative path is the bare file name.
    fakeWorkspaceFolders = [{ uri: { fsPath: tempRoot.replace(/\\/g, '/') } }];
    fakeActiveTextEditor = fakeEditorFor(fixtureFsPath, {
      startLine: 2,
      endLine: 2,
      text: 'export const note = 1;',
    });

    const context = makeContext();
    extension.activate(context as never);

    const view = makeFakeView();
    registeredProviders.get('pichamber.chatView')?.provider.resolveWebviewView(view as never);
    await waitUntil(
      () => view.webview.html.includes('__PICHAMBER_API_BASE_URL__') || view.webview.html.includes('failed to start'),
      30_000,
      'webview html',
    );
    const sendMessage = view.messageCallbacks.at(-1);
    expect(sendMessage).toBeDefined();

    // Mount handshake: the freshly loaded bundle asks for the current file.
    sendMessage?.({ type: 'pichamber.requestActiveEditorFile' });
    await waitUntil(
      () => view.postedMessages.some((message) =>
        (message as { command?: string }).command === 'activeEditorFile'),
      10_000,
      'active editor handshake',
    );
    const handshake = view.postedMessages.find((message) =>
      (message as { command?: string }).command === 'activeEditorFile') as
      | { type: string; command: string; payload: { filePath: string; fileName: string; relativePath: string; fileSize: number | null; selection: { startLine: number; endLine: number; text: string } | null } | null }
      | undefined;
    expect(handshake?.type).toBe('pichamber.command');
    expect(handshake?.payload?.fileName).toBe('editor-note.ts');
    expect(handshake?.payload?.relativePath).toBe('editor-note.ts');
    expect(handshake?.payload?.selection).toEqual({ startLine: 2, endLine: 2, text: 'export const note = 1;' });
    expect(typeof handshake?.payload?.fileSize).toBe('number');

    // The chip's whole-file read answers with base64 content.
    sendMessage?.({ type: 'pichamber.readFile', requestId: 'read-1', path: fixtureFsPath });
    await waitUntil(
      () => view.postedMessages.some((message) =>
        (message as { type?: string }).type === 'pichamber.fileContent'),
      10_000,
      'file content response',
    );
    const content = view.postedMessages.find((message) =>
      (message as { type?: string; requestId?: string }).type === 'pichamber.fileContent'
      && (message as { requestId?: string }).requestId === 'read-1') as
      | { type: string; requestId: string; contentBase64?: string; error?: string }
      | undefined;
    expect(content?.error).toBeUndefined();
    expect(Buffer.from(content?.contentBase64 ?? '', 'base64').toString('utf-8'))
      .toBe('export const note = 1;\n');

    // A missing file answers with the read error, not a hang.
    sendMessage?.({ type: 'pichamber.readFile', requestId: 'read-2', path: `${fixtureFsPath}.gone` });
    await waitUntil(
      () => view.postedMessages.some((message) =>
        (message as { type?: string }).type === 'pichamber.fileContent'
        && (message as { requestId?: string }).requestId === 'read-2'),
      10_000,
      'missing file error',
    );
    const missing = view.postedMessages.find((message) =>
      (message as { type?: string }).type === 'pichamber.fileContent'
      && (message as { requestId?: string }).requestId === 'read-2') as
      | { error?: string }
      | undefined;
    expect(missing?.error).toBe('The file could not be read.');

    // Editor events push the new snapshot without a request.
    const commandCountBefore = view.postedMessages.filter((message) =>
      (message as { command?: string }).command === 'activeEditorFile').length;
    fakeActiveTextEditor = fakeEditorFor(fixtureFsPath);
    activeEditorChangeListener?.();
    await waitUntil(
      () => view.postedMessages.filter((message) =>
        (message as { command?: string }).command === 'activeEditorFile').length > commandCountBefore,
      10_000,
      'event-driven broadcast',
    );
    const pushed = view.postedMessages.filter((message) =>
      (message as { command?: string }).command === 'activeEditorFile').at(-1) as
      | { payload: { selection: unknown } }
      | undefined;
    expect(pushed?.payload?.selection).toBeNull();

    fakeActiveTextEditor = undefined;
    activeEditorChangeListener = null;
    fakeWorkspaceFolders = undefined;
    await disposeContexts();
  }, 60_000);
});
