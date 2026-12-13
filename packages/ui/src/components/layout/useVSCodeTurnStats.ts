// Turn statistics for the VS Code work-status panel (OpenChamber telemetry
// parity, Pi-native data source).
//
// OpenChamber computes per-turn telemetry from OpenCode records
// (`components/chat/work-status/telemetry.ts`). The fork removed that
// subsystem; this module recomputes the same figures from Pi's projected
// records: message timestamps (`info.time.created/completed`), per-message
// usage breakdowns (`extractSessionMessageBreakdown`), and part timing
// (tool-state and reasoning times). The panel renders a row only for a
// figure the session actually reported — an absent timestamp or token
// breakdown stays `null` instead of inventing a zero.
//
// A "turn" is the newest user message through the end of the transcript,
// matching OpenChamber's completed-turn window.
import React from 'react';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useSessionMessageRecords } from '@/sync/sync-context';
import { useSessionUIStore } from '@/sync/session-ui-store';
import {
    computeCacheHitRate,
    extractSessionMessageBreakdown,
    type PiUsageLike,
} from '@/stores/utils/tokenUtils';
import type { SessionMessageRecord } from '@/lib/chat/types';

export interface VSCodeTurnStats {
    /** Newest user message start → newest assistant completion. */
    elapsedDurationMs: number | null;
    /** Summed assistant message durations (created → completed). */
    llmDurationMs: number | null;
    /** Summed tool-state durations across the turn. */
    toolDurationMs: number | null;
    /** Summed reasoning-part durations across the turn. */
    thinkingDurationMs: number | null;
    /** Generated tokens per second of model time. */
    tokensPerSecond: number | null;
    inputTokens: number | null;
    /** Output + reasoning tokens. */
    generatedTokens: number | null;
    reasoningTokens: number | null;
    /** Tool-call count in the turn. */
    stepsCount: number;
    costTotal: number | null;
    cacheHitPercent: number | null;
}

