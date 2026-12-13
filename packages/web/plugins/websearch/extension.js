// Web Search: the PiChamber half of the OpenChamber-parity port. The search
// itself lives in search-api.js, whose provider contracts follow OpenCode's
// websearch providers (MIT): Tavily, Exa, Firecrawl, Parallel, TinyFish —
// Tavily and TinyFish also run keyless, so search works with any model and
// no API keys. Search is model-independent: it never rides the conversation
// model's provider, so an `openai-completions` gateway searches like anything
// else.
//
// This wrapper owns the PiChamber side: the tool registration, the
// per-session consent question, the session switch, and the provider
// selection state. The consent answer lives in this runtime only: a new
// session asks again. Dismissing the question counts as "not now" — the safe
// reading of no answer — and the session stays declined until it ends. Off
// is the plugin switch itself.

import {
  formatSearchResults,
  MissingSearchKeyError,
  NoSearchProviderError,
  providerDisplayName,
  providerEnvName,
  querySearchApi,
  SEARCH_API_PROVIDERS,
} from './search-api.js';

export const WEB_SEARCH_TOOL = 'web_search';
export const TOOL_NAMES = [WEB_SEARCH_TOOL];
export const DEFAULT_STATE = Object.freeze({ on: true, provider: 'random' });

const CONSENT_TITLE = 'Allow web search?';
const CONSENT_MESSAGE = 'Allow PiChamber to search the web for up-to-date information? Searches go through a search provider (Tavily, Exa, Firecrawl, Parallel, or TinyFish) and may count against that provider\'s quota. A new session asks again.';

/** OpenCode's input schema: the query, nothing else. */
const WebSearchSchema = {
  type: 'object',
  properties: {
    query: { type: 'string', description: 'Websearch query' },
  },
  required: ['query'],
};

const sessionIdOf = (ctx) => {
  try {
    const id = ctx?.sessionManager?.getSessionId?.();
    return typeof id === 'string' && id.length > 0 ? id : undefined;
  } catch {
    return undefined;
  }
};

export const declinedResult = () => ({
  content: [{
    type: 'text',
    text: 'The user declined web search for this session. Do not retry it; answer without the web, or tell the user they can allow web search with the Web search switch.',
  }],
  details: { error: 'declined_by_user' },
});

export const disabledResult = () => ({
  content: [{
    type: 'text',
    text: 'Web search is switched off for this session. Tell the user they can turn it on with the Web search switch.',
  }],
  details: { error: 'disabled' },
});

/** OpenCode's error mapping for a failed search request. */
export const searchApiErrorResult = (error, query) => {
  const status = error?.status;
  let text;
  if (error instanceof MissingSearchKeyError) {
    text = `${providerDisplayName(error.providerId)} needs ${error.envName} — set it in the environment where PiChamber runs and restart it, or pick Random instead.`;
  } else if (status === 429) {
    text = 'Web search rate limited (HTTP 429)';
  } else if (status === 401) {
    text = 'Web search authentication failed (HTTP 401)';
  } else if (status !== undefined) {
    text = `Web search request failed (HTTP ${status})`;
  } else if (error instanceof NoSearchProviderError) {
    text = 'No web search provider is available. Set a search API key (TAVILY_API_KEY, EXA_API_KEY, FIRECRAWL_API_KEY, PARALLEL_API_KEY, or TINYFISH_API_KEY), or wait for a rate-limited provider to cool down.';
  } else {
    text = `Unable to search the web for ${query}`;
  }
  return {
    content: [{ type: 'text', text }],
    details: { error: 'search_failed', ...(error?.providerID ? { provider: error.providerID } : {}) },
    isError: true,
  };
};

/**
 * The per-session consent gate, OpenCode's "Allow search via …" question:
 * asked once however many times the tool fires, and every later call reuses
 * the answer. Plain Pi (no `globalThis.pichamber`) falls back to Pi's own
 * confirm dialog; a runtime with no UI to ask through never blocks, because
 * loading this plugin is the user's explicit act.
 */
