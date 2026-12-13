// The Web Search wrapper: consent gating, the session switch, provider
// selection, and OpenCode's error mapping. The search itself is exercised in
// search-api.test.js; here fetch is stubbed so the wrapper's routing to a
// provider is what gets checked.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import websearchDefault, {
  createConsentGate,
  createWebsearchExtension,
  DEFAULT_STATE,
  declinedResult,
  disabledResult,
  searchApiErrorResult,
  TOOL_NAMES,
  WEB_SEARCH_TOOL,
} from './extension.js';
import { parsePluginPackage } from '../../server/lib/plugins/manifest.js';

const websearch = createWebsearchExtension();

const createFakePi = (initialActive = []) => {
  const tools = new Map();
  const events = new Map();
  let active = [...initialActive];
  const pi = {
    registerTool: (tool) => { tools.set(tool.name, tool); },
    on: (event, handler) => {
      const handlers = events.get(event) ?? [];
      handlers.push(handler);
      events.set(event, handlers);
    },
    getActiveTools: () => [...active],
    setActiveTools: (next) => { active = [...next]; },
    getThinkingLevel: () => 'off',
    fire: (event, payload, ctx) => {
      for (const handler of events.get(event) ?? []) handler(payload, ctx);
    },
  };
  return { pi, tools, getActive: () => active };
};

const createFakePlugin = (state = { on: true }) => {
  const listeners = [];
  const plugin = {
    id: 'websearch',
    state: () => state,
    onStateChange: (listener) => {
      listeners.push(listener);
      return () => {};
    },
    fireStateChange: () => {
      for (const listener of listeners) listener();
    },
    setState: (next) => { state = next; },
  };
  return plugin;
};

// Real tool contexts always carry `ui`; the no-UI case overrides it.
const createFakeCtx = (extra = {}) => ({
  cwd: '/repo',
  sessionManager: { getSessionId: () => 'session-1' },
  ui: {},
  ...extra,
});

const textOf = (result) => result.content.map((part) => part.text).join('\n');

const tavilyResponse = (results = [
  { title: 'Pi docs', url: 'https://pi.dev/docs', content: 'Everything about pi.' },
]) => new Response(JSON.stringify({ query: 'q', results }), {
  status: 200,
  headers: { 'Content-Type': 'application/json' },
});

let previousPichamber;

beforeEach(() => {
  previousPichamber = globalThis.pichamber;
  // Keyless providers only: no search API keys in the test environment.
  delete process.env.EXA_API_KEY;
  delete process.env.FIRECRAWL_API_KEY;
  delete process.env.PARALLEL_API_KEY;
  delete process.env.TAVILY_API_KEY;
  delete process.env.TINYFISH_API_KEY;
});

afterEach(() => {
  if (previousPichamber === undefined) delete globalThis.pichamber;
  else globalThis.pichamber = previousPichamber;
  vi.restoreAllMocks();
});

