import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TooltipProvider } from '@/components/ui/tooltip';
import { CompactionFields } from './CompactionSettings';

const DEFAULTS = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };
const noop = () => undefined;

type Compaction = { enabled: boolean | null; reserveTokens: number | null; keepRecentTokens: number | null };

const render = (compaction: Compaction): string => renderToStaticMarkup(
  <TooltipProvider>
    <CompactionFields
      compaction={compaction}
      defaults={DEFAULTS}
      onEnabledChange={noop}
      onReserveTokensChange={noop}
      onKeepRecentTokensChange={noop}
    />
  </TooltipProvider>,
);

describe('Compaction settings', () => {
  test('every control carries its settings search anchor', () => {
    const markup = render({ enabled: null, reserveTokens: null, keepRecentTokens: null });
    for (const id of ['sessions.compaction-auto', 'sessions.compaction-reserve', 'sessions.compaction-keep-recent']) {
      expect(markup).toContain(`data-settings-item="${id}"`);
    }
  });

  test("unset fields fall back to Pi's defaults; stored values show verbatim", () => {
    // The checkbox follows Pi's default (on) while unset; the steppers stay
    // empty, which means "inherit Pi's default".
    const unset = render({ enabled: null, reserveTokens: null, keepRecentTokens: null });
    expect(unset).toContain('aria-pressed="true"');
    expect(unset).toContain('value=""');

    const stored = render({ enabled: false, reserveTokens: 32768, keepRecentTokens: 25000 });
    expect(stored).toContain('aria-pressed="false"');
    expect(stored).toContain('value="32768"');
    expect(stored).toContain('value="25000"');
  });
});
