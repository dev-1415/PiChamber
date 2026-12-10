// Webview HTML assembly: asset rewriting, CSP directives, bootstrap
// injection, and the failure mode when the built index.html is malformed.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  assembleWebviewHtml,
  buildBootstrapScript,
  buildCsp,
  buildErrorCollectorScript,
  rewriteAssetReferences,
} from './webviewHtml';

const tempRoot = mkdtempSync(path.join(tmpdir(), 'pichamber-vscode-html-'));
afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

const distDir = path.join(tempRoot, 'dist', 'webview');
mkdirSync(distDir, { recursive: true });

const builtIndex = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>PiChamber</title>
    <script type="module" crossorigin src="/assets/index-abc123.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-def456.css" />
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;
writeFileSync(path.join(distDir, 'index.html'), builtIndex);

describe('rewriteAssetReferences', () => {
  test('rewrites absolute and relative /assets references', () => {
    const seen: string[] = [];
    const html = rewriteAssetReferences(
      '<script src="/assets/index-abc.js"></script><link href="./assets/style-def.css" rel="stylesheet" /><img src="/favicon.svg" />',
      (relative) => {
        seen.push(relative);
        return `wrote-uri://${relative}`;
      },
    );
    expect(seen).toEqual(['assets/index-abc.js', 'assets/style-def.css']);
    expect(html).toContain('src="wrote-uri://assets/index-abc.js"');
    expect(html).toContain('href="wrote-uri://assets/style-def.css"');
    // Non-asset references stay untouched.
    expect(html).toContain('src="/favicon.svg"');
  });
});

describe('buildCsp', () => {
  test('covers the bundle, loopback connections, eval, and inline scripts', () => {
    const csp = buildCsp('https://file.vscode-cdn.net');
    expect(csp).toContain("default-src 'none'");
    // The bootstrap/error scripts are injected inline; script-src must allow
    // them or the UI never learns its API base.
    expect(csp).toContain("script-src https://file.vscode-cdn.net 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'");
    expect(csp).toContain("style-src https://file.vscode-cdn.net 'unsafe-inline'");
    expect(csp).toContain('connect-src https://file.vscode-cdn.net http://127.0.0.1:* ws://127.0.0.1:*');
    expect(csp).toContain('worker-src https://file.vscode-cdn.net blob:');
  });
});

describe('buildBootstrapScript', () => {
  test('injects the proxy origin globals the UI entry reads', () => {
    const script = buildBootstrapScript('http://127.0.0.1:52311');
    expect(script).toContain('window.__PICHAMBER_API_BASE_URL__="http://127.0.0.1:52311"');
    expect(script).toContain('window.__PICHAMBER_LOCAL_ORIGIN__="http://127.0.0.1:52311"');
    expect(script).toContain("window.__PICHAMBER_SURFACE__='desktop'");
  });

  test('seeds the workspace folder as the boot directory when provided', () => {
    // The directory store reads lastDirectory at module scope, so the seed
    // must be a raw path string in localStorage before any bundle runs.
    const script = buildBootstrapScript('http://127.0.0.1:52311', 'C:/work/repo');
    expect(script).toContain(`window.localStorage.setItem('lastDirectory',"C:/work/repo")`);
  });

  test('omits the seed when no workspace folder is open', () => {
    const script = buildBootstrapScript('http://127.0.0.1:52311');
    expect(script).not.toContain('lastDirectory');
  });

  test('seeds the theme mode for first-paint theme sync', () => {
    const light = buildBootstrapScript('http://127.0.0.1:52311', undefined, 'light');
    expect(light).toContain(`window.localStorage.setItem('themeMode','light')`);
    const dark = buildBootstrapScript('http://127.0.0.1:52311', undefined, 'dark');
    expect(dark).toContain(`window.localStorage.setItem('themeMode','dark')`);
  });

  test('omits the theme seed without a variant or for an invalid one', () => {
    expect(buildBootstrapScript('http://127.0.0.1:52311')).not.toContain('themeMode');
    expect(buildBootstrapScript('http://127.0.0.1:52311', undefined, 'system')).not.toContain('themeMode');
  });

  test('stamps the vscode-runtime adaptation class', () => {
    const script = buildBootstrapScript('http://127.0.0.1:52311');
    expect(script).toContain(`document.documentElement.classList.add('vscode-runtime')`);
  });

  test('injects the VS Code runtime config for the UI chrome gates', () => {
    const withWorkspace = buildBootstrapScript('http://127.0.0.1:52311', 'C:/ws', undefined, {
      folder: 'C:/ws',
      folders: ['C:/ws', 'C:/other'],
    });
    expect(withWorkspace).toContain('window.__PICHAMBER_VSCODE__={"workspaceFolder":"C:/ws","workspaceFolders":["C:/ws","C:/other"]}');
    // No workspace folder: the marker still marks the runtime.
    const withoutFolder = buildBootstrapScript('http://127.0.0.1:52311', undefined, undefined, {
      folder: null,
      folders: [],
    });
    expect(withoutFolder).toContain('window.__PICHAMBER_VSCODE__={"workspaceFolders":[]}');
    // Outside the extension there is no config and no marker.
    expect(buildBootstrapScript('http://127.0.0.1:52311')).not.toContain('__PICHAMBER_VSCODE__');
  });

  test('injects panelType for the settings editor tab', () => {
    const settings = buildBootstrapScript('http://127.0.0.1:52311', undefined, undefined, { folder: null, folders: [] }, 'settings');
    expect(settings).toContain('"panelType":"settings"');
    const chat = buildBootstrapScript('http://127.0.0.1:52311', 'C:/ws', undefined, { folder: 'C:/ws', folders: ['C:/ws'] });
    expect(chat).not.toContain('panelType');
  });

  test('seeds a collapsed internal sidebar once, patching existing state', () => {
    const script = buildBootstrapScript('http://127.0.0.1:52311');
    // A once-only marker keeps the user's own toggle across sessions.
    expect(script).toContain('pichamberVscodeSidebarSeed');
    // Existing ui-store (the UI writes it with the open default) gets patched.
    expect(script).toContain('parsed.state.isSidebarOpen=false');
    // Fresh storage gets a full seed at the store's persist version.
    expect(script).toContain(`window.localStorage.setItem('ui-store','{"state":{"isSidebarOpen":false},"version":22}')`);
  });

  test('publishes the single shared VS Code API handle', () => {
    const script = buildBootstrapScript('http://127.0.0.1:52311');
    // acquireVsCodeApi may only be called once per document: the bootstrap
    // (first inline script) acquires and publishes; the collector and the
    // bundle entry share the slot instead of acquiring again.
    expect(script).toContain('window.__PICHAMBER_VSCODE_API__=acquireVsCodeApi()');
    // The guard must not acquire when the slot is already published.
    expect(script).toContain('!window.__PICHAMBER_VSCODE_API__');
  });
});

