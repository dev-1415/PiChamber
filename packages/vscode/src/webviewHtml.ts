// Assembly of the webview document.
//
// The webview bundles the PiChamber UI with Vite (dist/webview). This module
// turns the built index.html into the document the extension serves:
//   - `/assets/...` references become URIs the webview may load,
//   - a Content-Security-Policy meta allows the bundled scripts plus the
//     loopback proxy the UI talks to (HTTP, SSE, and WebSocket),
//   - a bootstrap script injects the same `window.__PICHAMBER_*` globals the
//     web surface reads, so the UI boots against the proxy origin.
//
// Everything here is pure string work; the vscode-dependent wrapper lives in
// chatViewProvider.ts and passes the URI conversion in.
import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface WebviewHtmlInput {
  /** Absolute path of the built webview directory (dist/webview). */
  distDir: string;
  /** Origin of the loopback proxy, e.g. `http://127.0.0.1:52311`. */
  proxyOrigin: string;
  /** `webview.cspSource` — the URI origin the webview may load resources from. */
  cspSource: string;
  /** Convert an asset path relative to distDir into a loadable URI string. */
  assetUri: (relativeAssetPath: string) => string;
  /**
   * First VS Code workspace folder. When present, the UI boots in it like the
   * OpenChamber extension does (workspace = home folder for sessions).
   */
  workspaceRoot?: string;
  /** VS Code theme variant ('light'/'dark') for first-paint theme sync. */
  themeVariant?: string;
  /**
   * The full workspace set, injected as `window.__PICHAMBER_VSCODE__`. Its
   * presence marks the VS Code runtime for the UI's chrome adaptations
   * (packages/ui/src/lib/vscodeBootstrap.ts).
   */
  vscodeWorkspace?: { folder?: string | null; folders?: string[] };
  /** Which surface this webview hosts; only the settings panel sets it. */
  panelType?: 'chat' | 'settings';
}

/**
 * CSP for the bundled UI. `connect-src` intentionally covers only loopback:
 * every server interaction rides the extension's proxy, so the webview never
 * needs a direct origin allowlist entry for the server itself. `'unsafe-eval'`
 * and `'unsafe-inline'` for scripts match the OpenChamber extension's
 * webview policy: the page only ever loads this bundle plus the injected
 * bootstrap/error scripts, and the UI stack (Shiki/WASM, dynamic imports) is
 * reliable with eval enabled.
 */
export const buildCsp = (cspSource: string): string => [
  "default-src 'none'",
  'base-uri \'none\'',
  `script-src ${cspSource} 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'`,
  `style-src ${cspSource} 'unsafe-inline'`,
  `img-src ${cspSource} data: blob: http://127.0.0.1:* https:`,
  `font-src ${cspSource} data: https://cdn.jsdelivr.net`,
  `connect-src ${cspSource} http://127.0.0.1:* ws://127.0.0.1:* data: blob:`,
  `worker-src ${cspSource} blob:`,
  'media-src blob: data:',
].join('; ');

/**
 * Bootstrap globals the UI entry reads before mounting (see webview/main.tsx).
 *
 * With a workspace root, the bootstrap also seeds the UI's `lastDirectory`
 * storage key BEFORE any bundle module evaluates: useDirectoryStore reads it
 * at module scope, so anything later (even the webview entry itself) is too
 * late. The directory store treats the server's own `lastDirectory` setting
 * as a confirmation of this boot value, never as a replacement — matching the
 * OpenChamber extension, where the workspace folder is the session home.
 *
 * With a theme variant, the same first-paint logic applies to `themeMode`:
 * ThemeSystemProvider's initial preferences read it at module scope, so the
 * UI paints in the VS Code theme instead of flashing its default first.
 */
