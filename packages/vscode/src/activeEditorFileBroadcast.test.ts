// Unit tests for the active-editor file broadcast + attachment read.
//
// The module is deliberately vscode-free (the host surface is injected), so
// these tests drive the real class with fake editors and fake fs — no vscode
// mock needed. Timers are real (150 ms selection debounce, 200 ms clear
// debounce); the waits stay under a second.
import { describe, expect, test } from 'bun:test';

import {
  ActiveEditorFileBroadcast,
  MAX_VSCODE_ATTACHMENT_BYTES,
  isSameVSCodeActiveEditorFile,
  readVSCodeFileForAttachment,
  type ActiveEditorFileBroadcastSurface,
  type VSCodeActiveEditorFile,
  type VSCodeFileReadSurface,
} from './activeEditorFileBroadcast';

interface FakeEditorOptions {
  fsPath?: string;
  scheme?: string;
  /** 0-based selection lines; empty when omitted. */
  selectionStartLine?: number;
  selectionEndLine?: number;
  selectionText?: string;
}

type FakeEditor = ReturnType<typeof makeEditor>;

const makeEditor = (options: FakeEditorOptions = {}) => {
  const fsPath = options.fsPath ?? 'C:/ws/project/src/app.ts';
  const scheme = options.scheme ?? 'file';
  const hasSelection = options.selectionStartLine !== undefined;
  return {
    document: {
      uri: {
        scheme,
        fsPath,
        toString: () => `${scheme}://${fsPath}`,
      },
    },
    selection: {
      isEmpty: !hasSelection,
      start: { line: options.selectionStartLine ?? 0 },
      end: { line: options.selectionEndLine ?? (options.selectionStartLine ?? 0) },
    },
    getSelectionText: (): string => options.selectionText ?? '',
  };
};

interface HarnessOptions {
  editor?: FakeEditor | undefined;
  fileSize?: number | null;
  /** Report a failed stat to simulate a missing/denied file. */
  statFails?: boolean;
}

const makeHarness = (options: HarnessOptions = {}) => {
  const sent: Array<VSCodeActiveEditorFile | null> = [];
  let editor = options.editor;
  const surface: ActiveEditorFileBroadcastSurface = {
    onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
    onDidChangeTextEditorSelection: () => ({ dispose: () => {} }),
    getActiveTextEditor: () => editor,
    statFileSize: async () => (options.statFails ? null : (options.fileSize ?? 128)),
    relativePath: (fsPath: string) => fsPath.replace(/^c:\/ws\/project\//i, ''),
  };
  const broadcast = new ActiveEditorFileBroadcast(surface, (file) => {
    sent.push(file);
  });
  return {
    broadcast,
    sent,
    setEditor: (next: FakeEditor | undefined): void => {
      editor = next;
    },
  };
};

const sleep = async (ms: number): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms));
};

