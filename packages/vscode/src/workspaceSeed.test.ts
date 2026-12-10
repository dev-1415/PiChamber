// Workspace settings seeding: the read-modify-write PUT contract (lastDirectory
// plus project registration), per-server dedupe, and failure tolerance.
import { describe, expect, test } from 'bun:test';
import { createWorkspaceSettingsSeeder, type WorkspaceSeedRequest } from './workspaceSeed';

interface CapturedCall {
  url: string;
  init: RequestInit;
}

const makeFetcher = (
  responses: Array<{ status: number; body?: string } | Error>,
): { fetchImpl: typeof fetch; calls: CapturedCall[] } => {
  const calls: CapturedCall[] = [];
  let index = 0;
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses[Math.min(index, responses.length - 1)];
    index += 1;
    if (next instanceof Error) throw next;
    return new Response(next.body ?? '{}', { status: next.status });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
};

const request: WorkspaceSeedRequest = {
  proxyOrigin: 'http://127.0.0.1:9',
  workspaceRoot: 'C:/ws/project',
  serverUrl: 'http://127.0.0.1:8',
};

const putBodyOf = (calls: CapturedCall[]): Record<string, unknown> => {
  const put = calls.find((call) => call.init.method === 'PUT');
  return JSON.parse(String(put?.init.body)) as Record<string, unknown>;
};

describe('createWorkspaceSettingsSeeder', () => {
  test('PUTs the workspace root as lastDirectory and registers it as a project', async () => {
    const { fetchImpl, calls } = makeFetcher([{ status: 200 }]);
    const seeder = createWorkspaceSettingsSeeder(fetchImpl);
    expect(await seeder.seedIfNeeded(request)).toBe(true);
    // One read-modify-write cycle: GET the settings, then PUT the patch.
    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe('http://127.0.0.1:9/api/pi/ui-settings');
    expect(calls[0]?.init.method).toBeUndefined();
    expect(calls[1]?.init.method).toBe('PUT');
    const body = putBodyOf(calls);
    expect(body.lastDirectory).toBe('C:/ws/project');
    expect(body.projects).toEqual([{ path: 'C:/ws/project' }]);
  });

  test('keeps an existing project entry for the workspace root untouched', async () => {
    const existing = JSON.stringify({ projects: [{ path: 'c:\\ws\\project', label: 'Mine' }] });
    const { fetchImpl, calls } = makeFetcher([{ status: 200, body: existing }]);
    const seeder = createWorkspaceSettingsSeeder(fetchImpl);
    expect(await seeder.seedIfNeeded(request)).toBe(true);
    // Already registered: the partial patch omits `projects` entirely, so the
    // user's entry (label, icon, order) survives the seed.
    const body = putBodyOf(calls);
    expect(body.lastDirectory).toBe('C:/ws/project');
    expect(body.projects).toBeUndefined();
  });

  test("appends to the user's existing projects without reordering them", async () => {
    const existing = JSON.stringify({ projects: [{ path: 'D:/other' }] });
    const { fetchImpl, calls } = makeFetcher([{ status: 200, body: existing }]);
    const seeder = createWorkspaceSettingsSeeder(fetchImpl);
    expect(await seeder.seedIfNeeded(request)).toBe(true);
    expect(putBodyOf(calls).projects).toEqual([
      { path: 'D:/other' },
      { path: 'C:/ws/project' },
    ]);
  });

  test('a failed settings read skips registration but still seeds lastDirectory', async () => {
    const { fetchImpl, calls } = makeFetcher([new Error('read down'), { status: 200 }]);
    const seeder = createWorkspaceSettingsSeeder(fetchImpl);
    expect(await seeder.seedIfNeeded(request)).toBe(true);
    const body = putBodyOf(calls);
    expect(body.lastDirectory).toBe('C:/ws/project');
    expect(body.projects).toBeUndefined();
  });

  test('dedupes per server and workspace root', async () => {
    const { fetchImpl, calls } = makeFetcher([{ status: 200 }]);
    const seeder = createWorkspaceSettingsSeeder(fetchImpl);
    await seeder.seedIfNeeded(request);
    await seeder.seedIfNeeded(request);
    expect(calls).toHaveLength(2);
    // A different workspace re-seeds.
    await seeder.seedIfNeeded({ ...request, workspaceRoot: 'C:/other' });
    expect(calls).toHaveLength(4);
    // A different server re-seeds even for the same root.
    await seeder.seedIfNeeded({ ...request, serverUrl: 'http://127.0.0.1:7' });
    expect(calls).toHaveLength(6);
  });

  test('treats a rejected PUT as a failure without deduping', async () => {
    const failing = makeFetcher([{ status: 200 }, { status: 500 }]);
    const seeder = createWorkspaceSettingsSeeder(failing.fetchImpl);
    expect(await seeder.seedIfNeeded(request)).toBe(false);
    // The next cycle retries (nothing was confirmed seeded).
    expect(await seeder.seedIfNeeded(request)).toBe(false);
    expect(failing.calls).toHaveLength(4);

    const throwing = makeFetcher([new Error('network down')]);
    const seeder2 = createWorkspaceSettingsSeeder(throwing.fetchImpl);
    expect(await seeder2.seedIfNeeded(request)).toBe(false);
  });
});