export const buildBootstrapScript = (
  proxyOrigin: string,
  workspaceRoot?: string,
  themeVariant?: string,
  vscodeWorkspace?: { folder?: string | null; folders?: string[] },
  panelType?: 'chat' | 'settings',
): string => {
  const apiBase = JSON.stringify(proxyOrigin);
  const workspaceSeed = workspaceRoot
    ? `try{window.localStorage.setItem('lastDirectory',${JSON.stringify(workspaceRoot)});}catch(_seedError){}`
    : '';
  // The VS Code runtime marker the UI's chrome gates read (see
  // packages/ui/src/lib/vscodeBootstrap.ts). Always injected: the chrome
  // adaptations apply even without a workspace folder; only the composer
  // target row stays visible in that case. `panelType` distinguishes the
  // chat webview from the settings editor tab.
  const vscodeConfig = vscodeWorkspace || panelType
    ? `try{window.__PICHAMBER_VSCODE__=${JSON.stringify({
        workspaceFolder: vscodeWorkspace?.folder ?? undefined,
        workspaceFolders: vscodeWorkspace?.folders ?? [],
        ...(panelType ? { panelType } : {}),
      })};}catch(_vscodeError){}`
    : '';
  const themeSeed = themeVariant === 'light' || themeVariant === 'dark'
    ? `try{window.localStorage.setItem('themeMode','${themeVariant}');window.__PICHAMBER_THEME_VARIANT__='${themeVariant}';}catch(_themeError){}`
    : '';
  // The UI's VS Code adaptation layer (index.css `:root.vscode-runtime`
  // rules: VS Code placeholder colors, tighter narrow-panel collapse
  // thresholds, tool-surface sizing). The fork kept the CSS and dropped the
  // class toggle, so the extension stamps it here.
  const runtimeClass = `try{document.documentElement.classList.add('vscode-runtime');}catch(_classError){}`;
  // Chat-first sidebar behavior like the OpenChamber extension: the internal
  // session sidebar starts collapsed so the chat owns the narrow pane. A
  // once-only marker keeps the user's own toggle: the first run patches an
  // existing `ui-store` (the UI writes it with the open default on every
  // boot) or creates one, and later runs leave it alone. The seed's version
  // must match useUIStore's persist version; the store migrates older ones.
  const sidebarSeed = `(function(){try{if(window.localStorage.getItem('pichamberVscodeSidebarSeed'))return;var stored=window.localStorage.getItem('ui-store');if(stored){try{var parsed=JSON.parse(stored);if(parsed&&typeof parsed==='object'&&parsed.state&&typeof parsed.state==='object'){parsed.state.isSidebarOpen=false;window.localStorage.setItem('ui-store',JSON.stringify(parsed));}}catch(_parseError){}}else{window.localStorage.setItem('ui-store','{"state":{"isSidebarOpen":false},"version":22}');}window.localStorage.setItem('pichamberVscodeSidebarSeed','1');}catch(_uiError){}})();`;
  // One shared VS Code API handle per document: `acquireVsCodeApi()` may
  // only be called once, and both the error collector and the bundle entry
  // need the handle (the entry for the active-editor handshake and the
  // composer's file reads). The bootstrap runs first and publishes; later
  // consumers read the slot instead of acquiring again.
  const vscodeApiSeed = `try{if(typeof acquireVsCodeApi==="function"&&!window.__PICHAMBER_VSCODE_API__){window.__PICHAMBER_VSCODE_API__=acquireVsCodeApi();}}catch(_apiError){}`;
  return `<script>${vscodeApiSeed}window.__PICHAMBER_API_BASE_URL__=${apiBase};window.__PICHAMBER_LOCAL_ORIGIN__=${apiBase};window.__PICHAMBER_SURFACE__='desktop';${workspaceSeed}${themeSeed}${runtimeClass}${sidebarSeed}${vscodeConfig}</script>`;
};

/**
 * Surfaces webview-side failures (script errors, rejected promises) to the
 * extension's output channel. A dead webview is otherwise silent: the
 * sidebar just stops reacting. `acquireVsCodeApi()` may only be called once
 * per webview, so the bootstrap publishes a shared handle on
 * `window.__PICHAMBER_VSCODE_API__` (the bundle entry reads it too); the
 * collector reuses that slot and only acquires when the slot is empty, so
 * reporting degrades to console instead of fighting the entry for the API.
 */