describe('ActiveEditorFileBroadcast', () => {
  test('builds the payload from the active editor (1-based selection, drive letter)', async () => {
    const { broadcast, sent } = makeHarness({
      editor: makeEditor({
        fsPath: 'c:/ws/project/src/app.ts',
        selectionStartLine: 1,
        selectionEndLine: 84,
        selectionText: 'const a = 1;',
      }),
      fileSize: 4096,
    });

    const file = await broadcast.refresh();
    expect(file).not.toBeNull();
    // Lowercase drive normalized; relative path keeps the workspace prefix.
    expect(file?.filePath).toBe('C:/ws/project/src/app.ts');
    expect(file?.fileName).toBe('app.ts');
    expect(file?.relativePath).toBe('src/app.ts');
    expect(file?.fileSize).toBe(4096);
    expect(file?.selection).toEqual({ startLine: 2, endLine: 85, text: 'const a = 1;' });
    expect(sent).toHaveLength(1);
    expect(broadcast.currentFile()).toEqual(file);
  });

  test('empty selections broadcast a null selection', async () => {
    const { broadcast } = makeHarness({ editor: makeEditor() });
    const file = await broadcast.refresh();
    expect(file?.selection).toBeNull();
  });

  test('a failed stat keeps the snapshot with null fileSize', async () => {
    const { broadcast } = makeHarness({ editor: makeEditor(), statFails: true });
    const file = await broadcast.refresh();
    expect(file?.fileSize).toBeNull();
    expect(file?.fileName).toBe('app.ts');
  });

  test('dedupes identical snapshots and re-sends changed ones', async () => {
    const { broadcast, sent, setEditor } = makeHarness({ editor: makeEditor() });
    await broadcast.refresh();
    await broadcast.refresh();
    expect(sent).toHaveLength(1);

    // Selection moved: the payload changed, so it sends again.
    setEditor(makeEditor({ selectionStartLine: 3, selectionEndLine: 3, selectionText: 'x' }));
    await broadcast.refresh();
    expect(sent).toHaveLength(2);
    await broadcast.refresh();
    expect(sent).toHaveLength(2);
  });

  test('clears the snapshot (debounced) when no file editor is active', async () => {
    const { broadcast, sent, setEditor } = makeHarness({ editor: makeEditor() });
    await broadcast.refresh();
    expect(sent).toHaveLength(1);

    setEditor(undefined);
    await broadcast.refresh();
    // The clear is debounced: nothing sent yet.
    expect(sent).toHaveLength(1);
    await sleep(250);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBeNull();
    expect(broadcast.currentFile()).toBeNull();

    // Clearing an already-cleared snapshot sends nothing.
    await broadcast.refresh();
    await sleep(250);
    expect(sent).toHaveLength(2);
  });

  test('non-file editors clear like a missing editor', async () => {
    const { broadcast, sent } = makeHarness({
      editor: makeEditor({ scheme: 'output' }),
    });
    await broadcast.refresh();
    await sleep(250);
    expect(sent).toHaveLength(0);
  });

  test('drops the snapshot when a different file becomes active during the stat await', async () => {
    const sent: Array<VSCodeActiveEditorFile | null> = [];
    let currentEditor: FakeEditor | undefined = makeEditor({ fsPath: 'C:/ws/project/a.ts' });
    // Holder object: TS narrows a plain `let` to null at the call site
    // because the assignment happens inside the promise executor.
    const statResolver: { resolve: ((size: number) => void) | null } = { resolve: null };
    const surface: ActiveEditorFileBroadcastSurface = {
      onDidChangeActiveTextEditor: () => ({ dispose: () => {} }),
      onDidChangeTextEditorSelection: () => ({ dispose: () => {} }),
      getActiveTextEditor: () => currentEditor,
      statFileSize: () => new Promise<number>((resolve) => {
        statResolver.resolve = resolve;
      }),
      relativePath: (fsPath: string) => fsPath,
    };
    const broadcast = new ActiveEditorFileBroadcast(surface, (file) => sent.push(file));

    const pending = broadcast.refresh();
    // A different editor became active while the stat was in flight.
    currentEditor = makeEditor({ fsPath: 'C:/ws/project/b.ts' });
    statResolver.resolve?.(10);
    await pending;
    expect(sent).toHaveLength(0);
    expect(broadcast.currentFile()).toBeNull();
  });

  test('dispose stops the subscriptions', () => {
    let disposed = 0;
    const surface: ActiveEditorFileBroadcastSurface = {
      onDidChangeActiveTextEditor: () => ({ dispose: () => { disposed += 1; } }),
      onDidChangeTextEditorSelection: () => ({ dispose: () => { disposed += 1; } }),
      getActiveTextEditor: () => makeEditor(),
      statFileSize: async () => 1,
      relativePath: (fsPath: string) => fsPath,
    };
    const broadcast = new ActiveEditorFileBroadcast(surface, () => {});
    broadcast.dispose();
    expect(disposed).toBe(2);
  });
});

describe('isSameVSCodeActiveEditorFile', () => {
  const base: VSCodeActiveEditorFile = {
    filePath: 'C:/a.ts',
    fileName: 'a.ts',
    relativePath: 'a.ts',
    fileSize: 10,
    selection: { startLine: 1, endLine: 2, text: 'x' },
  };

  test('compares every field and tolerates nulls', () => {
    expect(isSameVSCodeActiveEditorFile(base, { ...base })).toBe(true);
    expect(isSameVSCodeActiveEditorFile(null, null)).toBe(true);
    expect(isSameVSCodeActiveEditorFile(null, base)).toBe(false);
    expect(isSameVSCodeActiveEditorFile(base, null)).toBe(false);
    expect(isSameVSCodeActiveEditorFile(base, { ...base, fileSize: 11 })).toBe(false);
    expect(isSameVSCodeActiveEditorFile(base, { ...base, selection: null })).toBe(false);
    expect(isSameVSCodeActiveEditorFile(base, {
      ...base,
      selection: { startLine: 1, endLine: 2, text: 'y' },
    })).toBe(false);
  });
});

describe('readVSCodeFileForAttachment', () => {
  const makeReadSurface = (overrides: Partial<VSCodeFileReadSurface> = {}): VSCodeFileReadSurface => ({
    statFileSize: async () => 5,
    readFileBytes: async () => new Uint8Array([1, 2, 3, 4, 5]),
    ...overrides,
  });

  test('reads the bytes of a normal file', async () => {
    const result = await readVSCodeFileForAttachment(makeReadSurface(), 'C:/ws/a.ts');
    expect(result.error).toBeUndefined();
    expect(result.content).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
  });

  test('rejects an empty path', async () => {
    const result = await readVSCodeFileForAttachment(makeReadSurface(), '   ');
    expect(result.content).toBeUndefined();
    expect(result.error).toBeTruthy();
  });

  test('maps a missing or denied file to a read error', async () => {
    const statFailed = await readVSCodeFileForAttachment(
      makeReadSurface({ statFileSize: async () => null }),
      'C:/ws/gone.ts',
    );
    expect(statFailed.error).toBe('The file could not be read.');
    const readFailed = await readVSCodeFileForAttachment(
      makeReadSurface({ readFileBytes: async () => null }),
      'C:/ws/a.ts',
    );
    expect(readFailed.error).toBe('The file could not be read.');
  });

  test('caps at the attachment upload limit', async () => {
    const result = await readVSCodeFileForAttachment(
      makeReadSurface({ statFileSize: async () => MAX_VSCODE_ATTACHMENT_BYTES + 1 }),
      'C:/ws/big.bin',
    );
    expect(result.content).toBeUndefined();
    expect(result.error).toBe('File exceeds the 100 MB upload limit.');
  });
});