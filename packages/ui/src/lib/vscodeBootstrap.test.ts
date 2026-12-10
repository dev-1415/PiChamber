import { describe, expect, test } from 'bun:test';
import {
  getVSCodeBootstrapConfig,
  getVSCodeBootstrapWorkspaceFolder,
  isVSCodeRuntime,
  isVSCodeWithoutWorkspace,
} from './vscodeBootstrap';

type TestWindow = { __PICHAMBER_VSCODE__?: unknown };

const withWindow = <T>(value: unknown, run: () => T): T => {
  const previous = (globalThis as { window?: TestWindow }).window;
  (globalThis as { window?: TestWindow }).window = value === undefined ? undefined : ({ __PICHAMBER_VSCODE__: value } as TestWindow);
  try {
    return run();
  } finally {
    (globalThis as { window?: TestWindow }).window = previous;
  }
};

describe('vscodeBootstrap', () => {
  test('reports no VS Code runtime without the injected config', () => {
    withWindow(undefined, () => {
      expect(isVSCodeRuntime()).toBe(false);
      expect(getVSCodeBootstrapConfig()).toBeNull();
      expect(getVSCodeBootstrapWorkspaceFolder()).toBeNull();
      expect(isVSCodeWithoutWorkspace()).toBe(false);
    });
  });

  test('reads the workspace folder from the injected config', () => {
    withWindow({ workspaceFolder: ' C:/ws/project ', workspaceFolders: [' C:/ws/project '] }, () => {
      expect(isVSCodeRuntime()).toBe(true);
      expect(getVSCodeBootstrapWorkspaceFolder()).toBe('C:/ws/project');
      expect(isVSCodeWithoutWorkspace()).toBe(false);
    });
  });

  test('distinguishes a VS Code window without a workspace folder', () => {
    withWindow({ workspaceFolders: [] }, () => {
      expect(isVSCodeRuntime()).toBe(true);
      expect(getVSCodeBootstrapWorkspaceFolder()).toBeNull();
      expect(isVSCodeWithoutWorkspace()).toBe(true);
    });
    withWindow({ workspaceFolder: '   ' }, () => {
      expect(isVSCodeWithoutWorkspace()).toBe(true);
    });
  });

  test('ignores a malformed config value', () => {
    withWindow('not-an-object', () => {
      expect(isVSCodeRuntime()).toBe(false);
    });
  });
});
