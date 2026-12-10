// VS Code header context indicator (OpenChamber parity): the circular
// progress ring + percentage at the header's right end while a session
// reports token usage. The caller gates on the VS Code runtime; the hook
// hides the indicator until real usage exists.
import React from 'react';
import { ContextUsageDisplay } from '@/components/ui/ContextUsageDisplay';
import { useVSCodeContextUsage } from './useVSCodeContextUsage';

export const VSCodeHeaderContextUsage: React.FC = () => {
  const usage = useVSCodeContextUsage();
  if (!usage) return null;
  return (
    <ContextUsageDisplay
      totalTokens={usage.totalTokens}
      percentage={usage.percentage}
      contextLimit={usage.contextLimit}
      outputLimit={usage.outputLimit}
      cacheRead={usage.cacheRead ?? undefined}
      cacheWrite={usage.cacheWrite ?? undefined}
      cacheHitPercent={usage.cacheHitPercent}
      hideIcon
      showPercentIcon
      percentIconClassName="size-4"
      className="h-9 shrink-0 ps-1 pe-1"
      valueClassName="typography-ui-label"
    />
  );
};
