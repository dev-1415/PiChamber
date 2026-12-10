// Turn-stats computation tests (VS Code work-status telemetry parity).
import { describe, expect, test } from 'bun:test';

import type { SessionMessageRecord } from '@/lib/chat/types';
import {
    computeTurnStats,
    formatTelemetryDuration,
    formatTelemetryTokens,
    formatThroughputRate,
} from './useVSCodeTurnStats';

const userMessage = (created: number): SessionMessageRecord => ({
    info: { id: 'u1', role: 'user', time: { created } },
    parts: [{ id: 'up1', type: 'text', text: 'do the thing' }],
});

const assistantMessage = (options: {
    id: string;
    created: number;
    completed: number;
    usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; costTotal?: number };
    parts?: SessionMessageRecord['parts'];
}): SessionMessageRecord => ({
    info: {
        id: options.id,
        role: 'assistant',
        time: { created: options.created, completed: options.completed },
        usage: {
            input: options.usage?.input,
            output: options.usage?.output,
            cacheRead: options.usage?.cacheRead,
            cacheWrite: options.usage?.cacheWrite,
            cost: options.usage?.costTotal === undefined ? undefined : { total: options.usage.costTotal },
        },
    },
    parts: options.parts ?? [],
});

const toolPart = (start: number, end: number): SessionMessageRecord['parts'][number] => ({
    id: 't1',
    type: 'tool',
    tool: 'bash',
    state: { status: 'completed', time: { start, end } },
});

const reasoningPart = (start: number, end: number): SessionMessageRecord['parts'][number] => ({
    id: 'r1',
    type: 'reasoning',
    text: 'thinking…',
    time: { start, end },
});

describe('computeTurnStats', () => {
    test('returns null without a user message or without an assistant reply', () => {
        expect(computeTurnStats([])).toBeNull();
        expect(computeTurnStats([userMessage(1000)])).toBeNull();
    });

    test('measures elapsed, model, tool, and thinking time for a completed turn', () => {
        const stats = computeTurnStats([
            userMessage(1000),
            assistantMessage({
                id: 'a1',
                created: 1000,
                completed: 6000,
                usage: { input: 100, output: 200, cacheRead: 40, cacheWrite: 10, costTotal: 0.01 },
                parts: [reasoningPart(1200, 2200), toolPart(2500, 4500)],
            }),
        ]);
        expect(stats).not.toBeNull();
        expect(stats?.elapsedDurationMs).toBe(5000);
        expect(stats?.llmDurationMs).toBe(5000);
        expect(stats?.toolDurationMs).toBe(2000);
        expect(stats?.thinkingDurationMs).toBe(1000);
        expect(stats?.stepsCount).toBe(1);
        expect(stats?.inputTokens).toBe(100);
        expect(stats?.generatedTokens).toBe(200);
        expect(stats?.costTotal).toBe(0.01);
        expect(stats?.cacheHitPercent).not.toBeNull();
    });

    test('derives tokens per second from generated tokens over model time', () => {
        const stats = computeTurnStats([
            userMessage(0),
            assistantMessage({ id: 'a1', created: 0, completed: 4000, usage: { output: 200 } }),
        ]);
        // 200 generated tokens over 4 s of model time.
        expect(stats?.tokensPerSecond).toBe(50);
    });

    test('keeps absent timestamps null instead of inventing zeros', () => {
        const stats = computeTurnStats([
            { info: { id: 'u1', role: 'user' }, parts: [] },
            {
                info: {
                    id: 'a1',
                    role: 'assistant',
                    usage: { input: 10, output: 5 },
                },
                parts: [],
            },
        ]);
        expect(stats).not.toBeNull();
        expect(stats?.elapsedDurationMs).toBeNull();
        expect(stats?.llmDurationMs).toBeNull();
        expect(stats?.tokensPerSecond).toBeNull();
        expect(stats?.inputTokens).toBe(10);
        expect(stats?.generatedTokens).toBe(5);
    });

    test('sums across multiple assistant messages in the turn', () => {
        const stats = computeTurnStats([
            userMessage(0),
            assistantMessage({ id: 'a1', created: 0, completed: 2000, usage: { input: 10, output: 10 }, parts: [toolPart(0, 500)] }),
            assistantMessage({ id: 'a2', created: 2000, completed: 5000, usage: { input: 20, output: 30 }, parts: [toolPart(2100, 4100)] }),
        ]);
        expect(stats?.inputTokens).toBe(30);
        expect(stats?.generatedTokens).toBe(40);
        expect(stats?.stepsCount).toBe(2);
        expect(stats?.toolDurationMs).toBe(2500);
        expect(stats?.elapsedDurationMs).toBe(5000);
    });
});

describe('telemetry formatters', () => {
    test('formats durations the way OpenChamber does', () => {
        expect(formatTelemetryDuration(0)).toBe('0.0s');
        expect(formatTelemetryDuration(45)).toBe('<0.1s');
        expect(formatTelemetryDuration(1500)).toBe('1.5s');
        expect(formatTelemetryDuration(65_000)).toBe('1m 5s');
        expect(formatTelemetryDuration(3_700_000)).toBe('1h 1m');
    });

    test('formats token counts compactly', () => {
        expect(formatTelemetryTokens(0)).toBe('0');
        expect(formatTelemetryTokens(10)).toBe('10');
        expect(formatTelemetryTokens(1500)).toBe('1.5K');
        expect(formatTelemetryTokens(2_500_000)).toBe('2.5M');
    });

    test('formats throughput as an approximate rate', () => {
        expect(formatThroughputRate(49.6)).toBe('~50 tok/s');
    });
});