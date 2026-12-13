import { describe, expect, mock, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { PiMultiRunGroup, PiMultiRunMember } from '@/lib/pi/protocol';

// The stores are the component's only data sources; full-module mocks keep
// the static render independent of app bootstrapping.
const multiRunState = {
  closeOverview: () => undefined,
  fuse: async () => 'fusion-session-1',
};
const useMultiRunStore = Object.assign(
  (selector: (state: typeof multiRunState) => unknown) => selector(multiRunState),
  { getState: () => multiRunState },
);
mock.module('@/stores/multiRunLaunchStore', () => ({ useMultiRunStore }));

const configState = { providers: [] };
const useConfigStore = Object.assign(
  (selector: (state: typeof configState) => unknown) => selector(configState),
  { getState: () => configState },
);
mock.module('@/stores/useConfigStore', () => ({ useConfigStore }));

const sessionUIState = { setCurrentSession: () => undefined };
const useSessionUIStore = Object.assign(
  (selector: (state: typeof sessionUIState) => unknown) => selector(sessionUIState),
  { getState: () => sessionUIState },
);
mock.module('@/sync/session-ui-store', () => ({ useSessionUIStore }));

const { RunOverview } = await import('./RunOverview');

const member = (sessionId: string, role: 'run' | 'fusion', order: number): PiMultiRunMember => ({
  sessionId,
  model: { providerId: 'anthropic', modelId: role === 'run' ? `claude-${order}` : 'judge-model' },
  role,
  order,
});

const makeGroup = (members: PiMultiRunMember[]): PiMultiRunGroup => ({
  id: 'run-1',
  title: 'Compare models',
  directory: null,
  createdAt: 0,
  members,
});

const twoLaneGroup = makeGroup([member('session-one', 'run', 0), member('session-two', 'run', 1)]);

describe('RunOverview', () => {
  test('shows the pinned Fuse action in idle mode without lane checkboxes', () => {
    const markup = renderToStaticMarkup(<RunOverview group={twoLaneGroup} />);
    expect(markup).toContain('Choose the lanes to fuse their answers into one session.');
    expect(markup).toContain('>Fuse<');
    // Checkboxes belong to fuse mode only; idle mode stays a plain card list.
    expect(markup).not.toContain('type="checkbox"');
    expect(markup).toContain('Lane · anthropic/claude-0');
    expect(markup).toContain('Lane · anthropic/claude-1');
    expect(markup).toContain('>Open<');
  });

  test('explains why Fusion is unavailable with fewer than two lanes', () => {
    const markup = renderToStaticMarkup(<RunOverview group={makeGroup([member('session-one', 'run', 0)])} />);
    expect(markup).toContain('Fusion needs at least two lanes.');
    expect(markup).toContain('disabled');
  });

  test('separates fusion members into a Fused result section', () => {
    const group = makeGroup([
      member('session-one', 'run', 0),
      member('session-two', 'run', 1),
      member('session-fused', 'fusion', 2),
    ]);
    const markup = renderToStaticMarkup(<RunOverview group={group} />);
    expect(markup).toContain('Fused result');
    expect(markup).toContain('Fusion · anthropic/judge-model');
    // The header counts both kinds of member.
    expect(markup).toContain('2 lanes · 1 fusion');
  });
});
