// Runtime selection: version parsing, the minimum-version floor, candidate
// order, and fallback behavior with an injectable probe.
import { describe, expect, test } from 'bun:test';
import {
  meetsMinimum,
  parseVersion,
  runtimeCandidates,
  selectServerRuntime,
  type RuntimeProbe,
} from './serverRuntime';

const probeFrom = (responses: Record<string, string | null>): RuntimeProbe =>
  async (command) => (command in responses ? responses[command] : null);

describe('parseVersion', () => {
  test('parses node-style and bun-style versions', () => {
    expect(parseVersion('v22.19.0\n')).toEqual([22, 19, 0]);
    expect(parseVersion('1.4.5')).toEqual([1, 4, 5]);
    expect(parseVersion('24.3.0 (experimental)')).toEqual([24, 3, 0]);
  });

  test('returns null without a semver triple', () => {
    expect(parseVersion('garbage')).toBeNull();
    expect(parseVersion('')).toBeNull();
    expect(parseVersion('22.19')).toBeNull();
  });
});

describe('meetsMinimum', () => {
  test('compares semver triples', () => {
    expect(meetsMinimum([22, 19, 0], [22, 19, 0])).toBe(true);
    expect(meetsMinimum([22, 19, 1], [22, 19, 0])).toBe(true);
    expect(meetsMinimum([23, 0, 0], [22, 19, 0])).toBe(true);
    expect(meetsMinimum([22, 18, 9], [22, 19, 0])).toBe(false);
    expect(meetsMinimum([21, 99, 99], [22, 19, 0])).toBe(false);
    expect(meetsMinimum([1, 4, 5], [1, 4, 0])).toBe(true);
    expect(meetsMinimum([1, 3, 99], [1, 4, 0])).toBe(false);
  });
});

describe('runtimeCandidates', () => {
  test('orders configured, node, bun, then the VS Code node fallback', () => {
    const candidates = runtimeCandidates({
      runtimePath: 'C:\\tools\\node.exe',
      vscodeNodeCommand: 'C:\\Code.exe',
    });
    expect(candidates.map((candidate) => candidate.command)).toEqual([
      'C:\\tools\\node.exe',
      'node',
      'bun',
      'C:\\Code.exe',
    ]);
    expect(candidates[3]?.env.ELECTRON_RUN_AS_NODE).toBe('1');
    expect(candidates[0]?.minimum).toBeNull();
  });

  test('skips the VS Code fallback when no executable is given', () => {
    const candidates = runtimeCandidates({});
    expect(candidates).toHaveLength(2);
  });
});

describe('selectServerRuntime', () => {
  test('picks node when it meets the floor', async () => {
    const selected = await selectServerRuntime({
      probe: probeFrom({ node: 'v22.19.0', bun: null }),
    });
    expect(selected?.command).toBe('node');
    expect(selected?.label).toContain('v22.19.0');
  });

  test('falls back to bun when node is too old', async () => {
    const selected = await selectServerRuntime({
      probe: probeFrom({ node: 'v20.11.0', bun: '1.4.5' }),
    });
    expect(selected?.command).toBe('bun');
    expect(selected?.label).toContain('1.4.5');
  });

  test('falls through to the VS Code node runtime', async () => {
    const selected = await selectServerRuntime({
      vscodeNodeCommand: 'Code.exe',
      probe: probeFrom({ node: null, bun: null, 'Code.exe': 'v22.20.0' }),
    });
    expect(selected?.command).toBe('Code.exe');
    expect(selected?.env.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  test('trusts a configured runtimePath without a version floor', async () => {
    const selected = await selectServerRuntime({
      runtimePath: '/opt/custom/node',
      probe: probeFrom({ '/opt/custom/node': 'custom build', node: 'v22.19.0', bun: '1.4.5' }),
    });
    expect(selected?.command).toBe('/opt/custom/node');
    expect(selected?.label).toContain('configured runtime');
  });

  test('skips an unrunnable configured runtime and keeps probing', async () => {
    const selected = await selectServerRuntime({
      runtimePath: '/missing/node',
      probe: probeFrom({ '/missing/node': null, node: 'v22.19.0' }),
    });
    expect(selected?.command).toBe('node');
  });

  test('returns null when nothing runs', async () => {
    const selected = await selectServerRuntime({ probe: probeFrom({}) });
    expect(selected).toBeNull();
  });

  test('skips a node that reports an unsupported version', async () => {
    const selected = await selectServerRuntime({
      probe: probeFrom({ node: 'v18.20.0', bun: '1.3.0' }),
    });
    // Both below their floors; with no VS Code fallback configured the
    // selection must fail loudly rather than spawn a doomed server.
    expect(selected).toBeNull();
  });
});