describe('buildErrorCollectorScript', () => {
  test('reports window errors and rejections to the extension', () => {
    const script = buildErrorCollectorScript();
    expect(script).toContain("addEventListener('error'");
    expect(script).toContain("addEventListener('unhandledrejection'");
    expect(script).toContain("pichamber.webviewError");
    expect(script).toContain('acquireVsCodeApi');
    // The collector reuses the bootstrap's shared handle before falling
    // back to acquiring (a second acquisition throws and breaks reporting).
    expect(script).toContain('window.__PICHAMBER_VSCODE_API__');
  });

  test('captures console.warn/error so transport failures reach the logs', () => {
    const script = buildErrorCollectorScript();
    // The UI reports failed fetches through console.warn only.
    expect(script).toContain("['error', 'warn']");
    expect(script).toContain('console.' + "' + level");
  });

  test('probes the proxy origin once at load', () => {
    const script = buildErrorCollectorScript();
    expect(script).toContain('webview-probe');
    expect(script).toContain("'/health'");
  });
});

describe('assembleWebviewHtml', () => {
  const assetUri = (relative: string): string => `https://file.vscode-cdn.net/${relative}`;

  test('produces a document with CSP, bootstrap, and rewritten assets', () => {
    const html = assembleWebviewHtml({ distDir, proxyOrigin: 'http://127.0.0.1:4321', cspSource: 'https://file.vscode-cdn.net', assetUri });
    expect(html).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(html).toContain('window.__PICHAMBER_API_BASE_URL__="http://127.0.0.1:4321"');
    expect(html).not.toContain('lastDirectory');
    expect(html).toContain('src="https://file.vscode-cdn.net/assets/index-abc123.js"');
    expect(html).toContain('href="https://file.vscode-cdn.net/assets/index-def456.css"');
    // Injection lands inside <head>, before the body.
    const headEnd = html.indexOf('</head>');
    const bootstrapAt = html.indexOf('__PICHAMBER_API_BASE_URL__');
    expect(bootstrapAt).toBeGreaterThan(-1);
    expect(bootstrapAt).toBeLessThan(headEnd);
  });

  test('throws when the built index.html has no head', () => {
    const brokenDir = path.join(tempRoot, 'broken');
    mkdirSync(brokenDir, { recursive: true });
    writeFileSync(path.join(brokenDir, 'index.html'), '<html><body>no head</body></html>');
    let threw = false;
    try {
      assembleWebviewHtml({ distDir: brokenDir, proxyOrigin: 'http://x', cspSource: 'y', assetUri });
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
  });
});
