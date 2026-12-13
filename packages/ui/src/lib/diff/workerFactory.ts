// Inline worker: vite embeds the worker as a same-origin blob, which a
// vscode-webview document can construct. An asset URL (?worker&url) is
// cross-origin from the webview and throws SecurityError on construction.
import DiffWorker from '@pierre/diffs/worker/worker.js?worker&inline';

export function workerFactory(): Worker {
  return new DiffWorker();
}
