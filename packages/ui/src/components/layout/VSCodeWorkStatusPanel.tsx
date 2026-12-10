// VS Code work-status overlay panel (OpenChamber parity).
//
// OpenChamber docks a fixed-width work-status column beside the chat when the
// row is roomy and falls back to a floating card otherwise; the fork removed
// that subsystem entirely, so this is a focused Pi-native rebuild: the
// floating-card form only (OpenChamber's overlay), anchored at the chat's
// end-top, with the sections Pi data can honestly feed — Session (context %
// + meter, prompt cache, tokens, cost), Turn stats (response speed, elapsed,
// model/tool/thinking time, steps, tokens, cache hit — recomputed from Pi's
// projected records by `useVSCodeTurnStats`, OpenChamber's telemetry parity),
// and Subagents (child-session count). OpenChamber's OpenCode-only extras
// (TTFT merging, quotas) have no Pi source and stay absent.
import React from 'react';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { resolveContextUsageTone } from '@/components/ui/ContextProgressIcon';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { usePiSessionStore } from '@/sync/pi-session-context';
import { listUiSessionsFromCatalog } from '@/sync/pi-session-catalog';
import { cn } from '@/lib/utils';
import { useVSCodeContextUsage } from './useVSCodeContextUsage';
import {
    formatTelemetryDuration,
    formatTelemetryTokens,
    formatThroughputRate,
    useVSCodeTurnStats,
} from './useVSCodeTurnStats';
import { useVSCodeWorkStatusStore } from './vscodeWorkStatusStore';

const PANEL_WIDTH_CLASS = 'w-[300px]';

const formatTokens = (tokens: number): string => {
    if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
    if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
    return String(Math.round(tokens));
};

const formatCost = (cost: number): string => {
    if (!Number.isFinite(cost) || cost <= 0) return '$0';
    return `$${Number(cost.toFixed(4))}`;
};

const meterToneClass = (percent: number): string => {
    const tone = resolveContextUsageTone(percent);
    if (tone === 'critical') return 'bg-[var(--status-error)]';
    if (tone === 'warn') return 'bg-[var(--status-warning)]';
    return 'bg-[var(--status-success)]';
};

const WorkStatusRow: React.FC<{
    icon?: IconName;
    label: string;
    value: string;
    valueClassName?: string;
}> = ({ icon, label, value, valueClassName }) => (
    <div className="flex items-center gap-2 px-1 py-1">
        {icon ? <Icon name={icon} className="size-3.5 shrink-0 text-muted-foreground" /> : null}
        <span className="typography-meta text-muted-foreground truncate">{label}</span>
        <span className={cn('ml-auto typography-meta text-foreground shrink-0', valueClassName)}>{value}</span>
    </div>
);

