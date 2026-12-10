// Active-editor suggestion chip tests (OpenChamber parity).
//
// Rendered through `react-dom/server` (the repo's static-markup precedent)
// with a stubbed `window` for the VS Code runtime gate (the vscodeBootstrap
// test precedent) and a seeded input store. The action units
// (`buildVSCodeSelectionAttachment`, `addVSCodeActiveEditorFile`) are tested
// directly with an injected host reader — no DOM clicks needed.
import { afterEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { useInputStore } from '@/sync/input-store';
import type { VSCodeActiveEditorFile } from '@/sync/input-store';
import type { AttachedFile } from '@/sync/session-ui-store';
import {
  VSCodeActiveEditorSuggestion,
  addVSCodeActiveEditorFile,
  buildVSCodeSelectionAttachment,
  formatVSCodeSelectionRange,
} from './VSCodeActiveEditorSuggestion';

interface StubWindow {
  __PICHAMBER_VSCODE__?: { workspaceFolder?: string; workspaceFolders?: string[] };
}

function withWindow<T>(vscodeConfig: StubWindow['__PICHAMBER_VSCODE__'], run: () => T): T {
  const previous = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = vscodeConfig === undefined
    ? undefined
    : { __PICHAMBER_VSCODE__: vscodeConfig };
  try {
    return run();
  } finally {
    (globalThis as { window?: unknown }).window = previous;
  }
};

const editorFile = (overrides: Partial<VSCodeActiveEditorFile> = {}): VSCodeActiveEditorFile => ({
  filePath: 'C:/ws/project/src/app.ts',
  fileName: 'app.ts',
  relativePath: 'src/app.ts',
  fileSize: 128,
  selection: { startLine: 2, endLine: 85, text: 'const a = 1;' },
  ...overrides,
});

const attached = (filename: string): AttachedFile => ({
  id: `attachment-${filename}`,
  file: new File([], filename),
  dataUrl: '',
  mimeType: 'text/plain',
  filename,
  size: 1,
  source: 'local',
});

const seedStore = (state: { activeEditorFile?: VSCodeActiveEditorFile | null; attachedFiles?: AttachedFile[] }): void => {
  // A static render reads a store's initial state (zustand v5 server
  // snapshot), so the seed goes there — the ExtensionBlocks test precedent.
  const initial = useInputStore.getInitialState();
  initial.activeEditorFile = state.activeEditorFile ?? null;
  initial.attachedFiles = state.attachedFiles ?? [];
};

const renderChip = (): string =>
  withWindow({ workspaceFolder: 'C:/ws/project', workspaceFolders: ['C:/ws/project'] }, () =>
    renderToStaticMarkup(React.createElement(VSCodeActiveEditorSuggestion)));

afterEach(() => {
  seedStore({});
});

describe('VSCodeActiveEditorSuggestion render states', () => {
  test('renders nothing outside the VS Code runtime', () => {
    seedStore({ activeEditorFile: editorFile() });
    expect(withWindow(undefined, () => renderToStaticMarkup(
      React.createElement(VSCodeActiveEditorSuggestion),
    ))).toBe('');
  });

  test('renders nothing without a host broadcast', () => {
    seedStore({ activeEditorFile: null });
    expect(renderChip()).toBe('');
  });

  test('shows the pin form for a multi-line selection', () => {
    seedStore({ activeEditorFile: editorFile() });
    const markup = renderChip();
    expect(markup).toContain('app.ts:2-85');
    expect(markup).toContain('aria-label="Pin selection to chat"');
    expect(markup).toContain('title="src/app.ts"');
    expect(markup).not.toContain('Add app.ts to chat');
  });

  test('shows a single line without a range dash', () => {
    seedStore({ activeEditorFile: editorFile({
      selection: { startLine: 5, endLine: 5, text: 'x' },
    }) });
    expect(renderChip()).toContain('app.ts:5');
  });

  test('shows the add form without a selection', () => {
    seedStore({ activeEditorFile: editorFile({ selection: null }) });
    const markup = renderChip();
    expect(markup).toContain('aria-label="Add app.ts to chat"');
    expect(markup).toContain('title="src/app.ts"');
  });

  test('hides when the whole file is already attached (no selection)', () => {
    seedStore({
      activeEditorFile: editorFile({ selection: null }),
      attachedFiles: [attached('app.ts')],
    });
    expect(renderChip()).toBe('');
  });

  test('switches to the add form once the selection is attached', () => {
    // OpenChamber's behavior: the pin's target is attached, so the chip
    // offers the whole-file add instead of hiding.
    seedStore({
      activeEditorFile: editorFile(),
      attachedFiles: [attached('src/app.ts:2-85')],
    });
    const markup = renderChip();
    expect(markup).toContain('aria-label="Add app.ts to chat"');
    expect(markup).not.toContain('Pin selection to chat');
  });

  test('keeps the pin when the file is attached but the selection is not', () => {
    seedStore({
      activeEditorFile: editorFile(),
      attachedFiles: [attached('app.ts')],
    });
    const markup = renderChip();
    expect(markup).toContain('app.ts:2-85');
    expect(markup).toContain('aria-label="Pin selection to chat"');
  });
});

describe('VSCodeActiveEditorSuggestion action units', () => {
  test('formats selection ranges', () => {
    expect(formatVSCodeSelectionRange({ startLine: 3, endLine: 3 })).toBe('3');
    expect(formatVSCodeSelectionRange({ startLine: 2, endLine: 85 })).toBe('2-85');
  });

  test('builds the pin attachment as a text file named relativePath:range', async () => {
    const file = buildVSCodeSelectionAttachment(editorFile());
    expect(file).not.toBeNull();
    expect(file?.name).toBe('src/app.ts:2-85');
    // Bun's File appends the charset; browsers keep the declared type.
    expect(file?.type.startsWith('text/plain')).toBe(true);
    expect(await file?.text()).toBe('const a = 1;');
  });

  test('builds no pin attachment without a selection', () => {
    expect(buildVSCodeSelectionAttachment(editorFile({ selection: null }))).toBeNull();
  });

  test('the add flow attaches the host bytes under the file name', async () => {
    const added: File[] = [];
    const bytes = new Uint8Array([104, 101, 108, 108, 111]);
    const error = await addVSCodeActiveEditorFile(
      editorFile({ selection: null }),
      async (file) => {
        added.push(file);
        return true;
      },
      async () => ({ content: bytes }),
    );
    expect(error).toBeNull();
    expect(added).toHaveLength(1);
    expect(added[0]?.name).toBe('app.ts');
    expect(added[0]?.type.startsWith('text/plain')).toBe(true);
    expect(await added[0]?.text()).toBe('hello');
  });

  test('the add flow reports a host read error without attaching', async () => {
    const added: File[] = [];
    const error = await addVSCodeActiveEditorFile(
      editorFile({ selection: null }),
      async (file) => {
        added.push(file);
        return true;
      },
      async () => ({ error: 'The file could not be read.' }),
    );
    expect(error).toBe('The file could not be read.');
    expect(added).toHaveLength(0);
  });
});