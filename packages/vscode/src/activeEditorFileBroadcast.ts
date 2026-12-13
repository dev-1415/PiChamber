// Active-editor file broadcast (OpenChamber parity).
//
// The chat webview offers a suggestion chip above the composer for the file
// active in the VS Code editor: with a selection it pins the selected text
// as an attachment; without one it offers to attach the whole file. This
// module owns the extension side of that flow:
//
//   - `ActiveEditorFileBroadcast` tracks `activeTextEditor` + selection
//     changes (selection debounced like OpenChamber), builds the payload
//     `{ filePath, fileName, relativePath, fileSize, selection }`, dedupes
//     identical snapshots, and clears it (200 ms debounce) when no file
//     editor is active.
//   - `readVSCodeFileForAttachment` serves the chip's whole-file action: the
//     webview has no filesystem (and the server may be remote), so the bytes
//     are read here, capped at the attachment upload limit.
//
// Deliberately free of runtime `vscode` imports: the host surface is injected
// (same precedent as `serverRuntime.ts`'s injectable version probe), so the
// logic is unit-testable and `extension.ts` keeps the only vscode wiring.
// The payload shape mirrors `VSCodeActiveEditorFile` in `packages/ui`
// (`sync/input-store.ts`); the webview entry forwards it verbatim.

/** Mirrors `MAX_ATTACHMENT_BYTES` in `packages/ui/src/sync/input-store.ts`. */
export const MAX_VSCODE_ATTACHMENT_BYTES = 100 * 1024 * 1024;

const SELECTION_DEBOUNCE_MS = 150;
const CLEAR_DEBOUNCE_MS = 200;

export interface VSCodeActiveEditorSelectionPayload {
  /** 1-based inclusive lines, like OpenChamber's payload. */
  startLine: number;
  endLine: number;
  text: string;
}

export interface VSCodeActiveEditorFile {
  /** Absolute path with a normalized Windows drive letter. */
  filePath: string;
  /** Bare file name (the chip's display name). */
  fileName: string;
  /** Workspace-relative path (the chip's hover title and pin file name). */
  relativePath: string;
  /** Size in bytes; null when the stat failed (the chip still works). */
  fileSize: number | null;
  /** The current selection, or null when the cursor is empty. */
  selection: VSCodeActiveEditorSelectionPayload | null;
}

/** Structural subset of `vscode.Uri` / `vscode.TextEditor` the module needs. */
interface EditorUriLike {
  scheme: string;
  fsPath: string;
}

interface EditorLike {
  document: { uri: EditorUriLike };
  selection: {
    isEmpty: boolean;
    start: { line: number };
    end: { line: number };
  };
  /** Text of the current selection; only called for non-empty selections. */
  getSelectionText(): string;
}

export interface ActiveEditorFileBroadcastSurface {
  onDidChangeActiveTextEditor(listener: () => void): { dispose(): void };
  onDidChangeTextEditorSelection(listener: () => void): { dispose(): void };
  getActiveTextEditor(): EditorLike | undefined;
  /** File size at `fsPath`; null when the stat fails (missing, denied…). */
  statFileSize(fsPath: string): Promise<number | null>;
  /** Workspace-relative path for `fsPath` (`asRelativePath(uri, false)`). */
  relativePath(fsPath: string): string;
}

export interface VSCodeFileReadSurface {
  statFileSize(fsPath: string): Promise<number | null>;
  /** File bytes at `fsPath`; null when the read fails. */
  readFileBytes(fsPath: string): Promise<Uint8Array | null>;
}

/**
 * Windows drive-letter casing normalization (OpenChamber's `pathUtils`):
 * `c:\ws\a.ts` and `C:\ws\a.ts` are the same file; the payload keeps one
 * canonical identity so dedupe and the UI's attached-file comparison agree.
 */
const normalizeWindowsDriveLetter = (p: string): string =>
  p.replace(/^([a-z]):/, (_, letter: string) => letter.toUpperCase() + ':');

export const isSameVSCodeActiveEditorFile = (
  a: VSCodeActiveEditorFile | null,
  b: VSCodeActiveEditorFile | null,
): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.filePath === b.filePath
    && a.fileName === b.fileName
    && a.relativePath === b.relativePath
    && a.fileSize === b.fileSize
    && a.selection?.startLine === b.selection?.startLine
    && a.selection?.endLine === b.selection?.endLine
    && a.selection?.text === b.selection?.text;
};

