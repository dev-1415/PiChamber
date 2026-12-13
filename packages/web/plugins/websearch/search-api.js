// Search-API backend: OpenChamber-parity web search that works with any model.
//
// The provider set, ids, environment-variable names, endpoints, request
// parameters, keyless access modes, cooldown/failover behaviour, and the
// markdown output format follow OpenCode's websearch providers
// (https://github.com/anomalyco/opencode, MIT). This implementation is written
// fresh for PiChamber — plain fetch/JSON, no Effect runtime — so only the
// contracts are OpenCode's, not the code:
//
//   tavily    REST  https://api.tavily.com/search            keyless mode
//   exa       MCP   https://mcp.exa.ai/mcp                   key in the URL
//   firecrawl MCP   https://mcp.firecrawl.dev/v2/mcp         bearer key
//   parallel  MCP   https://search.parallel.ai/mcp          bearer key, structuredContent
//   tinyfish  MCP   https://agent.tinyfish.ai/mcp            keyless mode; keyed
//             calls need the MCP initialize session handshake
//
// Keys come from the environment under the same names OpenCode uses
// (TAVILY_API_KEY, EXA_API_KEY, FIRECRAWL_API_KEY, PARALLEL_API_KEY,
// TINYFISH_API_KEY). A key's value is read at call time for its request and
// is never logged or returned.

const REQUEST_TIMEOUT_MS = 25_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_RESULTS = 8;
const DEFAULT_COOLDOWN_MS = 60_000;
const USER_AGENT = 'PiChamber-websearch/1.0';

/** OpenCode's exact no-results text. */
export const NO_RESULTS = 'No search results found. Please try a different query.';

export class SearchApiHttpError extends Error {
  constructor(status, retryAfter) {
    super(`HTTP ${status}`);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export class MissingSearchKeyError extends Error {
  constructor(providerId, envName) {
    super(`${providerId} needs ${envName}`);
    this.providerId = providerId;
    this.envName = envName;
  }
}

export class NoSearchProviderError extends Error {
  constructor() {
    super('No web search provider is available.');
  }
}

const PROVIDERS = {
  tavily: {
    name: 'Tavily',
    env: 'TAVILY_API_KEY',
    keyless: true,
    async search(query, key, signal) {
      const response = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
          ...(key ? { Authorization: `Bearer ${key}` } : { 'X-Tavily-Access-Mode': 'keyless' }),
        },
        body: JSON.stringify({ query, search_depth: 'basic', chunks_per_source: 3, max_results: MAX_RESULTS }),
        signal: requestSignal(signal),
      });
      if (!response.ok) throw new SearchApiHttpError(response.status, retryAfterOf(response));
      const data = JSON.parse(await readBoundedText(response));
      const results = Array.isArray(data?.results) ? data.results : [];
      return results
        .filter((item) => item && typeof item.url === 'string' && item.url)
        .map((item) => ({
          url: item.url,
          ...(typeof item.title === 'string' && item.title ? { title: item.title } : {}),
          ...(typeof item.content === 'string' && item.content ? { content: item.content } : {}),
          time: {},
        }));
    },
  },
  exa: {
    name: 'Exa',
    env: 'EXA_API_KEY',
    keyless: false,
    async search(query, key, signal) {
      const url = new URL('https://mcp.exa.ai/mcp');
      if (key) url.searchParams.set('exaApiKey', key);
      const result = await callMcpTool(url.toString(), 'web_search_exa', { query, numResults: MAX_RESULTS }, {}, signal);
      const content = textOf(result);
      return content ? parseExaText(content) : [];
    },
  },
  firecrawl: {
    name: 'Firecrawl',
    env: 'FIRECRAWL_API_KEY',
    keyless: false,
    async search(query, key, signal) {
      const result = await callMcpTool(
        'https://mcp.firecrawl.dev/v2/mcp',
        'firecrawl_search',
        { query, limit: MAX_RESULTS },
        key ? { Authorization: `Bearer ${key}` } : {},
        signal,
      );
      const response = jsonOf(result);
      const web = response?.data?.web;
      if (!Array.isArray(web)) return [];
      return web
        .filter((item) => item && typeof item.url === 'string' && item.url)
        .map((item) => ({
          url: item.url,
          ...(typeof item.title === 'string' && item.title ? { title: item.title } : {}),
          ...(typeof item.description === 'string' && item.description ? { content: item.description } : {}),
          time: {},
        }));
    },
  },
  parallel: {
    name: 'Parallel',
    env: 'PARALLEL_API_KEY',
    keyless: false,
    async search(query, key, signal) {
      const result = await callMcpTool(
        'https://search.parallel.ai/mcp',
        'web_search',
        { objective: query, search_queries: [query] },
        key ? { Authorization: `Bearer ${key}` } : {},
        signal,
      );
      const items = result?.structuredContent?.results;
      if (!Array.isArray(items)) return [];
      return items
        .filter((item) => item && typeof item.url === 'string' && item.url)
        .map((item) => {
          const published = item.publish_date ? Date.parse(item.publish_date) : undefined;
          return {
            url: item.url,
            ...(typeof item.title === 'string' && item.title ? { title: item.title } : {}),
            ...(Array.isArray(item.excerpts) && item.excerpts.length ? { content: item.excerpts.join('\n\n') } : {}),
            time: { ...(Number.isFinite(published) ? { published } : {}) },
          };
        });
    },
  },
  tinyfish: {
    name: 'TinyFish',
    env: 'TINYFISH_API_KEY',
    keyless: true,
    async search(query, key, signal) {
      const headers = key ? { 'X-API-Key': key } : { 'X-TinyFish-Access-Mode': 'keyless' };
      // Keyed requests are rejected without the `Mcp-Session-Id` returned by
      // `initialize`; keyless ones are not.
      if (key) headers['Mcp-Session-Id'] = await tinyFishSession(headers, signal);
      const result = await callMcpTool('https://agent.tinyfish.ai/mcp', 'search', { query }, headers, signal);
      const response = jsonOf(result);
      const items = Array.isArray(response?.results) ? response.results : [];
      return items
        .filter((item) => item && typeof item.url === 'string' && item.url)
        .map((item) => ({
          url: item.url,
          ...(typeof item.title === 'string' && item.title ? { title: item.title } : {}),
          ...(typeof item.snippet === 'string' && item.snippet ? { content: item.snippet } : {}),
          time: {},
        }));
    },
  },
};

