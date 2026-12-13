// Typed reads of the `pichamber.*` settings. Values are read at call time;
// nothing here caches across configuration changes.
import * as vscode from 'vscode';

const CONFIG_SECTION = 'pichamber';

export interface PichamberExtensionConfig {
  /** Connect to an existing server instead of spawning a managed one. */
  serverUrl: string;
  /** Explicit @pi-chamber/web package directory or repository checkout. */
  serverPath: string;
  /** Explicit Node/Bun binary for the managed server. */
  runtimePath: string;
  /** Managed server port; 0 picks a free port. */
  port: number;
  /** Optional UI password for the managed server. */
  uiPassword: string;
  /** Start the server on activation. */
  autoStart: boolean;
  /** Match the UI's light/dark theme to the VS Code color theme. */
  themeSync: boolean;
}

const readString = (settings: vscode.WorkspaceConfiguration, key: string): string => {
  const value = settings.get<string>(key);
  return typeof value === 'string' ? value.trim() : '';
};

export const readConfig = (): PichamberExtensionConfig => {
  const settings = vscode.workspace.getConfiguration(CONFIG_SECTION);
  const rawPort = settings.get<number>('port', 0);
  const port = typeof rawPort === 'number' && Number.isFinite(rawPort) && rawPort > 0
    ? Math.trunc(rawPort)
    : 0;
  return {
    serverUrl: readString(settings, 'serverUrl'),
    serverPath: readString(settings, 'serverPath'),
    runtimePath: readString(settings, 'runtimePath'),
    port,
    uiPassword: settings.get<string>('uiPassword', '') ?? '',
    autoStart: settings.get<boolean>('autoStart', true) !== false,
    themeSync: settings.get<boolean>('themeSync', true) !== false,
  };
};

/** Settings whose change can require a server restart or re-render. */
const RELEVANT_SETTING_KEYS: Array<keyof PichamberExtensionConfig> = [
  'serverUrl',
  'serverPath',
  'runtimePath',
  'port',
  'uiPassword',
  'autoStart',
  'themeSync',
];

export const onConfigChanged = (
  callback: (event: vscode.ConfigurationChangeEvent) => void,
): vscode.Disposable =>
  vscode.workspace.onDidChangeConfiguration((event) => {
    const relevant = RELEVANT_SETTING_KEYS.some((key) =>
      event.affectsConfiguration(`${CONFIG_SECTION}.${key}`));
    if (relevant) callback(event);
  });