export const formatTelemetryDuration = (ms: number): string => {
    if (!Number.isFinite(ms) || ms <= 0) {
        return '0.0s';
    }
    if (ms < 50) {
        return '<0.1s';
    }
    if (ms < 60_000) {
        return `${(ms / 1000).toFixed(1)}s`;
    }
    const totalSeconds = Math.round(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes < 60) {
        return `${minutes}m ${seconds}s`;
    }
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${minutes % 60}m`;
};

export const formatTelemetryTokens = (tokens: number): string => {
    if (!Number.isFinite(tokens) || tokens <= 0) {
        return '0';
    }
    if (tokens >= 1_000_000) {
        return `${(tokens / 1_000_000).toFixed(1)}M`;
    }
    if (tokens >= 1_000) {
        return `${(tokens / 1_000).toFixed(1)}K`;
    }
    return String(Math.round(tokens));
};

export const formatThroughputRate = (tps: number): string => `~${Math.round(tps)} tok/s`;

const numberOr = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) ? value : null;

const durationBetween = (start: unknown, end: unknown): number | null => {
    const from = numberOr(start);
    const to = numberOr(end);
    if (from === null || to === null || to < from) return null;
    return to - from;
};

type RecordWithInfo = SessionMessageRecord & {
    info: SessionMessageRecord['info'] & {
        role?: string;
        time?: { created?: number; completed?: number };
        usage?: PiUsageLike;
    };
};

const asRecord = (record: SessionMessageRecord): RecordWithInfo => record as RecordWithInfo;

const breakdownOf = (record: SessionMessageRecord) => {
    try {
        return extractSessionMessageBreakdown(record as unknown as {
            info: { usage?: PiUsageLike; tokens?: unknown } & Record<string, unknown>;
            parts: Array<{ tokens?: unknown } & Record<string, unknown>>;
        });
    } catch {
        return null;
    }
};

export const computeTurnStats = (records: readonly SessionMessageRecord[]): VSCodeTurnStats | null => {
    let userIndex = -1;
    for (let index = records.length - 1; index >= 0; index -= 1) {
        if (asRecord(records[index] as SessionMessageRecord).info?.role === 'user') {
            userIndex = index;
            break;
        }
    }
    if (userIndex < 0) return null;

    const turnRecords = records.slice(userIndex).map(asRecord);
    const assistants = turnRecords.filter((record) => record.info?.role === 'assistant');
    if (assistants.length === 0) return null;

    const userRecord = turnRecords[0];
    const lastAssistant = assistants[assistants.length - 1] as {
        info: { time?: { created?: number; completed?: number } };
    };
    const elapsedDurationMs = durationBetween(
        userRecord.info?.time?.created,
        lastAssistant.info?.time?.completed ?? lastAssistant.info?.time?.created,
    );

    let llmDurationMs = 0;
    let llmDurationKnown = false;
    for (const record of assistants) {
        const duration = durationBetween(record.info?.time?.created, record.info?.time?.completed);
        if (duration !== null) {
            llmDurationMs += duration;
            llmDurationKnown = true;
        }
    }

    let toolDurationMs = 0;
    let toolDurationKnown = false;
    let thinkingDurationMs = 0;
    let thinkingDurationKnown = false;
    let stepsCount = 0;
    for (const record of turnRecords) {
        for (const part of record.parts ?? []) {
            if (part?.type === 'tool') {
                stepsCount += 1;
                const state = part.state as { time?: { start?: number; end?: number } } | undefined;
                const duration = durationBetween(state?.time?.start, state?.time?.end);
                if (duration !== null) {
                    toolDurationMs += duration;
                    toolDurationKnown = true;
                }
            } else if (part?.type === 'reasoning') {
                const reasoning = part as { time?: { start?: number; end?: number } };
                const duration = durationBetween(reasoning.time?.start, reasoning.time?.end);
                if (duration !== null) {
                    thinkingDurationMs += duration;
                    thinkingDurationKnown = true;
                }
            }
        }
    }

    let inputTokens: number | null = null;
    let outputTokens: number | null = null;
    let reasoningTokens: number | null = null;
    let cacheRead: number | null = null;
    let cacheWrite: number | null = null;
    let costTotal: number | null = null;
    for (const record of assistants) {
        const breakdown = breakdownOf(record as unknown as SessionMessageRecord);
        if (breakdown) {
            inputTokens = (inputTokens ?? 0) + breakdown.input;
            outputTokens = (outputTokens ?? 0) + breakdown.output;
            reasoningTokens = (reasoningTokens ?? 0) + (breakdown.reasoning ?? 0);
            cacheRead = (cacheRead ?? 0) + breakdown.cacheRead;
            cacheWrite = (cacheWrite ?? 0) + breakdown.cacheWrite;
        }
        const cost = numberOr((record.info as { usage?: { cost?: { total?: unknown } } } | undefined)?.usage?.cost?.total);
        if (cost !== null) {
            costTotal = (costTotal ?? 0) + cost;
        }
    }

    const generatedTokens = inputTokens === null || outputTokens === null || reasoningTokens === null
        ? null
        : outputTokens + reasoningTokens;
    const tokensPerSecond = generatedTokens !== null && llmDurationKnown && llmDurationMs > 0 && generatedTokens > 0
        ? generatedTokens / (llmDurationMs / 1000)
        : null;
    const cacheHit = inputTokens === null || cacheRead === null || cacheWrite === null
        ? null
        : computeCacheHitRate({ input: inputTokens, cache: { read: cacheRead, write: cacheWrite } });

    return {
        elapsedDurationMs,
        llmDurationMs: llmDurationKnown ? llmDurationMs : null,
        toolDurationMs: toolDurationKnown ? toolDurationMs : null,
        thinkingDurationMs: thinkingDurationKnown ? thinkingDurationMs : null,
        tokensPerSecond,
        inputTokens,
        generatedTokens,
        reasoningTokens,
        stepsCount,
        costTotal,
        cacheHitPercent: cacheHit?.hasInput ? cacheHit.percent : null,
    };
};

/**
 * Live turn statistics for the work-status panel: subscribes to the current
 * session's records like the context-usage hook does, so the panel updates
 * while the turn streams (the records hook freezes in-flight part bodies;
 * settled turns publish normally).
 */
export const useVSCodeTurnStats = (): VSCodeTurnStats | null => {
    const currentSessionId = useSessionUIStore((state) => state.currentSessionId);
    const effectiveDirectory = useEffectiveDirectory();
    const messageRecords = useSessionMessageRecords(currentSessionId ?? '', effectiveDirectory ?? undefined);
    return React.useMemo(() => computeTurnStats(messageRecords), [messageRecords]);
};