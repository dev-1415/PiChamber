// VS Code host bridge (webview side).
//
// The chat webview has no filesystem access, and the PiChamber server may be
// remote (`pichamber.serverUrl`), so the composer's active-editor chip reads
// the editor's file bytes through the extension host over this
// request/response channel:
//
//   webview -> host: { type: 'pichamber.readFile', requestId, path }
//   host -> webview: { type: 'pichamber.fileContent', requestId,
//                      contentBase64? | error? }
//
// `packages/vscode/webview/main.tsx` installs the poster (the VS Code API's
// `postMessage`) at startup. Outside the extension nothing installs it:
// requests then fail with an explicit error instead of hanging, and every
// consumer is VS Code-gated anyway.

type HostPoster = (message: unknown) => void;

interface VSCodeFileReadResult {
  /** Decoded file bytes (concrete `ArrayBuffer` backing for BlobPart use). */
  content?: Uint8Array<ArrayBuffer>;
  error?: string;
}

const READ_TIMEOUT_MS = 15_000;

interface PendingRead {
  resolve: (result: VSCodeFileReadResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

let poster: HostPoster | null = null;
let responseListenerInstalled = false;
let readCounter = 0;
const pendingReads = new Map<string, PendingRead>();

const decodeBase64 = (value: string): Uint8Array<ArrayBuffer> | null => {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    return null;
  }
};

/** Install the host poster (called once by the webview entry at startup). */
export const installVSCodeHostBridge = (hostPoster: HostPoster): void => {
  poster = hostPoster;
  if (responseListenerInstalled || typeof window === 'undefined') return;
  responseListenerInstalled = true;
  window.addEventListener('message', (event: MessageEvent) => {
    const data = event?.data as
      | { type?: unknown; requestId?: unknown; contentBase64?: unknown; error?: unknown }
      | null;
    if (!data || data.type !== 'pichamber.fileContent') return;
    const requestId = typeof data.requestId === 'string' ? data.requestId : null;
    if (!requestId) return;
    const pending = pendingReads.get(requestId);
    if (!pending) return;
    pendingReads.delete(requestId);
    clearTimeout(pending.timer);
    if (typeof data.error === 'string') {
      pending.resolve({ error: data.error });
      return;
    }
    const content = typeof data.contentBase64 === 'string' ? decodeBase64(data.contentBase64) : null;
    if (!content) {
      pending.resolve({ error: 'The file content was unreadable.' });
      return;
    }
    pending.resolve({ content });
  });
};

/** Whether a host poster is installed (the entry installs it at startup). */
export const isVSCodeHostBridgeInstalled = (): boolean => poster !== null;

/** Request the file at `filePath` from the extension host. Never hangs. */
export const requestVSCodeFileRead = async (filePath: string): Promise<VSCodeFileReadResult> => {
  const host = poster;
  if (!host) return { error: 'The editor host is unavailable.' };
  readCounter += 1;
  const requestId = `vscode-read-${Date.now()}-${readCounter}`;
  return new Promise<VSCodeFileReadResult>((resolve) => {
    const timer = setTimeout(() => {
      pendingReads.delete(requestId);
      resolve({ error: 'Reading the file timed out.' });
    }, READ_TIMEOUT_MS);
    pendingReads.set(requestId, { resolve, timer });
    host({ type: 'pichamber.readFile', requestId, path: filePath });
  });
};