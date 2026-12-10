// Prompt navigator rail tests (OpenChamber parity design).
//
// Static-markup precedent (ExtensionBlocks test): the closed indicator chip,
// the open glass panel, the load-more row, and the search threshold. The
// keyboard-open flag lives in the UI store's initial state because a static
// render reads that snapshot.
import { afterEach, describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Part } from '@/lib/chat/types';
import { useUIStore } from '@/stores/useUIStore';
import { PromptNavigatorRail } from './PromptNavigatorRail';

const textPart = (text: string, id: string): Part => ({ id, type: 'text', text });

const previewsOf = (...texts: string[]): Map<string, Part[]> =>
    new Map(texts.map((text, index) => [`turn-${index}`, [textPart(text, `part-${index}`)]]));

const seedPanelOpen = (open: boolean): void => {
    const initial = useUIStore.getInitialState();
    initial.isPromptNavigatorPanelOpen = open;
};

const renderRail = (overrides: Partial<React.ComponentProps<typeof PromptNavigatorRail>> = {}): string =>
    renderToStaticMarkup(React.createElement(PromptNavigatorRail, {
        turnIds: ['turn-0', 'turn-1'],
        previewsByTurnId: previewsOf('first prompt', 'second prompt'),
        activeTurnId: 'turn-1',
        onSelectTurn: () => {},
        canLoadEarlier: false,
        isLoadingOlder: false,
        onLoadEarlier: () => {},
        ...overrides,
    }));

afterEach(() => {
    seedPanelOpen(false);
});

describe('PromptNavigatorRail', () => {
    test('renders nothing without prompts', () => {
        const markup = renderToStaticMarkup(React.createElement(PromptNavigatorRail, {
            turnIds: [],
            previewsByTurnId: new Map(),
            activeTurnId: null,
            onSelectTurn: () => {},
            canLoadEarlier: false,
            isLoadingOlder: false,
            onLoadEarlier: () => {},
        }));
        expect(markup).toBe('');
    });

    test('closed: a compact indicator chip with uniform ticks', () => {
        const markup = renderRail({ activeTurnId: 'turn-0' });
        expect(markup).toContain('aria-label="Prompt navigation"');
        expect(markup).toContain('aria-haspopup="listbox"');
        expect(markup).toContain('rounded-md bg-background/85');
        expect(markup).toContain('h-[1.5px] w-3 rounded-full');
        expect(markup).not.toContain('role="listbox"');
    });

    test('open: the glass panel lists prompts with the active one marked', () => {
        seedPanelOpen(true);
        const markup = renderRail();
        expect(markup).toContain('role="listbox"');
        expect(markup).toContain('oc-glass-popover');
        expect(markup).toContain('first prompt');
        expect(markup).toContain('second prompt');
        // The active prompt (turn-1) carries the selection mark.
        expect(markup).toContain('aria-current="true"');
        expect(markup).toContain('bg-interactive-selection');
    });

    test('the load-more row appears when earlier prompts exist', () => {
        seedPanelOpen(true);
        expect(renderRail({ canLoadEarlier: true })).toContain('Load more prompts');
        expect(renderRail()).not.toContain('Load more prompts');
    });

    test('the search field appears only for long transcripts', () => {
        const texts = Array.from({ length: 21 }, (_, index) => `prompt ${index}`);
        seedPanelOpen(true);
        const markup = renderRail({
            turnIds: texts.map((_, index) => `turn-${index}`),
            previewsByTurnId: previewsOf(...texts),
        });
        expect(markup).toContain('Search prompts...');
        seedPanelOpen(false);
        expect(renderRail()).not.toContain('Search prompts...');
    });
});