/** The provider ids, in settings-display order. */
export const SEARCH_API_PROVIDERS = Object.freeze(Object.keys(PROVIDERS));

export const providerDisplayName = (id) => PROVIDERS[id]?.name ?? id;
export const providerEnvName = (id) => PROVIDERS[id]?.env ?? '';
export const isProviderKeyless = (id) => PROVIDERS[id]?.keyless === true;
export const hasProviderKey = (id, env = process.env) => {
  const provider = PROVIDERS[id];
  if (!provider) return false;
  const value = env[provider.env];
  return typeof value === 'string' && value.trim().length > 0;
};

/** Providers a search can actually run through: keyless, or keyed with a key. */
export const availableSearchProviders = (env = process.env) => (
  SEARCH_API_PROVIDERS.filter((id) => isProviderKeyless(id) || hasProviderKey(id, env))
);

// The key a provider runs with: its env value when set. Keyless-capable
// providers (tavily, tinyfish) use their key when one exists and fall back
// to keyless mode when it does not, like OpenCode's credential handling.
const envKey = (id, env = process.env) => {
  const provider = PROVIDERS[id];
  if (!provider) return undefined;
  const value = env[provider.env];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
};

const requestSignal = (signal) => {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
};

const retryAfterOf = (response) => {
  try {
    return response.headers?.get?.('retry-after') ?? undefined;
  } catch {
    return undefined;
  }
};

/** Read a response body up to the cap; a larger one fails like OpenCode's. */
async function readBoundedText(response) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error(`response exceeded ${MAX_RESPONSE_BYTES} bytes`);
      }
    }
  } finally {
    reader.releaseLock?.();
  }
  return text;
}

/**
 * One JSON-RPC `tools/call`, the way OpenCode's MCP helper does it: direct
 * JSON or `data: ` SSE lines, the `result` field extracted, bounded, 25 s.
 */
async function callMcpTool(url, tool, args, headers, signal) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'User-Agent': USER_AGENT,
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
    signal: requestSignal(signal),
  });
  if (!response.ok) throw new SearchApiHttpError(response.status, retryAfterOf(response));
  return parseMcpResult(await readBoundedText(response));
}

function parseMcpResult(body) {
  const parse = (payload) => {
    const trimmed = payload.trim();
    if (!trimmed.startsWith('{')) return undefined;
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && parsed.result !== undefined ? parsed.result : undefined;
    } catch {
      return undefined;
    }
  };
  const trimmed = body.trim();
  const direct = trimmed ? parse(trimmed) : undefined;
  if (direct) return direct;
  for (const line of body.split('\n')) {
    if (!line.startsWith('data: ')) continue;
    const data = parse(line.slice(6));
    if (data) return data;
  }
  return undefined;
}

const textOf = (result) => {
  const content = Array.isArray(result?.content) ? result.content : [];
  const part = content.find((item) => typeof item?.text === 'string' && item.text);
  return part?.text;
};

const jsonOf = (result) => {
  const text = textOf(result);
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** TinyFish's MCP session handshake, only for keyed requests. */
async function tinyFishSession(headers, signal) {
  const endpoint = 'https://agent.tinyfish.ai/mcp';
  const init = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'User-Agent': USER_AGENT,
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'pichamber', version: '1.0' },
      },
    }),
    signal: requestSignal(signal),
  });
  if (!init.ok) throw new SearchApiHttpError(init.status, retryAfterOf(init));
  await readBoundedText(init);
  const session = init.headers.get('mcp-session-id');
  if (!session) throw new Error('TinyFish MCP initialize did not return an Mcp-Session-Id header');
  const notification = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'User-Agent': USER_AGENT,
      ...headers,
      'Mcp-Session-Id': session,
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    signal: requestSignal(signal),
  });
  if (!notification.ok) throw new SearchApiHttpError(notification.status, retryAfterOf(notification));
  return session;
}

