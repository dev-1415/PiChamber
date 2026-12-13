import { describe, expect, test } from 'bun:test';

import type { PiExtensionDialogPayload } from '@/lib/pi/protocol';
import { selectAutoAcceptConfirmDialogs } from './useAutoAcceptExtensionDialogs';

const dialog = (requestId: string, method: PiExtensionDialogPayload['method']): PiExtensionDialogPayload => ({
  requestId,
  method,
  title: 'Extension',
});

describe('selectAutoAcceptConfirmDialogs', () => {
  test('answers only confirm dialogs of enabled sessions', () => {
    const bySession = new Map([
      ['sess-on', { extensionDialogs: [dialog('r1', 'confirm'), dialog('r2', 'select')] }],
      ['sess-off', { extensionDialogs: [dialog('r3', 'confirm')] }],
      ['sess-empty', {}],
    ]);
    const picked = selectAutoAcceptConfirmDialogs(
      bySession,
      (sessionId) => sessionId === 'sess-on',
      new Set(),
    );
    expect(picked.map((entry) => entry.request.requestId)).toEqual(['r1']);
    expect(picked[0]?.sessionId).toBe('sess-on');
  });

  test('skips requests already answered', () => {
    const bySession = new Map([
      ['sess-on', { extensionDialogs: [dialog('r1', 'confirm'), dialog('r2', 'confirm')] }],
    ]);
    const picked = selectAutoAcceptConfirmDialogs(
      bySession,
      () => true,
      new Set(['r1']),
    );
    expect(picked.map((entry) => entry.request.requestId)).toEqual(['r2']);
  });

  test('never answers content-carrying dialogs', () => {
    const bySession = new Map([
      ['sess-on', {
        extensionDialogs: [
          dialog('a', 'input'),
          dialog('b', 'form'),
          dialog('c', 'choose'),
          dialog('d', 'editor'),
        ],
      }],
    ]);
    const picked = selectAutoAcceptConfirmDialogs(bySession, () => true, new Set());
    expect(picked).toEqual([]);
  });
});