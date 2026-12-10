import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { createPiCompactionSettingsStore, PI_COMPACTION_DEFAULTS } from './compaction-settings-store.js';

const passthroughLock = async (operation) => operation();

const createTestStore = async (initial) => {
  const root = await mkdtemp(join(tmpdir(), 'pichamber-compaction-settings-'));
  const file = join(root, 'agent', 'settings.json');
  if (initial !== undefined) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, initial);
  }
  return { file, store: createPiCompactionSettingsStore({ file, lock: passthroughLock }) };
};

describe('Pi compaction settings store', () => {
  it('reports unset fields as null with Pi defaults and never writes a file on an empty patch', async () => {
    const { file, store } = await createTestStore();
    await expect(store.read()).resolves.toEqual({
      compaction: { enabled: null, reserveTokens: null, keepRecentTokens: null },
      defaults: PI_COMPACTION_DEFAULTS,
    });
    await expect(store.update({})).resolves.toEqual({
      compaction: { enabled: null, reserveTokens: null, keepRecentTokens: null },
      defaults: PI_COMPACTION_DEFAULTS,
    });
    await expect(readFile(file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('round-trips stored fields and keeps unrelated settings untouched', async () => {
    const { file, store } = await createTestStore(JSON.stringify({
      defaultProvider: 'pi-owned',
      compaction: { modelOverrides: { 'provider/model': { reserveTokens: 5 } } },
    }));
    await expect(store.update({ enabled: false, reserveTokens: 32_768, keepRecentTokens: 25_000 })).resolves.toEqual({
      compaction: { enabled: false, reserveTokens: 32_768, keepRecentTokens: 25_000 },
      defaults: PI_COMPACTION_DEFAULTS,
    });
    await expect(store.read()).resolves.toMatchObject({
      compaction: { enabled: false, reserveTokens: 32_768, keepRecentTokens: 25_000 },
    });
    const written = JSON.parse(await readFile(file, 'utf8'));
    expect(written.defaultProvider).toBe('pi-owned');
    expect(written.compaction.modelOverrides).toEqual({ 'provider/model': { reserveTokens: 5 } });
    expect(written.compaction.enabled).toBe(false);
  });

  it('clears a field with null and drops the compaction block once nothing is left in it', async () => {
    const { file, store } = await createTestStore();
    await store.update({ enabled: false, reserveTokens: 1000 });
    await expect(store.update({ enabled: null })).resolves.toMatchObject({
      compaction: { enabled: null, reserveTokens: 1000, keepRecentTokens: null },
    });
    await store.update({ reserveTokens: null });
    expect(JSON.parse(await readFile(file, 'utf8'))).not.toHaveProperty('compaction');
  });

  it('keeps the compaction block while model overrides remain after clearing ordinary fields', async () => {
    const { file, store } = await createTestStore(JSON.stringify({
      compaction: { enabled: true, modelOverrides: { 'provider/model': { keepRecentTokens: 7 } } },
    }));
    await expect(store.update({ enabled: null })).resolves.toMatchObject({
      compaction: { enabled: null, reserveTokens: null, keepRecentTokens: null },
    });
    const written = JSON.parse(await readFile(file, 'utf8'));
    expect(written.compaction).toEqual({ modelOverrides: { 'provider/model': { keepRecentTokens: 7 } } });
  });

  it('keeps malformed stored state explicit rather than treating it as defaults', async () => {
    const negative = await createTestStore(JSON.stringify({ compaction: { reserveTokens: -1 } }));
    await expect(negative.store.read()).rejects.toMatchObject({ code: 'PI_COMPACTION_SETTINGS_INVALID' });
    await expect(negative.store.update({ reserveTokens: 5 })).rejects.toMatchObject({ code: 'PI_COMPACTION_SETTINGS_INVALID' });

    const badEnabled = await createTestStore(JSON.stringify({ compaction: { enabled: 'yes' } }));
    await expect(badEnabled.store.read()).rejects.toMatchObject({ code: 'PI_COMPACTION_SETTINGS_INVALID' });

    const badJson = await createTestStore('{not json');
    await expect(badJson.store.read()).rejects.toMatchObject({ code: 'PI_COMPACTION_SETTINGS_INVALID' });
    await expect(badJson.store.update({ enabled: false })).rejects.toMatchObject({ code: 'PI_COMPACTION_SETTINGS_INVALID' });

    const notAnObject = await createTestStore('[]');
    await expect(notAnObject.store.read()).rejects.toMatchObject({ code: 'PI_COMPACTION_SETTINGS_INVALID' });

    // The rejected writes left the original files untouched.
    expect(await readFile(negative.file, 'utf8')).toBe(JSON.stringify({ compaction: { reserveTokens: -1 } }));
    expect(await readFile(badJson.file, 'utf8')).toBe('{not json');
  });

  it('rejects invalid patch values without writing', async () => {
    const { file, store } = await createTestStore(JSON.stringify({ compaction: { enabled: true } }));
    await expect(store.update({ reserveTokens: -5 })).rejects.toMatchObject({ code: 'PI_COMPACTION_SETTINGS_INVALID' });
    await expect(store.update({ reserveTokens: 1.5 })).rejects.toMatchObject({ code: 'PI_COMPACTION_SETTINGS_INVALID' });
    await expect(store.update({ reserveTokens: Number.MAX_SAFE_INTEGER + 1 })).rejects.toMatchObject({ code: 'PI_COMPACTION_SETTINGS_INVALID' });
    await expect(store.update({ enabled: 'off' })).rejects.toMatchObject({ code: 'PI_COMPACTION_SETTINGS_INVALID' });
    await expect(store.update(null)).rejects.toMatchObject({ code: 'PI_COMPACTION_SETTINGS_INVALID' });
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ compaction: { enabled: true } });
  });

  it('applies updates inside the injected lock', async () => {
    const { store } = await createTestStore();
    const calls = [];
    const locked = createPiCompactionSettingsStore({
      file: join(await mkdtemp(join(tmpdir(), 'pichamber-compaction-lock-')), 'settings.json'),
      lock: async (operation) => {
        calls.push('enter');
        const result = await operation();
        calls.push('exit');
        return result;
      },
    });
    await locked.update({ enabled: false });
    expect(calls).toEqual(['enter', 'exit']);
    await expect(store.read()).resolves.toMatchObject({ compaction: { enabled: null } });
  });
});
