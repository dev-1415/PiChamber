// PiChamber VS Code webview entry.
//
// Mirrors packages/web/src/main.tsx minus the surfaces a webview does not
// have: no PWA/service worker, no relay restore, no mobile split. The
// extension host injects the proxy origin as the bootstrap API base (see
// src/webviewHtml.ts) before this module runs, exactly like Electron's init
// script injects its loopback/packaged values.
import { installRuntimeFetchBridge } from '@pichamber/ui/lib/runtime-fetch';
import { setRuntimeBearerToken } from '@pichamber/ui/lib/runtime-auth';
import { initializeRuntimeEndpoint } from '@pichamber/ui/lib/runtime-switch';
import { configureRuntimeUrlResolver } from '@pichamber/ui/lib/runtime-url';
import { installVSCodeHostBridge } from '@pichamber/ui/lib/vscodeHostBridge';
import {
  emitVSCodeTheme,
  startVSCodeThemeBootstrap,
  type VSCodeThemeKind,
} from './vscodeThemeBootstrap';
import { createWebAPIs } from '@web/api';
import type { RuntimeAPIs } from '@pichamber/ui/lib/api/types';
import type { VSCodeActiveEditorFile } from '@pichamber/ui/sync/input-store';

declare global {
  interface Window {
    __PICHAMBER_RUNTIME_APIS__?: RuntimeAPIs;
    __PICHAMBER_SURFACE__?: 'desktop' | 'mobile';
    __PICHAMBER_API_BASE_URL__?: string;
    __PICHAMBER_LOCAL_ORIGIN__?: string;
    __PICHAMBER_CLIENT_TOKEN__?: string;
    __PICHAMBER_RUNTIME_HEADERS__?: Record<string, string>;
    /**
     * The document's single VS Code API handle. The bootstrap script
     * acquires and publishes it (acquireVsCodeApi may only be called once
     * per webview); the error collector and this entry share the slot.
     */
    __PICHAMBER_VSCODE_API__?: VsCodeWebviewApi;
    __PICHAMBER_VSCODE__?: {
      workspaceFolder?: string;
      workspaceFolders?: string[];
      panelType?: 'chat' | 'settings';
    };
  }
}

