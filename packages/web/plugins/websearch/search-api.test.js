// The search-API backend: OpenCode's provider contracts in plain fetch/JSON.
// Every provider is exercised through a stubbed fetch with real Response
// objects, so request shapes and parsing are checked against the wire
// formats OpenCode uses.

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  availableSearchProviders,
  cooldownMillis,
  formatSearchResults,
  hasProviderKey,
  isProviderKeyless,
  MissingSearchKeyError,
  NO_RESULTS,
  querySearchApi,
  SearchApiHttpError,
} from './search-api.js';

const ENV_WITHOUT_KEYS = {};
const ENV_WITH_ALL_KEYS = {
  TAVILY_API_KEY: 'tvly-test',
  EXA_API_KEY: 'exa-test',
  FIRECRAWL_API_KEY: 'fc-test',
  PARALLEL_API_KEY: 'par-test',
  TINYFISH_API_KEY: 'tf-test',
};

const jsonResponse = (data, { status = 200, headers = {} } = {}) => (
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } })
);

const mcpTextResponse = (text, { status = 200 } = {}) => (
  new Response(JSON.stringify({ result: { content: [{ type: 'text', text }] } }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
);

let fetchStub;

const stubFetch = (impl) => {
  fetchStub = vi.fn(async (url, options) => {
    const response = await impl(String(url), options || {});
    return response;
  });
  globalThis.fetch = fetchStub;
  return fetchStub;
};

afterEach(() => {
  vi.restoreAllMocks();
  delete globalThis.fetch;
});

describe('search-api provider table', () => {
  it('knows the keyless providers and their env names', () => {
    expect(isProviderKeyless('tavily')).toBe(true);
    expect(isProviderKeyless('tinyfish')).toBe(true);
    expect(isProviderKeyless('exa')).toBe(false);
    expect(hasProviderKey('exa', ENV_WITHOUT_KEYS)).toBe(false);
    expect(hasProviderKey('exa', ENV_WITH_ALL_KEYS)).toBe(true);
    expect(hasProviderKey('exa', { EXA_API_KEY: '  ' })).toBe(false);
    expect(availableSearchProviders(ENV_WITHOUT_KEYS)).toEqual(['tavily', 'tinyfish']);
    expect(availableSearchProviders(ENV_WITH_ALL_KEYS).length).toBe(5);
  });
});

describe('search-api output format', () => {
  it('matches OpenCode markdown exactly', () => {
    const text = formatSearchResults([
      { url: 'https://a.test/one', title: 'One', content: 'First body.', time: { published: Date.UTC(2026, 0, 2, 3, 4, 5) } },
      { url: 'https://b.test/two', time: {} },
    ]);
    expect(text).toBe(
      '## [One](https://a.test/one)\n'
      + `Published: ${new Date(Date.UTC(2026, 0, 2, 3, 4, 5)).toISOString()}\n\n`
      + 'First body.\n\n'
      + '## [https://b.test/two](https://b.test/two)',
    );
  });

  it('answers the no-results text like OpenCode', () => {
    expect(formatSearchResults([])).toBe(NO_RESULTS);
    expect(NO_RESULTS).toBe('No search results found. Please try a different query.');
  });
});

describe('search-api cooldown', () => {
  it('reads retry-after seconds or a date, defaulting to 60s', () => {
    const now = Date.now();
    expect(cooldownMillis(undefined, now)).toBe(60_000);
    expect(cooldownMillis('30', now)).toBe(30_000);
    expect(cooldownMillis('-5', now)).toBe(60_000);
    const date = new Date(now + 90_000).toUTCString();
    expect(cooldownMillis(date, now)).toBeGreaterThan(60_000);
    expect(cooldownMillis('not-a-date', now)).toBe(60_000);
  });
});

describe('search-api providers', () => {
  it('tavily sends the keyless access header without a key', async () => {
    stubFetch(async (url, options) => {
      expect(url).toBe('https://api.tavily.com/search');
      const headers = options.headers || {};
      expect(headers['X-Tavily-Access-Mode']).toBe('keyless');
      expect(headers.Authorization).toBeUndefined();
      expect(JSON.parse(options.body)).toEqual({
        query: 'pi releases',
        search_depth: 'basic',
        chunks_per_source: 3,
        max_results: 8,
      });
      return jsonResponse({
        results: [
          { title: 'Pi', url: 'https://pi.dev', content: 'Everything.' },
          { title: null, url: 42 },
        ],
      });
    });
    const outcome = await querySearchApi({ selection: 'tavily', query: 'pi releases', env: ENV_WITHOUT_KEYS });
    expect(outcome.providerID).toBe('tavily');
    expect(outcome.results).toEqual([
      { url: 'https://pi.dev', title: 'Pi', content: 'Everything.', time: {} },
    ]);
  });

  it('tavily sends the bearer key when one is set', async () => {
    stubFetch(async (url, options) => {
      expect(options.headers.Authorization).toBe('Bearer tvly-test');
      expect(options.headers['X-Tavily-Access-Mode']).toBeUndefined();
      return jsonResponse({ results: [] });
    });
    const outcome = await querySearchApi({ selection: 'tavily', query: 'q', env: ENV_WITH_ALL_KEYS });
    expect(outcome.results).toEqual([]);
    expect(formatSearchResults(outcome.results)).toBe(NO_RESULTS);
  });

  it('exa passes the key in the URL and parses its text blocks', async () => {
    stubFetch(async (url, options) => {
      const parsed = new URL(url);
      expect(parsed.origin + parsed.pathname).toBe('https://mcp.exa.ai/mcp');
      expect(parsed.searchParams.get('exaApiKey')).toBe('exa-test');
      const body = JSON.parse(options.body);
      expect(body).toMatchObject({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'web_search_exa', arguments: { query: 'pi', numResults: 8 } } });
      return mcpTextResponse(
        'Title: Pi\nURL: https://pi.dev\nPublished: 2026-01-02\nHighlights:\nAll about pi.\n\n---\n\n'
        + 'Title: N/A\nURL: https://other.dev\nPublished: N/A\nText:\nBody only.',
      );
    });
    const outcome = await querySearchApi({ selection: 'exa', query: 'pi', env: ENV_WITH_ALL_KEYS });
    expect(outcome.results).toEqual([
      {
        url: 'https://pi.dev',
        title: 'Pi',
        content: 'All about pi.',
        time: { published: Date.parse('2026-01-02') },
      },
      { url: 'https://other.dev', content: 'Body only.', time: {} },
    ]);
  });

  it('firecrawl sends the bearer key and parses data.web, SSE line included', async () => {
    stubFetch(async (url, options) => {
      expect(url).toBe('https://mcp.firecrawl.dev/v2/mcp');
      expect(options.headers.Authorization).toBe('Bearer fc-test');
      const body = JSON.parse(options.body);
      expect(body.params).toMatchObject({ name: 'firecrawl_search', arguments: { query: 'pi', limit: 8 } });
      // OpenCode's MCP helper also accepts `data: ` SSE lines.
      return new Response(`data: ${JSON.stringify({
        result: {
          content: [{
            type: 'text',
            text: JSON.stringify({ success: true, data: { web: [{ url: 'https://fc.dev', title: 'FC', description: 'Desc' }] } }),
          }],
        },
      })}\n\n`, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });
    const outcome = await querySearchApi({ selection: 'firecrawl', query: 'pi', env: ENV_WITH_ALL_KEYS });
    expect(outcome.results).toEqual([
      { url: 'https://fc.dev', title: 'FC', content: 'Desc', time: {} },
    ]);
  });

  it('parallel reads structuredContent, excerpts, and publish_date', async () => {
    stubFetch(async (url, options) => {
      expect(url).toBe('https://search.parallel.ai/mcp');
      expect(options.headers.Authorization).toBe('Bearer par-test');
      const body = JSON.parse(options.body);
      expect(body.params).toMatchObject({ name: 'web_search', arguments: { objective: 'pi', search_queries: ['pi'] } });
      return new Response(JSON.stringify({
        result: {
          content: [],
          structuredContent: {
            search_id: 's-1',
            results: [{ url: 'https://par.dev', title: 'P', publish_date: '2026-02-03T04:05:06Z', excerpts: ['One.', 'Two.'] }],
            session_id: 'sess',
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const outcome = await querySearchApi({ selection: 'parallel', query: 'pi', env: ENV_WITH_ALL_KEYS });
    expect(outcome.results).toEqual([
      {
        url: 'https://par.dev',
        title: 'P',
        content: 'One.\n\nTwo.',
        time: { published: Date.parse('2026-02-03T04:05:06Z') },
      },
    ]);
  });

  it('tinyfish runs keyless without the initialize handshake', async () => {
    const urls = [];
    stubFetch(async (url, options) => {
      urls.push(url);
      expect(url).toBe('https://agent.tinyfish.ai/mcp');
      expect(options.headers['X-TinyFish-Access-Mode']).toBe('keyless');
      expect(options.headers['Mcp-Session-Id']).toBeUndefined();
      const body = JSON.parse(options.body);
      expect(body).toMatchObject({ method: 'tools/call', params: { name: 'search', arguments: { query: 'pi' } } });
      return mcpTextResponse(JSON.stringify({ results: [{ url: 'https://tf.dev', title: 'TF', snippet: 'Snip' }] }));
    });
    const outcome = await querySearchApi({ selection: 'tinyfish', query: 'pi', env: ENV_WITHOUT_KEYS });
    expect(urls).toEqual(['https://agent.tinyfish.ai/mcp']);
    expect(outcome.results).toEqual([
      { url: 'https://tf.dev', title: 'TF', content: 'Snip', time: {} },
    ]);
  });

  it('tinyfish handshakes for keyed requests and carries the session header', async () => {
    const calls = [];
    stubFetch(async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ method: body.method, headers: { ...options.headers } });
      if (body.method === 'initialize') {
        return new Response(JSON.stringify({ result: { protocolVersion: '2025-06-18' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-9' },
        });
      }
      if (body.method === 'notifications/initialized') {
        expect(options.headers['Mcp-Session-Id']).toBe('sess-9');
        return new Response(null, { status: 202 });
      }
      expect(options.headers['X-API-Key']).toBe('tf-test');
      expect(options.headers['Mcp-Session-Id']).toBe('sess-9');
      return mcpTextResponse(JSON.stringify({ results: [{ url: 'https://tf.dev/keyed', title: 'K' }] }));
    });
    const outcome = await querySearchApi({ selection: 'tinyfish', query: 'pi', env: ENV_WITH_ALL_KEYS });
    expect(calls.map((call) => call.method)).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
    expect(outcome.results).toEqual([{ url: 'https://tf.dev/keyed', title: 'K', time: {} }]);
  });
});

describe('search-api selection', () => {
  it('refuses a keyed provider without its key before fetching', async () => {
    stubFetch(async () => {
      throw new Error('must not fetch');
    });
    await expect(querySearchApi({ selection: 'exa', query: 'q', env: ENV_WITHOUT_KEYS }))
      .rejects.toBeInstanceOf(MissingSearchKeyError);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('refuses an unknown selection', async () => {
    stubFetch(async () => jsonResponse({}));
    await expect(querySearchApi({ selection: 'nope', query: 'q', env: ENV_WITH_ALL_KEYS }))
      .rejects.toThrow('No web search provider');
  });

  it('keeps session affinity until the provider rate-limits, then fails over', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    const cooldowns = new Map();
    const asked = [];
    stubFetch(async (url) => {
      asked.push(url);
      if (url.includes('api.tavily.com')) {
        return new Response(JSON.stringify({ error: 'rate limited' }), { status: 429, headers: { 'retry-after': '30' } });
      }
      return mcpTextResponse(JSON.stringify({ results: [{ url: 'https://tf.dev', title: 'TF' }] }));
    });
    const affinity = { provider: undefined };
    const first = await querySearchApi({
      selection: 'random', query: 'q', env: ENV_WITHOUT_KEYS, affinity, cooldowns,
    });
    // Math.random 0 picks the first available: tavily, which rate-limits.
    expect(first.providerID).toBe('tinyfish');
    expect(affinity.provider).toBe('tinyfish');
    expect(cooldowns.get('tavily').until - Date.now()).toBeGreaterThan(25_000);
    // The next search keeps the session's provider (tinyfish), one call only.
    const before = asked.length;
    const second = await querySearchApi({
      selection: 'random', query: 'q2', env: ENV_WITHOUT_KEYS, affinity, cooldowns,
    });
    expect(second.providerID).toBe('tinyfish');
    expect(asked.length).toBe(before + 1);
    random.mockRestore();
  });

  it('attaches the provider id to failures and maps HTTP statuses', async () => {
    stubFetch(async (url) => {
      if (url.includes('api.tavily.com')) {
        return new Response(null, { status: 429, headers: { 'retry-after': '5' } });
      }
      return mcpTextResponse('{}');
    });
    // Random with a cooling-down provider exhausted: the last error surfaces.
    const cooldowns = new Map([['tinyfish', { until: Date.now() + 60_000, error: null }]]);
    const error = await querySearchApi({
      selection: 'random', query: 'q', env: ENV_WITHOUT_KEYS, cooldowns,
    }).catch((thrown) => thrown);
    expect(error).toBeInstanceOf(SearchApiHttpError);
    expect(error.status).toBe(429);
    expect(error.providerID).toBe('tavily');
  });
});