/** Exa's MCP text format: `URL:`/`Title:`/`Published:`/`Highlights|Text:` blocks. */
function parseExaText(text) {
  return text.split(/\n\n---\n\n/).flatMap((block) => {
    const url = block.match(/^URL:\s*(.+)$/m)?.[1]?.trim();
    if (!url) return [];
    const title = block.match(/^Title:\s*(.+)$/m)?.[1]?.trim();
    const publishedText = block.match(/^Published:\s*(.+)$/m)?.[1]?.trim();
    const published = publishedText && publishedText !== 'N/A' ? Date.parse(publishedText) : undefined;
    const content = block.match(/^(?:Highlights|Text):\s*\n?([\s\S]*)$/m)?.[1]?.trim();
    return [{
      url,
      ...(title && title !== 'N/A' ? { title } : {}),
      ...(content ? { content } : {}),
      time: { ...(Number.isFinite(published) ? { published } : {}) },
    }];
  });
}

/** OpenCode's cooldown length: `retry-after` seconds or HTTP date, else 60 s. */
export function cooldownMillis(value, now) {
  if (!value?.trim()) return DEFAULT_COOLDOWN_MS;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds >= 0 ? seconds * 1000 : DEFAULT_COOLDOWN_MS;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : DEFAULT_COOLDOWN_MS;
}

// One cooldown map per daemon process, like OpenCode's service-level map: a
// provider that rate-limited one session is skipped for the others too.
const sharedCooldowns = new Map();

const withProvider = (error, providerID) => {
  if (error && typeof error === 'object' && error.providerID === undefined) {
    try {
      error.providerID = providerID;
    } catch {
      // A frozen error keeps its own shape; the message still names the status.
    }
  }
  return error;
};

const pickProvider = (available, affinity, cooldowns, attempted) => {
  // Session affinity: keep the session's provider until it is cooling down,
  // already tried this query, or no longer available — OpenCode's stickiness.
  const current = affinity.provider !== undefined && available.includes(affinity.provider)
    ? affinity.provider
    : undefined;
  if (current && !cooldowns.has(current) && !attempted.has(current)) return current;
  const pool = available.filter((id) => !cooldowns.has(id) && !attempted.has(id));
  if (pool.length === 0) return undefined;
  const picked = pool[Math.floor(Math.random() * pool.length)];
  affinity.provider = picked;
  return picked;
};

/**
 * One search through the search-API providers.
 *
 * `selection` is `'random'` (session affinity, 429 cooldowns, failover across
 * the not-yet-tried available providers — OpenCode's query loop) or one
 * provider id (no failover; its errors surface directly). Throws
 * `SearchApiHttpError` (with `status`/`retryAfter`), `MissingSearchKeyError`,
 * or `NoSearchProviderError`.
 */
export async function querySearchApi({
  selection,
  query,
  env = process.env,
  signal,
  affinity = { provider: undefined },
  cooldowns = sharedCooldowns,
  onProvider,
}) {
  if (selection !== 'random' && !Object.hasOwn(PROVIDERS, selection)) {
    throw new NoSearchProviderError();
  }
  if (selection !== 'random') {
    if (!isProviderKeyless(selection) && !hasProviderKey(selection, env)) {
      throw new MissingSearchKeyError(selection, providerEnvName(selection));
    }
    onProvider?.(selection);
    try {
      const results = await PROVIDERS[selection].search(query, envKey(selection, env), signal);
      return { providerID: selection, results };
    } catch (error) {
      throw withProvider(error, selection);
    }
  }

  const attempted = new Set();
  let lastError;
  for (;;) {
    const now = Date.now();
    for (const [id, cooldown] of [...cooldowns]) {
      if (cooldown.until <= now || !Object.hasOwn(PROVIDERS, id)) cooldowns.delete(id);
    }
    const available = availableSearchProviders(env);
    const id = pickProvider(available, affinity, cooldowns, attempted);
    if (!id) {
      if (lastError) throw lastError;
      throw new NoSearchProviderError();
    }
    attempted.add(id);
    onProvider?.(id);
    try {
      const results = await PROVIDERS[id].search(query, envKey(id, env), signal);
      return { providerID: id, results };
    } catch (error) {
      if (error instanceof SearchApiHttpError && error.status === 429) {
        const cooldown = {
          until: Date.now() + cooldownMillis(error.retryAfter, Date.now()),
          error: withProvider(error, id),
        };
        cooldowns.set(id, cooldown);
        lastError = cooldown.error;
        continue;
      }
      throw withProvider(error, id);
    }
  }
}

/** OpenCode's exact tool-output markdown for a result list. */
export function formatSearchResults(results) {
  const list = Array.isArray(results) ? results : [];
  if (list.length === 0) return NO_RESULTS;
  return list
    .map((result) => {
      const title = result.title ?? result.url;
      const published = result.time?.published
        ? `\nPublished: ${new Date(result.time.published).toISOString()}`
        : '';
      return `## [${title}](${result.url})${published}${result.content ? `\n\n${result.content}` : ''}`;
    })
    .join('\n\n');
}