// The VS Code webview host API (injected by the workbench). The chat surface
// uses it for the active-editor handshake and the composer chip's file reads.
interface VsCodeWebviewApi {
  postMessage(message: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeWebviewApi;

// The shared handle from the bootstrap seed, or — when the document lacks
// the seed — this module's acquisition. Never acquires twice: a second
// `acquireVsCodeApi()` throws and would kill startup.
const ensureVSCodeApi = (): VsCodeWebviewApi | null => {
  const existing = window.__PICHAMBER_VSCODE_API__;
  if (existing) return existing;
  if (typeof acquireVsCodeApi !== 'function') return null;
  try {
    const api = acquireVsCodeApi();
    window.__PICHAMBER_VSCODE_API__ = api;
    return api;
  } catch {
    // Someone else acquired first; the handshake is simply skipped.
    return null;
  }
};

// runtime-switch hydrates a previously persisted endpoint ahead of the
// injected default. The extension owns the endpoint here: a persisted host
// from an earlier session (stale proxy port) must never outrank the injected
// bootstrap, so the persisted key is cleared before initialization.
const PERSISTED_RUNTIME_STORAGE_KEY = 'pichamber:lastRuntimeEndpoint.v1';

const clearPersistedRuntimeEndpoint = (): void => {
  try {
    window.localStorage.removeItem(PERSISTED_RUNTIME_STORAGE_KEY);
  } catch {
    // Restricted storage: the injected bootstrap still wins for this boot.
  }
};

// VS Code theme sync: the extension posts the workbench's light/dark variant
// whenever the VS Code theme changes. Apply it through the theme system's
// own storage-sync hook — ThemeSystemProvider listens for `storage` events on
// `themeMode` and re-reads the fresh value. NOTE: `pichamber:settings-synced`
// is NOT safe to dispatch from here: the projects store treats a missing
// `projects` field in that event as an authoritative empty list.
const THEME_MESSAGE_TYPE = 'pichamber.theme';
const COMMAND_MESSAGE_TYPE = 'pichamber.command';

// Workbench-derived theme (OpenChamber parity): VS Code injects its palette
// as --vscode-* CSS variables; the bootstrap reads them into a PiChamber
// theme before the bundle mounts, and the theme message re-publishes on
// every VS Code theme change.
let themeKind: VSCodeThemeKind | undefined = window.__PICHAMBER_THEME_VARIANT__ === 'light' || window.__PICHAMBER_THEME_VARIANT__ === 'dark'
  ? window.__PICHAMBER_THEME_VARIANT__
  : undefined;
startVSCodeThemeBootstrap(() => themeKind);

const scheduleThemeRecompute = (kind: VSCodeThemeKind): void => {
  requestAnimationFrame(() => {
    emitVSCodeTheme(kind);
    requestAnimationFrame(() => emitVSCodeTheme(kind));
  });
};

const installHostMessageListener = (): void => {
  window.addEventListener('message', (event: MessageEvent) => {
    const data = event?.data as { type?: unknown; variant?: unknown; command?: unknown; payload?: unknown } | null;
    if (!data) return;

    if (data.type === THEME_MESSAGE_TYPE) {
      if (data.variant !== 'light' && data.variant !== 'dark') return;
      // Rebuild the workbench-derived theme for the new variant.
      themeKind = data.variant;
      scheduleThemeRecompute(themeKind);
      try {
        const previous = window.localStorage.getItem('themeMode');
        window.localStorage.setItem('themeMode', data.variant);
        window.dispatchEvent(new StorageEvent('storage', {
          storageArea: window.localStorage,
          key: 'themeMode',
          newValue: data.variant,
          oldValue: previous,
        }));
      } catch {
        // Restricted storage: the next boot seed still applies the variant.
      }
      return;
    }

    if (data.type === COMMAND_MESSAGE_TYPE) {
      // The extension's native commands (e.g. the settings gear in the view
      // title) forward into the UI's own store actions. The store module is
      // the same instance the mounted app uses (one bundle, one module
      // graph), so state changes are live.
      if (data.command === 'openSettings') {
        void import('@pichamber/ui/stores/useUIStore').then(({ useUIStore }) => {
          useUIStore.getState().setSettingsDialogOpen(true);
        }).catch(() => {
          // The settings action is unavailable; nothing else to do.
        });
        return;
      }
      if (data.command === 'runOnSeveralModels') {
        // The titlebar button (OpenChamber parity) opens the chat webview's
        // multi-run launch dialog.
        void import('@pichamber/ui/stores/multiRunLaunchStore').then(({ useMultiRunStore }) => {
          useMultiRunStore.getState().setLaunchOpen(true);
        }).catch(() => {
          // The dialog store is unavailable; nothing else to do.
        });
        return;
      }
      if (data.command === 'settingsChanged') {
        // The settings panel saved shared settings; re-read them now instead
        // of waiting for the next poll.
        void import('@pichamber/ui/lib/persistence').then(({ refreshDesktopSettings }) => {
          console.info('[settings] broadcast received; refreshing now');
          void refreshDesktopSettings({ force: true });
        }).catch(() => {
          // The persistence module is unavailable; the poll covers it.
        });
        return;
      }
      if (data.command === 'activeEditorFile') {
        // The extension's active-editor broadcast (OpenChamber parity): the
        // composer's suggestion chip reads it from the input store. Only a
        // well-formed snapshot is accepted; anything else clears the chip.
        const raw = data.payload;
        const file = raw !== null && typeof raw === 'object'
          && typeof (raw as { filePath?: unknown }).filePath === 'string'
          ? (raw as VSCodeActiveEditorFile)
          : null;
        void import('@pichamber/ui/sync/input-store').then(({ useInputStore }) => {
          useInputStore.getState().setActiveEditorFile(file);
        }).catch(() => {
          // The input store is unavailable; the chip simply stays hidden.
        });
      }
    }
  });
};

const start = async (): Promise<void> => {
  installHostMessageListener();
  // Host bridge + mount handshake (chat surface only): editor-event
  // broadcasts that fired before the bundle loaded had no listener, so the
  // current active-editor file is requested once the listener is installed.
  // The bridge lets the composer's chip read editor file bytes through the
  // extension (the webview has no filesystem; the server may be remote).
  // The API handle is the document's shared slot (bootstrap-acquired).
  if (window.__PICHAMBER_VSCODE__?.panelType !== 'settings') {
    const hostApi = ensureVSCodeApi();
    if (hostApi) {
      installVSCodeHostBridge((message) => hostApi.postMessage(message));
      hostApi.postMessage({ type: 'pichamber.requestActiveEditorFile' });
    }
  }
  clearPersistedRuntimeEndpoint();

  const apiBaseUrl = (window.__PICHAMBER_API_BASE_URL__ ?? '').trim();
  const localOrigin = (window.__PICHAMBER_LOCAL_ORIGIN__ ?? apiBaseUrl).trim();
  const clientToken = (window.__PICHAMBER_CLIENT_TOKEN__ ?? '').trim();

  // The webview is always the desktop surface; the extension sidebar is a
  // desktop-class pane.
  window.__PICHAMBER_SURFACE__ = 'desktop';

  // Mirror packages/web/src/runtimeConfig.ts exactly: configure the concrete
  // resolver first and hand THAT to createWebAPIs. Passing the active
  // (delegating) resolver back in would make createWebAPIs install it as the
  // active resolver — every call would then delegate to itself and recurse
  // until the stack blows.
  const urls = configureRuntimeUrlResolver({
    apiBaseUrl: apiBaseUrl || undefined,
    realtimeBaseUrl: apiBaseUrl || undefined,
  });
  initializeRuntimeEndpoint({
    apiBaseUrl,
    runtimeKey: apiBaseUrl && apiBaseUrl === localOrigin ? 'local' : null,
  });
  setRuntimeBearerToken(clientToken || null);
  installRuntimeFetchBridge();

  window.__PICHAMBER_RUNTIME_APIS__ = createWebAPIs({ urls });

  const loading = document.getElementById('initial-loading');
  loading?.remove();

  // The settings editor tab (panelType 'settings') mounts the standalone
  // settings surface; the chat webview mounts the full app.
  if (window.__PICHAMBER_VSCODE__?.panelType === 'settings') {
    const { renderVSCodeSettingsPanel } = await import('@pichamber/ui/apps/renderVSCodeSettingsPanel');
    renderVSCodeSettingsPanel();
    return;
  }

  await import('@pichamber/ui/main');
};

void start();