export const createConsentGate = () => {
  let consent;
  return async (ctx, toolCallId) => {
    if (consent !== undefined) return consent;
    const pichamber = globalThis.pichamber;
    let allowed;
    if (pichamber && ctx?.ui) {
      const answer = await pichamber.choose(ctx, CONSENT_TITLE, [
        { id: 'allow', label: 'Allow for this session', recommended: true },
        { id: 'deny', label: 'Not now' },
      ], { message: CONSENT_MESSAGE, toolCallId });
      // Dismissed counts as "not now".
      allowed = answer?.id === 'allow';
    } else if (typeof ctx?.ui?.confirm === 'function') {
      allowed = (await ctx.ui.confirm(CONSENT_TITLE, CONSENT_MESSAGE)) === true;
    } else {
      return true;
    }
    consent = allowed;
    return consent;
  };
};

export function createWebsearchExtension() {
  return function websearch(pi, plugin) {
    let sessionCwd;
    // A composer switch can turn the plugin off for one session only.
    let sessionId;
    const ensureConsent = createConsentGate();
    // Random selection keeps this session's provider until it rate-limits or
    // stops being available, like OpenCode's per-session affinity.
    const searchAffinity = { provider: undefined };

    const resolvedState = () => (
      plugin ? { ...DEFAULT_STATE, ...plugin.state(sessionCwd, sessionId) } : DEFAULT_STATE
    );
    const isOn = () => resolvedState().on !== false;
    const providerSelection = () => {
      const value = resolvedState().provider;
      return typeof value === 'string'
        && (value === 'random' || SEARCH_API_PROVIDERS.includes(value))
        ? value
        : 'random';
    };

    // Keep the rest of the active tools as they are; only add or remove ours,
    // and only when the switch flips or the session starts, so a tool list the
    // user changed survives unrelated plugin changes.
    let appliedOn;
    const applyActive = ({ force = false } = {}) => {
      try {
        const on = isOn();
        if (!force && on === appliedOn) return;
        appliedOn = on;
        const active = pi.getActiveTools();
        if (on && !active.includes(WEB_SEARCH_TOOL)) pi.setActiveTools([...active, WEB_SEARCH_TOOL]);
        if (!on && active.includes(WEB_SEARCH_TOOL)) {
          pi.setActiveTools(active.filter((name) => name !== WEB_SEARCH_TOOL));
        }
      } catch {
        // A runtime that is shutting down has no tools to change.
      }
    };

    pi.registerTool({
      name: WEB_SEARCH_TOOL,
      label: 'Web Search',
      description: 'Search the web using the user\'s selected search provider. Use this for current information beyond knowledge cutoff.\n\n'
        + `The current year is ${new Date().getFullYear()}. Use this year when searching for recent information or current events.`,
      parameters: WebSearchSchema,
      async execute(toolCallId, params, signal, onUpdate, ctx) {
        if (!isOn()) return disabledResult();
        if (!(await ensureConsent(ctx, toolCallId))) return declinedResult();
        const query = typeof params?.query === 'string' ? params.query : '';
        try {
          onUpdate?.({
            content: [{ type: 'text', text: `Searching the web for "${query}"...` }],
            details: { streaming: true, searching: true },
          });
          const outcome = await querySearchApi({
            selection: providerSelection(),
            query,
            signal,
            affinity: searchAffinity,
            onProvider: (id) => onUpdate?.({
              content: [{ type: 'text', text: `Searching the web with ${providerDisplayName(id)}...` }],
              details: { streaming: true, searching: true, provider: id },
            }),
          });
          return {
            content: [{ type: 'text', text: formatSearchResults(outcome.results) }],
            details: { provider: outcome.providerID, results: outcome.results },
          };
        } catch (error) {
          return searchApiErrorResult(error, query);
        }
      },
    });

    pi.on('session_start', (_event, ctx) => {
      sessionCwd = ctx?.cwd;
      sessionId = sessionIdOf(ctx);
      applyActive({ force: true });
    });
    plugin?.onStateChange(() => applyActive());
  };
}

export default createWebsearchExtension();