export class ActiveEditorFileBroadcast {
  #surface: ActiveEditorFileBroadcastSurface;
  #send: (file: VSCodeActiveEditorFile | null) => void;
  #lastFile: VSCodeActiveEditorFile | null = null;
  #selectionTimer: ReturnType<typeof setTimeout> | undefined;
  #clearTimer: ReturnType<typeof setTimeout> | undefined;
  #subscriptions: Array<{ dispose(): void }>;

  constructor(
    surface: ActiveEditorFileBroadcastSurface,
    send: (file: VSCodeActiveEditorFile | null) => void,
  ) {
    this.#surface = surface;
    this.#send = send;
    this.#subscriptions = [
      surface.onDidChangeActiveTextEditor(() => {
        void this.refresh();
      }),
      surface.onDidChangeTextEditorSelection(() => {
        clearTimeout(this.#selectionTimer);
        this.#selectionTimer = setTimeout(() => {
          void this.refresh();
        }, SELECTION_DEBOUNCE_MS);
      }),
    ];
  }

  /** The last computed snapshot (may be null; refreshed by `refresh()`). */
  currentFile(): VSCodeActiveEditorFile | null {
    return this.#lastFile;
  }

  /**
   * Recompute the snapshot from the active editor and send it when it
   * changed. Resolves with the settled snapshot for the webview's mount
   * handshake (a freshly loaded bundle missed earlier pushes).
   */
  async refresh(): Promise<VSCodeActiveEditorFile | null> {
    clearTimeout(this.#clearTimer);
    this.#clearTimer = undefined;

    const editor = this.#surface.getActiveTextEditor();
    if (!editor || editor.document.uri.scheme !== 'file') {
      // No file editor (none open, or a non-file editor): clear the snapshot
      // after a short debounce so focus moves between editor groups do not
      // flap the chip (OpenChamber's clear delay).
      this.#clearTimer = setTimeout(() => {
        this.#clearTimer = undefined;
        if (this.#lastFile === null) return;
        this.#lastFile = null;
        this.#send(null);
      }, CLEAR_DEBOUNCE_MS);
      return this.#lastFile;
    }

    const fsPath = editor.document.uri.fsPath;
    const fileSize = await this.#surface.statFileSize(fsPath);
    // Stale guard: a different file (or none) became active during the await.
    if (this.#surface.getActiveTextEditor()?.document.uri.fsPath !== fsPath) {
      return this.#lastFile;
    }

    const selection = editor.selection.isEmpty ? null : {
      startLine: editor.selection.start.line + 1,
      endLine: editor.selection.end.line + 1,
      text: editor.getSelectionText(),
    };
    const file: VSCodeActiveEditorFile = {
      filePath: normalizeWindowsDriveLetter(fsPath),
      fileName: fsPath.replace(/\\/g, '/').split('/').pop() || '',
      relativePath: this.#surface.relativePath(fsPath),
      fileSize,
      selection,
    };
    if (isSameVSCodeActiveEditorFile(this.#lastFile, file)) return this.#lastFile;
    this.#lastFile = file;
    this.#send(file);
    return file;
  }

  dispose(): void {
    clearTimeout(this.#selectionTimer);
    clearTimeout(this.#clearTimer);
    for (const subscription of this.#subscriptions) subscription.dispose();
  }
}

/**
 * Read a file for the chip's whole-file attach action. The size cap mirrors
 * the attachment upload limit so an oversized file fails here with the same
 * message the composer uses, instead of crossing the webview bridge.
 */
export const readVSCodeFileForAttachment = async (
  surface: VSCodeFileReadSurface,
  filePath: string,
): Promise<{ content?: Uint8Array; error?: string }> => {
  const trimmed = filePath.trim();
  if (!trimmed) return { error: 'No file path was provided.' };

  const size = await surface.statFileSize(trimmed);
  if (size === null) return { error: 'The file could not be read.' };
  if (size > MAX_VSCODE_ATTACHMENT_BYTES) {
    return { error: 'File exceeds the 100 MB upload limit.' };
  }

  const content = await surface.readFileBytes(trimmed);
  if (content === null) return { error: 'The file could not be read.' };
  return { content };
};