describe('websearch manifest', () => {
  it('parses from its package.json and ships disabled', async () => {
    const dir = fileURLToPath(new URL('.', import.meta.url));
    const manifest = parsePluginPackage(JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')), { packageDir: dir, bundled: true });
    expect(manifest.id).toBe('websearch');
    expect(manifest.defaultEnabled).toBe(false);
    expect(manifest.replaceable).toBe(true);
    expect(manifest.stateSchema.on).toMatchObject({ type: 'boolean', scope: 'global', default: true });
    expect(manifest.stateSchema.provider).toMatchObject({ type: 'enum', scope: 'global', default: 'random' });
    expect(manifest.stateSchema.provider.options.map((option) => option.value)).toEqual([
      'random', 'tavily', 'exa', 'firecrawl', 'parallel', 'tinyfish',
    ]);
    expect(manifest.contributes.composerToggles).toEqual([
      { id: 'websearch', state: 'on', label: 'Web search', icon: 'search', description: 'Let the agent search the web' },
    ]);
    expect(manifest.contributes.settings).toEqual(['provider']);
  });
});

describe('websearch registration', () => {
  it('exports the factory as its default', () => {
    expect(typeof websearchDefault).toBe('function');
    expect(DEFAULT_STATE).toEqual({ on: true, provider: 'random' });
    expect(TOOL_NAMES).toEqual([WEB_SEARCH_TOOL]);
  });

  it('registers the query-only tool with OpenCode description shape', () => {
    const { pi, tools } = createFakePi();
    websearch(pi, createFakePlugin());
    expect([...tools.keys()]).toEqual([WEB_SEARCH_TOOL]);
    const search = tools.get(WEB_SEARCH_TOOL);
    expect(search.parameters).toEqual({
      type: 'object',
      properties: { query: { type: 'string', description: 'Websearch query' } },
      required: ['query'],
    });
    expect(search.description).toContain('Search the web');
    expect(search.description).toContain(`The current year is ${new Date().getFullYear()}`);
  });

  it('adds its tool to the active set at session start and keeps the rest', () => {
    const { pi, getActive } = createFakePi(['read', 'bash']);
    websearch(pi, createFakePlugin());
    pi.fire('session_start', {}, createFakeCtx());
    expect(getActive()).toEqual(['read', 'bash', WEB_SEARCH_TOOL]);
  });
});

describe('websearch session switch', () => {
  it('removes its tool when the switch goes off and re-adds it when it returns', () => {
    const { pi, getActive } = createFakePi(['read']);
    const plugin = createFakePlugin();
    websearch(pi, plugin);
    pi.fire('session_start', {}, createFakeCtx());
    plugin.setState({ on: false });
    plugin.fireStateChange();
    expect(getActive()).toEqual(['read']);
    plugin.setState({ on: true });
    plugin.fireStateChange();
    expect(getActive()).toEqual(['read', WEB_SEARCH_TOOL]);
  });

  it('reports a switched-off call without asking for consent', async () => {
    const { pi, tools } = createFakePi();
    websearch(pi, createFakePlugin({ on: false }));
    const choose = vi.fn();
    globalThis.pichamber = { choose };
    const result = await tools.get(WEB_SEARCH_TOOL).execute('call-1', { query: 'q' }, undefined, undefined, createFakeCtx());
    expect(textOf(result)).toBe(textOf(disabledResult()));
    expect(choose).not.toHaveBeenCalled();
  });
});

describe('websearch consent gate', () => {
  const setup = (chooseImpl, state = { on: true, provider: 'tavily' }) => {
    globalThis.pichamber = { choose: chooseImpl };
    globalThis.fetch = vi.fn(async () => tavilyResponse());
    const { pi, tools } = createFakePi();
    websearch(pi, createFakePlugin(state));
    return { pi, tools };
  };

  it('asks once per session and searches after an allow', async () => {
    const choose = vi.fn(async () => ({ id: 'allow' }));
    const { tools } = setup(choose);
    const ctx = createFakeCtx();
    const first = await tools.get(WEB_SEARCH_TOOL).execute('call-1', { query: 'latest news' }, undefined, undefined, ctx);
    expect(first.details.provider).toBe('tavily');
    expect(textOf(first)).toContain('## [Pi docs](https://pi.dev/docs)');
    expect(textOf(first)).toContain('Everything about pi.');
    const second = await tools.get(WEB_SEARCH_TOOL).execute('call-2', { query: 'more' }, undefined, undefined, ctx);
    expect(second.details.provider).toBe('tavily');
    // The session is asked once, and the question sits beside the tool call.
    expect(choose).toHaveBeenCalledTimes(1);
    expect(choose.mock.calls[0][1]).toBe('Allow web search?');
    expect(choose.mock.calls[0][3]).toMatchObject({ toolCallId: 'call-1' });
  });

  it('treats a denial and a dismissal as declined for the rest of the session', async () => {
    for (const answer of [{ id: 'deny' }, undefined]) {
      const choose = vi.fn(async () => answer);
      const { tools } = setup(choose);
      const ctx = createFakeCtx();
      const first = await tools.get(WEB_SEARCH_TOOL).execute('call-1', { query: 'q' }, undefined, undefined, ctx);
      expect(textOf(first)).toBe(textOf(declinedResult()));
      const second = await tools.get(WEB_SEARCH_TOOL).execute('call-2', { query: 'q' }, undefined, undefined, ctx);
      expect(textOf(second)).toBe(textOf(declinedResult()));
      expect(choose).toHaveBeenCalledTimes(1);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }
  });

  it('falls back to Pi confirm without the PiChamber API, and never blocks without any UI', async () => {
    delete globalThis.pichamber;
    globalThis.fetch = vi.fn(async () => tavilyResponse());
    // Consent is cached per runtime, so allow and deny need separate sessions.
    const allowedPi = createFakePi();
    websearch(allowedPi.pi, createFakePlugin({ on: true, provider: 'tavily' }));
    const allowed = await allowedPi.tools.get(WEB_SEARCH_TOOL).execute('call-1', { query: 'q' }, undefined, undefined, createFakeCtx({ ui: { confirm: vi.fn(async () => true) } }));
    expect(allowed.details.provider).toBe('tavily');

    const declinedPi = createFakePi();
    websearch(declinedPi.pi, createFakePlugin({ on: true, provider: 'tavily' }));
    const declined = await declinedPi.tools.get(WEB_SEARCH_TOOL).execute('call-1', { query: 'q' }, undefined, undefined, createFakeCtx({ ui: { confirm: vi.fn(async () => false) } }));
    expect(textOf(declined)).toBe(textOf(declinedResult()));

    // No pichamber API and no ui at all: loading the plugin is the approval.
    const { pi: barePi, tools: bareTools } = createFakePi();
    websearch(barePi, createFakePlugin({ on: true, provider: 'tavily' }));
    const bare = await bareTools.get(WEB_SEARCH_TOOL).execute('call-1', { query: 'q' }, undefined, undefined, createFakeCtx({ ui: undefined }));
    expect(bare.details.provider).toBe('tavily');
  });

  it('caches one answer in the gate unit', async () => {
    const choose = vi.fn(async () => ({ id: 'allow' }));
    globalThis.pichamber = { choose };
    const gate = createConsentGate();
    const ctx = createFakeCtx({ ui: {} });
    expect(await gate(ctx, 'call-1')).toBe(true);
    expect(await gate(ctx, 'call-2')).toBe(true);
    expect(choose).toHaveBeenCalledTimes(1);
  });
});

describe('websearch provider selection', () => {
  it('random picks an available provider and keeps the session on it', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const fetchStub = vi.fn(async (url) => {
      expect(String(url)).toContain('api.tavily.com');
      return tavilyResponse();
    });
    globalThis.fetch = fetchStub;
    const { pi, tools } = createFakePi();
    websearch(pi, createFakePlugin({ on: true, provider: 'random' }));
    const ctx = createFakeCtx({ ui: { confirm: undefined } });
    globalThis.pichamber = undefined;
    const first = await tools.get(WEB_SEARCH_TOOL).execute('call-1', { query: 'q' }, undefined, undefined, ctx);
    expect(first.details.provider).toBe('tavily');
    const second = await tools.get(WEB_SEARCH_TOOL).execute('call-2', { query: 'q2' }, undefined, undefined, ctx);
    expect(second.details.provider).toBe('tavily');
    expect(fetchStub).toHaveBeenCalledTimes(2);
  });

  it('an invalid stored value falls back to random', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    globalThis.pichamber = undefined;
    globalThis.fetch = vi.fn(async () => tavilyResponse());
    const { pi, tools } = createFakePi();
    websearch(pi, createFakePlugin({ on: true, provider: 'nonsense' }));
    const result = await tools.get(WEB_SEARCH_TOOL).execute('call-1', { query: 'q' }, undefined, undefined, createFakeCtx());
    expect(result.details.provider).toBe('tavily');
  });

  it('names the missing key when a keyed provider is selected without one', async () => {
    globalThis.pichamber = undefined;
    globalThis.fetch = vi.fn(async () => {
      throw new Error('must not fetch without a key');
    });
    const { pi, tools } = createFakePi();
    websearch(pi, createFakePlugin({ on: true, provider: 'exa' }));
    const result = await tools.get(WEB_SEARCH_TOOL).execute('call-1', { query: 'q' }, undefined, undefined, createFakeCtx());
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Exa needs EXA_API_KEY');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('maps provider failures the way OpenCode does', () => {
    expect(textOf(searchApiErrorResult({ status: 429 }, 'q'))).toBe('Web search rate limited (HTTP 429)');
    expect(textOf(searchApiErrorResult({ status: 401 }, 'q'))).toBe('Web search authentication failed (HTTP 401)');
    expect(textOf(searchApiErrorResult({ status: 503 }, 'q'))).toBe('Web search request failed (HTTP 503)');
    expect(textOf(searchApiErrorResult(new Error('boom'), 'pi releases'))).toBe('Unable to search the web for pi releases');
    expect(searchApiErrorResult({ providerID: 'tavily', status: 429 }, 'q').details).toMatchObject({ error: 'search_failed', provider: 'tavily' });
  });
});