export const VSCodeWorkStatusPanel: React.FC = () => {
    const open = useVSCodeWorkStatusStore((state) => state.open);
    const setOpen = useVSCodeWorkStatusStore((state) => state.setOpen);
    const usage = useVSCodeContextUsage();
    const turnStats = useVSCodeTurnStats();
    const currentSessionId = useSessionUIStore((state) => state.currentSessionId);
    const sessionStore = usePiSessionStore();
    const [subagentCount, setSubagentCount] = React.useState(0);

    // Child sessions (parentID === current session) are the subagents, same
    // identity rule the catalog uses. The store is subscribed directly so
    // the count stays live while the panel is open.
    React.useEffect(() => {
        if (!currentSessionId) {
            setSubagentCount(0);
            return undefined;
        }
        const count = (): void => {
            try {
                const sessions = listUiSessionsFromCatalog(sessionStore.getState().catalog, { archived: false });
                let next = 0;
                for (const session of sessions) {
                    const parentID = (session as { parentID?: string | null }).parentID ?? null;
                    if (parentID === currentSessionId) next += 1;
                }
                setSubagentCount(next);
            } catch {
                setSubagentCount(0);
            }
        };
        count();
        const unsubscribe = sessionStore.subscribe(count);
        return unsubscribe;
    }, [sessionStore, currentSessionId]);

    // OpenChamber's overlay dismissal: outside pointerdown and Escape,
    // ignoring the panel itself and the header toggle.
    React.useEffect(() => {
        if (!open) return undefined;
        const onPointerDown = (event: PointerEvent): void => {
            const target = event.target as HTMLElement | null;
            if (!target?.closest) return;
            if (target.closest('[data-work-status-popup]')) return;
            if (target.closest('[data-work-status-toggle]')) return;
            setOpen(false);
        };
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [open, setOpen]);

    if (!open) return null;

    // Text and meter use the raw percentage (capped like the header ring's
    // label). clampContextPercent is the rail icon's INTEGER helper —
    // rounding here would print 0.0% for a fractionally-used context.
    const percentage = usage ? Math.min(usage.percentage, 999) : 0;

    return (
        <aside
            data-work-status-popup="true"
            aria-label={"Work status"}
            className={cn(
                'absolute inset-e-3 top-3 z-30 max-h-[calc(100%-1.5rem)] overflow-y-auto',
                'rounded-xl border border-border bg-background shadow-lg',
                PANEL_WIDTH_CLASS,
            )}
        >
            <header className="flex items-center gap-2 px-3 pb-1 pt-2.5">
                <Icon name="chat-4" className="size-4 shrink-0 text-muted-foreground" />
                <span className="typography-ui-label font-medium text-foreground flex-1 truncate">{"Session"}</span>
                <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-interactive-hover/60 hover:text-foreground"
                    aria-label={"Close work status"}
                    title={"Close work status"}
                >
                    <Icon name="close" className="size-3.5" />
                </button>
            </header>

            <div className="flex flex-col gap-0.5 px-2 pb-2.5">
                {usage ? (
                    <>
                        <WorkStatusRow icon="donut-chart" label={"Context"} value={`${percentage.toFixed(1)}%`} />
                        <div className="mx-1 h-1 overflow-hidden rounded-full bg-muted" role="presentation">
                            <div
                                className={cn('h-full rounded-full transition-[width] duration-200', meterToneClass(usage.percentage))}
                                style={{ width: `${Math.min(Math.max(percentage, 0), 100)}%` }}
                            />
                        </div>
                        <p className="px-1 pb-1 typography-meta text-subtle-foreground">
                            {`${formatTokens(usage.totalTokens)} / ${formatTokens(usage.contextLimit)} tokens in context`}
                        </p>
                        <WorkStatusRow
                            icon="stack"
                            label={"Prompt cache"}
                            value={usage.cacheHitPercent === null ? '—' : `${usage.cacheHitPercent.toFixed(1)}%`}
                        />
                        <WorkStatusRow
                            label={"Last turn"}
                            value={`${formatTokens(usage.inputTokens)} ↑ · ${formatTokens(usage.outputTokens)} ↓`}
                        />
                        <WorkStatusRow label={"Cost"} value={formatCost(usage.costTotal)} />
                    </>
                ) : (
                    <p className="px-1 py-1.5 typography-meta text-muted-foreground">
                        {"No token usage reported yet."}
                    </p>
                )}
                {turnStats ? (
                    <>
                        <div className="mt-1.5 flex items-center gap-2 px-1">
                            <Icon name="pie-chart" className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="typography-ui-label font-medium text-foreground flex-1 truncate">{"Turn stats"}</span>
                        </div>
                        {turnStats.tokensPerSecond !== null ? (
                            <WorkStatusRow label={"Response speed"} value={formatThroughputRate(turnStats.tokensPerSecond)} />
                        ) : null}
                        {turnStats.elapsedDurationMs !== null ? (
                            <WorkStatusRow label={"Elapsed"} value={formatTelemetryDuration(turnStats.elapsedDurationMs)} />
                        ) : null}
                        {turnStats.llmDurationMs !== null ? (
                            <WorkStatusRow label={"Model time"} value={formatTelemetryDuration(turnStats.llmDurationMs)} />
                        ) : null}
                        {turnStats.toolDurationMs !== null ? (
                            <WorkStatusRow label={"Tools"} value={formatTelemetryDuration(turnStats.toolDurationMs)} />
                        ) : null}
                        {turnStats.thinkingDurationMs !== null ? (
                            <WorkStatusRow label={"Thinking"} value={formatTelemetryDuration(turnStats.thinkingDurationMs)} />
                        ) : null}
                        {turnStats.stepsCount > 0 ? (
                            <WorkStatusRow label={"Steps"} value={String(turnStats.stepsCount)} />
                        ) : null}
                        {turnStats.inputTokens !== null && turnStats.generatedTokens !== null ? (
                            <WorkStatusRow
                                label={"Tokens"}
                                value={`${formatTelemetryTokens(turnStats.inputTokens)} ↑ · ${formatTelemetryTokens(turnStats.generatedTokens)} ↓`}
                            />
                        ) : null}
                        {turnStats.cacheHitPercent !== null ? (
                            <WorkStatusRow label={"Cache hit"} value={`${turnStats.cacheHitPercent.toFixed(1)}%`} />
                        ) : null}
                    </>
                ) : null}
                {subagentCount > 0 ? (
                    <>
                        <div className="mt-1.5 flex items-center gap-2 px-1">
                            <Icon name="ai-agent" className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="typography-ui-label font-medium text-foreground">{"Subagents"}</span>
                            <span className="ml-auto typography-meta text-foreground">{subagentCount}</span>
                        </div>
                    </>
                ) : null}
            </div>
        </aside>
    );
};
