// VS Code runtime bootstrap config.
//
// The VS Code extension (packages/vscode) injects `window.__PICHAMBER_VSCODE__`
// before the bundle runs, mirroring the OpenChamber extension's
// `__VSCODE_CONFIG__` pattern. Presence of the config marks the runtime as a
// VS Code webview and enables the chat-first chrome adaptations (no context
// rail, no connected-server badge, workspace-driven composer target).
//
// Web, desktop, and mobile never inject it: every consumer gate below is
// inert there, so behavior is byte-identical outside the extension.
export interface VSCodeBootstrapConfig {
  /** First workspace folder, when one is open. */
  workspaceFolder?: string;
  /** All workspace folders (empty when none is open). */
  workspaceFolders?: string[];
  /** Which surface the host asked for. */
  panelType?: 'chat' | 'settings';
}

export const getVSCodeBootstrapConfig = (): VSCodeBootstrapConfig | null => {
  if (typeof window === 'undefined') return null;
  const config = (window as unknown as { __PICHAMBER_VSCODE__?: VSCodeBootstrapConfig }).__PICHAMBER_VSCODE__;
  return config && typeof config === 'object' ? config : null;
};

export const isVSCodeRuntime = (): boolean => getVSCodeBootstrapConfig() !== null;

export const getVSCodeBootstrapWorkspaceFolder = (): string | null => {
  const folder = getVSCodeBootstrapConfig()?.workspaceFolder;
  const trimmed = typeof folder === 'string' ? folder.trim() : '';
  return trimmed || null;
};

export const isVSCodeWithoutWorkspace = (): boolean => {
  const config = getVSCodeBootstrapConfig();
  if (!config) return false;
  return Array.isArray(config.workspaceFolders)
    ? config.workspaceFolders.length === 0
    : !config.workspaceFolder?.trim();
};
