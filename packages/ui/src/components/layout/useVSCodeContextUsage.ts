// Live context-window reading for the VS Code header indicator.
//
// Mirrors the ContextPanelRail "live context chart" chain (the rail's own
// comment establishes mirroring as the pattern for shared surfaces): the
// newest assistant record with a token breakdown supplies usage; the model
// chain (newest user model → context-message model → session selection →
// global selection) supplies the limits. The rail keeps its inline copy;
// this hook exists for the VS Code-gated header indicator so both surfaces
// show the same live signal.
import React from 'react';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useConfigStore } from '@/stores/useConfigStore';
import { useSelectionStore } from '@/sync/selection-store';
import { useSessionMessageRecords } from '@/sync/sync-context';
import { useSessionUIStore } from '@/sync/session-ui-store';
import {
  computeCacheHitRate,
  computePiContextWindowTokens,
  extractSessionMessageBreakdown,
  type PiUsageLike,
} from '@/stores/utils/tokenUtils';

type MessageRecord = ReturnType<typeof useSessionMessageRecords>[number];

const getNumericLimit = (limit: unknown, key: 'context' | 'output'): number | undefined => {
  if (!limit || typeof limit !== 'object') return undefined;
  const value = (limit as Partial<Record<'context' | 'output', unknown>>)[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

const breakdownOf = (record: MessageRecord | null | undefined) => {
  if (!record) return null;
  try {
    return extractSessionMessageBreakdown(record as unknown as {
      info: { usage?: PiUsageLike; tokens?: unknown } & Record<string, unknown>;
      parts: Array<{ tokens?: unknown } & Record<string, unknown>>;
    });
  } catch {
    return null;
  }
};

export interface VSCodeContextUsageReading {
  totalTokens: number;
  percentage: number;
  contextLimit: number;
  outputLimit: number;
  /** Latest context message's input tokens (↑ side). */
  inputTokens: number;
  /** Latest context message's generated tokens (output + reasoning, ↓ side). */
  outputTokens: number;
  /** Summed per-message cost totals across the session (USD). */
  costTotal: number;
  cacheRead: number | null;
  cacheWrite: number | null;
  cacheHitPercent: number | null;
}

export const useVSCodeContextUsage = (): VSCodeContextUsageReading | null => {
  const currentSessionId = useSessionUIStore((s) => s.currentSessionId);
  const isNewSessionDraftOpen = useSessionUIStore((s) => Boolean(s.newSessionDraft?.open));
  const effectiveDirectory = useEffectiveDirectory();
  const providers = useConfigStore((s) => s.providers);
  const currentProviderId = useConfigStore((s) => s.currentProviderId);
  const currentModelId = useConfigStore((s) => s.currentModelId);
  const currentModel = useConfigStore((s) => s.getCurrentModel());
  const getModelMetadata = useConfigStore((s) => s.getModelMetadata);
  useConfigStore((s) => s.modelsMetadata.size);
  const savedSessionModel = useSelectionStore(
    React.useCallback(
      (s) => (currentSessionId ? s.sessionModelSelections.get(currentSessionId) ?? null : null),
      [currentSessionId],
    ),
  );
  const messageRecords = useSessionMessageRecords(currentSessionId ?? '', effectiveDirectory ?? undefined);

  const contextMessage = React.useMemo(() => {
    for (let i = messageRecords.length - 1; i >= 0; i -= 1) {
      const record = messageRecords[i];
      if (record?.info.role !== 'assistant') continue;
      if ((breakdownOf(record)?.total ?? 0) > 0) return record;
    }
    return null;
  }, [messageRecords]);

  const latestUserModel = React.useMemo(() => {
    for (let i = messageRecords.length - 1; i >= 0; i -= 1) {
      const info = messageRecords[i]?.info as MessageRecord['info'] & {
        model?: { providerID?: string; modelID?: string; providerId?: string; modelId?: string };
      };
      if (info?.role !== 'user') continue;
      const providerID = info.model?.providerID ?? info.model?.providerId;
      const modelID = info.model?.modelID ?? info.model?.modelId;
      if (typeof providerID === 'string' && providerID.trim()
        && typeof modelID === 'string' && modelID.trim()) {
        return { providerID, modelID };
      }
    }
    return null;
  }, [messageRecords]);

  const contextMessageInfo = contextMessage?.info as
    | { providerID?: string; providerId?: string; modelID?: string; modelId?: string }
    | undefined;
  const contextMessageModel = (() => {
    const providerID = contextMessageInfo?.providerID ?? contextMessageInfo?.providerId;
    const modelID = contextMessageInfo?.modelID ?? contextMessageInfo?.modelId;
    return providerID && modelID ? { providerID, modelID } : null;
  })();
  const modelRef = latestUserModel
    ?? contextMessageModel
    ?? (savedSessionModel
      ? { providerID: savedSessionModel.providerId, modelID: savedSessionModel.modelId }
      : null)
    ?? (currentProviderId && currentModelId
      ? { providerID: currentProviderId, modelID: currentModelId }
      : null);

  const provider = modelRef ? providers.find((entry) => entry.id === modelRef.providerID) : undefined;
  const liveModel = provider?.models.find((entry) => entry.id === modelRef?.modelID);
  const metadata = modelRef ? getModelMetadata(modelRef.providerID, modelRef.modelID) : undefined;
  const contextLimit = getNumericLimit((liveModel as { limit?: unknown } | undefined)?.limit, 'context')
    ?? metadata?.limit?.context
    ?? getNumericLimit((currentModel as { limit?: unknown } | undefined)?.limit, 'context')
    ?? 0;
  const outputLimit = getNumericLimit((liveModel as { limit?: unknown } | undefined)?.limit, 'output')
    ?? metadata?.limit?.output
    ?? getNumericLimit((currentModel as { limit?: unknown } | undefined)?.limit, 'output')
    ?? 0;

  const breakdown = breakdownOf(contextMessage);
  const usage = (contextMessage?.info as { usage?: PiUsageLike } | undefined)?.usage;
  const totalTokens = usage ? computePiContextWindowTokens(usage) : breakdown?.total ?? 0;
  const percentage = !isNewSessionDraftOpen && totalTokens > 0 && contextLimit > 0
    ? Math.min((totalTokens / contextLimit) * 100, 999)
    : 0;

  // Session cost: Pi carries per-message cost totals on the usage record
  // (PiUsage.cost); sum the assistant messages for the panel's Cost row.
  const costTotal = React.useMemo(() => {
    let total = 0;
    for (const record of messageRecords) {
      const usage = (record?.info as { usage?: { cost?: { total?: unknown } } } | undefined)?.usage;
      const cost = usage?.cost?.total;
      if (typeof cost === 'number' && Number.isFinite(cost)) total += cost;
    }
    return total;
  }, [messageRecords]);

  // An empty ring reads as a stalled spinner (the rail invariant), so the
  // header indicator stays hidden until the session has reported usage.
  const hasUsage = !isNewSessionDraftOpen && !!contextMessage && totalTokens > 0 && contextLimit > 0;
  if (!hasUsage) return null;

  const cacheHit = breakdown
    ? computeCacheHitRate({ input: breakdown.input, cache: { read: breakdown.cacheRead, write: breakdown.cacheWrite } })
    : null;
  return {
    totalTokens,
    percentage,
    contextLimit,
    outputLimit,
    inputTokens: breakdown?.input ?? 0,
    outputTokens: (breakdown?.output ?? 0) + (breakdown?.reasoning ?? 0),
    costTotal,
    cacheRead: breakdown?.cacheRead ?? null,
    cacheWrite: breakdown?.cacheWrite ?? null,
    cacheHitPercent: cacheHit?.hasInput ? cacheHit.percent : null,
  };
};
