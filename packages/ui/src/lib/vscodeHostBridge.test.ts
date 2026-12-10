// VS Code host bridge tests: the request/response channel the composer's
// active-editor chip uses to read file bytes through the extension host.
//
// Bun's test runner has no DOM, so the tests stub `window` (the vscodeBootstrap
// test precedent) and capture the message listener the bridge installs. The
// bridge binds its response listener once per module graph, so every test in
// this file shares one stub window; tests are ordered (the first runs before
// any poster is installed).
import { describe, expect, test } from 'bun:test';

import {
  installVSCodeHostBridge,
  isVSCodeHostBridgeInstalled,
  requestVSCodeFileRead,
} from './vscodeHostBridge';

interface StubWindow {
  listeners: Array<(event: { data?: unknown }) => void>;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  dispatchMessage(data: unknown): void;
}

const makeStubWindow = (): StubWindow => {
  const stub: StubWindow = {
    listeners: [],
    addEventListener(type: string, listener: (event: { data?: unknown }) => void): void {
      if (type !== 'message') return;
      stub.listeners.push(listener);
    },
    dispatchMessage(data: unknown): void {
      for (const listener of [...stub.listeners]) listener({ data });
    },
  };
  return stub;
};

const stubWindow = makeStubWindow();

const withWindow = async <T>(run: (stub: StubWindow) => Promise<T>): Promise<T> => {
  const previous = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = stubWindow;
  try {
    return await run(stubWindow);
  } finally {
    (globalThis as { window?: unknown }).window = previous;
  }
};

const base64Of = (bytes: Uint8Array): string =>
  Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');

describe('vscodeHostBridge', () => {
  test('fails explicitly without an installed poster', async () => {
    await withWindow(async () => {
      // The first test in the file: nothing installed the poster yet, so the
      // request must fail explicitly instead of hanging.
      const result = await requestVSCodeFileRead('C:/ws/a.ts');
      expect(result.error).toBe('The editor host is unavailable.');
      expect(result.content).toBeUndefined();
      expect(isVSCodeHostBridgeInstalled()).toBe(false);
    });
  });

  test('round-trips a file read through the posted request and host response', async () => {
    await withWindow(async (stub) => {
      const posted: Array<Record<string, unknown>> = [];
      installVSCodeHostBridge((message) => {
        posted.push(message as Record<string, unknown>);
      });
      expect(isVSCodeHostBridgeInstalled()).toBe(true);

      const pending = requestVSCodeFileRead('C:/ws/project/a.ts');
      expect(posted).toHaveLength(1);
      const request = posted[0];
      expect(request?.type).toBe('pichamber.readFile');
      expect(request?.path).toBe('C:/ws/project/a.ts');
      expect(typeof request?.requestId).toBe('string');

      // The host answers with base64 content.
      const bytes = new Uint8Array([104, 101, 108, 108, 111]);
      stub.dispatchMessage({
        type: 'pichamber.fileContent',
        requestId: request?.requestId,
        contentBase64: base64Of(bytes),
      });
      const result = await pending;
      expect(result.error).toBeUndefined();
      expect(result.content).toEqual(bytes);
    });
  });

  test('surfaces a host read error', async () => {
    await withWindow(async (stub) => {
      const posted: Array<Record<string, unknown>> = [];
      installVSCodeHostBridge((message) => {
        posted.push(message as Record<string, unknown>);
      });
      const pending = requestVSCodeFileRead('C:/ws/gone.ts');
      const request = posted.at(-1);
      stub.dispatchMessage({
        type: 'pichamber.fileContent',
        requestId: request?.requestId,
        error: 'The file could not be read.',
      });
      const result = await pending;
      expect(result.content).toBeUndefined();
      expect(result.error).toBe('The file could not be read.');
    });
  });

  test('ignores responses for unknown or malformed requests', async () => {
    await withWindow(async (stub) => {
      installVSCodeHostBridge(() => {});
      // No pending request: these must not throw.
      stub.dispatchMessage({ type: 'pichamber.fileContent', requestId: 'unknown', contentBase64: base64Of(new Uint8Array([104, 105])) });
      stub.dispatchMessage({ type: 'pichamber.fileContent' });
      stub.dispatchMessage(null);
      stub.dispatchMessage({ type: 'pichamber.theme', variant: 'dark' });
      expect(true).toBe(true);
    });
  });
});