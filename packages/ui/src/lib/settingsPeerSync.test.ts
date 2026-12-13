import { beforeEach, describe, expect, mock, test } from 'bun:test';

// Bun's test mock declarations are intentionally untyped at this module boundary.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const refreshDesktopSettings: any = mock();

mock.module('@/lib/persistence', () => ({ refreshDesktopSettings }));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('settings peer sync', () => {
  beforeEach(() => {
    refreshDesktopSettings.mockReset();
    refreshDesktopSettings.mockImplementation(() => Promise.resolve());
  });

  test('forces a settings refresh on a peer settings-changed announcement', async () => {
    const { startSettingsPeerSync } = await import('./settingsPeerSync');
    const { notifyPiServerEvent } = await import('./pi/serverEvents');
    const stop = startSettingsPeerSync();
    notifyPiServerEvent('settings-changed', { changedKeys: ['chatFontSize'] });
    await flush();
    expect(refreshDesktopSettings.mock.calls.length).toBe(1);
    expect(refreshDesktopSettings.mock.calls).toEqual([[{ force: true }]]);
    stop();
  });

  test('ignores other server events', async () => {
    const { startSettingsPeerSync } = await import('./settingsPeerSync');
    const { notifyPiServerEvent } = await import('./pi/serverEvents');
    const stop = startSettingsPeerSync();
    notifyPiServerEvent('some-other-event', {});
    await flush();
    expect(refreshDesktopSettings.mock.calls.length).toBe(0);
    stop();
  });

  test('coalesces a burst of announcements into one follow-up refresh', async () => {
    // The repo's deferred pattern: the executor assigns synchronously, the
    // definite-assignment marker keeps the call site typed.
    let resolveFirst!: () => void;
    const firstRefresh = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    refreshDesktopSettings.mockImplementationOnce(() => firstRefresh);
    const { startSettingsPeerSync } = await import('./settingsPeerSync');
    const { notifyPiServerEvent } = await import('./pi/serverEvents');
    const stop = startSettingsPeerSync();
    notifyPiServerEvent('settings-changed', {});
    notifyPiServerEvent('settings-changed', {});
    notifyPiServerEvent('settings-changed', {});
    await flush();
    // The first announcement holds the refresh; the burst does not stack.
    expect(refreshDesktopSettings.mock.calls.length).toBe(1);
    resolveFirst();
    await flush();
    await flush();
    // The held announcements coalesce into exactly one follow-up refresh.
    expect(refreshDesktopSettings.mock.calls.length).toBe(2);
    stop();
  });

  test('stops refreshing after the stop function ran', async () => {
    const { startSettingsPeerSync } = await import('./settingsPeerSync');
    const { notifyPiServerEvent } = await import('./pi/serverEvents');
    const stop = startSettingsPeerSync();
    stop();
    notifyPiServerEvent('settings-changed', {});
    await flush();
    expect(refreshDesktopSettings.mock.calls.length).toBe(0);
  });
});