export const buildErrorCollectorScript = (): string => `<script>
(function() {
  var api = null;
  var reported = {};
  var reportCount = 0;
  var REPORT_CAP = 50;
  function report(payload) {
    try {
      if (reportCount >= REPORT_CAP) return;
      var key = String(payload.message || '').slice(0, 400);
      if (reported[key]) return;
      reported[key] = true;
      reportCount += 1;
      if (!api) {
        api = window.__PICHAMBER_VSCODE_API__ || null;
        if (!api && typeof acquireVsCodeApi === 'function') {
          api = acquireVsCodeApi();
          try { window.__PICHAMBER_VSCODE_API__ = api; } catch (storeError) {}
        }
      }
      if (api) api.postMessage(Object.assign({ type: 'pichamber.webviewError' }, payload));
    } catch (error) {
      // Reporting must never break the page.
    }
  }
  window.addEventListener('error', function(event) {
    report({ message: String(event.message || 'error'), source: String(event.filename || ''), line: event.lineno || 0, col: event.colno || 0 });
  });
  window.addEventListener('unhandledrejection', function(event) {
    var reason = event.reason;
    report({ message: String((reason && reason.message) || reason || 'unhandled rejection'), stack: String((reason && reason.stack) || '') });
  });
  // One-shot transport probe: proves (or disproves) that the webview can
  // reach the proxy at all, independent of UI logic.
  try {
    var base = String(window.__PICHAMBER_API_BASE_URL__ || '');
    if (base) {
      fetch(base + '/health', { cache: 'no-store' }).then(function(response) {
        report({ message: 'webview-probe: /health responded ' + response.status });
      }, function(error) {
        report({ message: 'webview-probe: /health failed: ' + String((error && error.message) || error) });
      });
    }
  } catch (error) {
    // The probe must never break the page.
  }
  // The UI reports transport failures through console.warn only; without this
  // a dead fetch path is invisible outside the webview devtools.
  ['error', 'warn'].forEach(function(level) {
    var original = console[level];
    console[level] = function() {
      var args = Array.prototype.slice.call(arguments);
      try {
        var text = args.map(function(argument) {
          if (argument instanceof Error) return argument.message + (argument.stack ? '\\n' + argument.stack : '');
          if (typeof argument === 'string') return argument;
          try { return JSON.stringify(argument); } catch (error) { return String(argument); }
        }).join(' ');
        report({ message: 'console.' + level + ': ' + text });
      } catch (error) {
        // Never break the original call.
      }
      if (typeof original === 'function') original.apply(console, args);
    };
  });
})();
</script>`;

const escapeAttributeValue = (value: string): string => value.replace(/"/g, '&quot;');

/**
 * Rewrite Vite's absolute `/assets/...` (or `./assets/...`) references to the
 * provided URI converter. Only attribute values starting with the assets
 * directory are touched; the module script and stylesheet links are the
 * complete set a Vite build emits for this page.
 */
export const rewriteAssetReferences = (html: string, assetUri: (relativeAssetPath: string) => string): string =>
  html.replace(
    /((?:src|href)=")(?:\/|\.\/)?(assets\/[^"]+)"/g,
    (_match, prefix: string, relative: string) => `${prefix}${assetUri(relative)}"`,
  );

/**
 * Read the built index.html and assemble the final webview document.
 * Throws when the webview build is missing, so activation fails loudly
 * instead of serving a blank pane.
 */
export const assembleWebviewHtml = (input: WebviewHtmlInput): string => {
  const htmlPath = path.join(input.distDir, 'index.html');
  let html = readFileSync(htmlPath, 'utf-8');
  html = rewriteAssetReferences(html, input.assetUri);
  const injection = `<meta http-equiv="Content-Security-Policy" content="${escapeAttributeValue(buildCsp(input.cspSource))}">${buildBootstrapScript(input.proxyOrigin, input.workspaceRoot, input.themeVariant, input.vscodeWorkspace, input.panelType)}${buildErrorCollectorScript()}`;
  const headMatch = /<head(\s[^>]*)?>/i.exec(html);
  if (!headMatch) {
    throw new Error(`webview index.html has no <head> to inject CSP into: ${htmlPath}`);
  }
  const offset = headMatch.index + headMatch[0].length;
  html = html.slice(0, offset) + injection + html.slice(offset);
  return html;
};
