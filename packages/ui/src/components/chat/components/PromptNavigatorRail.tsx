// Prompt navigator rail (OpenChamber parity).
//
// OpenChamber docks a slim indicator at the inline-start edge of the chat:
// a rounded chip of uniform ticks while closed, and a glass panel while
// open — an optional search field (long transcripts), a "Load more
// prompts" row, and the prompt list (active prompt highlighted, keyboard
// navigable). Hover opens after a short delay and leave closes after a
// hide delay; the keyboard-shortcut store flag
// (`isPromptNavigatorPanelOpen`) opens the panel without hover. Choosing
// a prompt jumps the transcript to that turn.
//
// The left-edge, top-anchored placement keeps the rail clear of the
// header's right-end controls; the panel hangs inside the chat viewport
// (inset from the top) so it never collides with the header.
import React from 'react';
import type { Part } from '@/lib/chat/types';

import { Icon } from '@/components/icon/Icon';
import { Input } from '@/components/ui/input';
import { isIMECompositionEvent } from '@/lib/ime';
import { useUIStore } from '@/stores/useUIStore';
import { cn } from '@/lib/utils';
import { getMessagePreview } from '../lib/messagePreview';
import { PROMPT_NAVIGATOR_SEARCH_THRESHOLD, filterPromptEntries } from '../lib/promptNavigatorSearch';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';

type PromptEntry = {
    turnId: string;
    preview: string;
};

type PromptNavigatorRailProps = {
    turnIds: string[];
    previewsByTurnId: Map<string, Part[]>;
    activeTurnId: string | null;
    onSelectTurn: (turnId: string) => void;
    canLoadEarlier: boolean;
    isLoadingOlder: boolean;
    onLoadEarlier: () => void;
};

const PREVIEW_MAX_CHARS = 160;
const INDICATOR_TICKS = 5;
const PANEL_SHOW_DELAY_MS = 120;
const PANEL_HIDE_DELAY_MS = 160;

const buildPromptEntries = (
    turnIds: string[],
    previewsByTurnId: Map<string, Part[]>,
): PromptEntry[] => {
    return turnIds.map((turnId) => {
        const parts = previewsByTurnId.get(turnId) ?? [];
        return {
            turnId,
            preview: getMessagePreview(parts, PREVIEW_MAX_CHARS),
        };
    });
};

// The closed indicator shows a few uniform ticks whose position marks the
// active prompt within the transcript.
const resolveIndicatorTick = (index: number, total: number, ticks: number): number => {
    if (total <= 1 || ticks <= 1) {
        return 0;
    }
    return Math.round((index / (total - 1)) * (ticks - 1));
};

const rowId = (turnId: string) => `prompt-navigator-row-${turnId}`;

// Ctrl+N / Ctrl+P walk the list like a dropdown (OpenChamber's
// dropdown-navigation convention); plain arrows are handled separately.
const dropdownNavigationKey = (
    event: React.KeyboardEvent<HTMLElement>,
): 'ArrowDown' | 'ArrowUp' | null => {
    if (event.defaultPrevented || event.isPropagationStopped()) return null;
    if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null;
    if (event.key.toLowerCase() === 'n' || event.code === 'KeyN') return 'ArrowDown';
    if (event.key.toLowerCase() === 'p' || event.code === 'KeyP') return 'ArrowUp';
    return null;
};

export function PromptNavigatorRail({
    turnIds,
    previewsByTurnId,
    activeTurnId,
    onSelectTurn,
    canLoadEarlier,
    isLoadingOlder,
    onLoadEarlier,
}: PromptNavigatorRailProps) {
    const isKeyboardNavOpen = useUIStore((state) => state.isPromptNavigatorPanelOpen);
    const setPromptNavigatorPanelOpen = useUIStore((state) => state.setPromptNavigatorPanelOpen);
    const listRef = React.useRef<HTMLElement | null>(null);
    const searchInputRef = React.useRef<HTMLInputElement | null>(null);
    const panelRef = React.useRef<HTMLDivElement | null>(null);
    const listboxId = React.useId();
    const [isHoverOpen, setIsHoverOpen] = React.useState(false);
    const [highlightedIndex, setHighlightedIndex] = React.useState<number | null>(null);
    const [searchQuery, setSearchQuery] = React.useState('');
    const isOpen = isHoverOpen || isKeyboardNavOpen;

    const prevIsOpenRef = React.useRef(isOpen);
    if (!isOpen && prevIsOpenRef.current) {
        setSearchQuery('');
        setHighlightedIndex(null);
    }
    prevIsOpenRef.current = isOpen;

    const prompts = React.useMemo(
        () => buildPromptEntries(turnIds, previewsByTurnId),
        [previewsByTurnId, turnIds],
    );
    const isSearchShown = prompts.length > PROMPT_NAVIGATOR_SEARCH_THRESHOLD;
    const effectiveQuery = isSearchShown ? searchQuery : '';
    const filteredPrompts = React.useMemo(
        () => filterPromptEntries(prompts, previewsByTurnId, effectiveQuery),
        [effectiveQuery, previewsByTurnId, prompts],
    );
    const activeIndex = React.useMemo(() => {
        if (!activeTurnId) {
            return -1;
        }
        return filteredPrompts.findIndex((prompt) => prompt.turnId === activeTurnId);
    }, [activeTurnId, filteredPrompts]);
    const currentIndex = activeIndex >= 0 ? activeIndex : filteredPrompts.length - 1;

    const emptyPreviewLabel = "[No text content]";
    const currentPromptLabel = "Current prompt";
    const loadMoreLabel = "Load more prompts";

    const showTimerRef = React.useRef<number | null>(null);
    const hideTimerRef = React.useRef<number | null>(null);
    const suppressHoverRef = React.useRef(false);
    const clearTimers = React.useCallback(() => {
        if (showTimerRef.current !== null) {
            window.clearTimeout(showTimerRef.current);
            showTimerRef.current = null;
        }
        if (hideTimerRef.current !== null) {
            window.clearTimeout(hideTimerRef.current);
            hideTimerRef.current = null;
        }
    }, []);
    React.useEffect(() => clearTimers, [clearTimers]);

    const closeKeyboardNav = React.useCallback(() => {
        setPromptNavigatorPanelOpen(false);
    }, [setPromptNavigatorPanelOpen]);
    React.useEffect(() => () => {
        setPromptNavigatorPanelOpen(false);
    }, [setPromptNavigatorPanelOpen]);

    const close = React.useCallback(() => {
        clearTimers();
        setIsHoverOpen(false);
        setHighlightedIndex(null);
        closeKeyboardNav();
    }, [clearTimers, closeKeyboardNav]);

    const handleIndicatorEnter = React.useCallback(() => {
        if (suppressHoverRef.current) {
            return;
        }
        clearTimers();
        showTimerRef.current = window.setTimeout(() => {
            showTimerRef.current = null;
            setIsHoverOpen(true);
        }, PANEL_SHOW_DELAY_MS);
    }, [clearTimers]);

    const handleNavEnter = React.useCallback(() => {
        if (hideTimerRef.current !== null) {
            window.clearTimeout(hideTimerRef.current);
            hideTimerRef.current = null;
        }
    }, []);

    const handleNavLeave = React.useCallback(() => {
        suppressHoverRef.current = false;
        clearTimers();
        if (!isHoverOpen || isKeyboardNavOpen) {
            return;
        }
        hideTimerRef.current = window.setTimeout(() => {
            hideTimerRef.current = null;
            setIsHoverOpen(false);
            setHighlightedIndex(null);
        }, PANEL_HIDE_DELAY_MS);
    }, [clearTimers, isHoverOpen, isKeyboardNavOpen]);

    const handleSelect = React.useCallback((index: number) => {
        const prompt = filteredPrompts[index];
        if (!prompt) {
            return;
        }
        onSelectTurn(prompt.turnId);
        suppressHoverRef.current = true;
        close();
    }, [close, filteredPrompts, onSelectTurn]);

    const currentIndexRef = React.useRef(currentIndex);
    currentIndexRef.current = currentIndex;
    React.useLayoutEffect(() => {
        if (!isOpen) {
            return;
        }
        const list = listRef.current;
        const row = list?.querySelector<HTMLElement>(`[data-prompt-index="${currentIndexRef.current}"]`);
        if (!list || !row) {
            return;
        }
        list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
    }, [isOpen]);

    // Load-earlier prepends shift every index: keep the highlighted row on
    // the same prompt and hold the list's scroll position.
    const firstTurnIdRef = React.useRef<string | undefined>(prompts[0]?.turnId);
    const prevLengthRef = React.useRef(prompts.length);
    const renderedPromptsRef = React.useRef(filteredPrompts);
    React.useLayoutEffect(() => {
        const previousFirst = firstTurnIdRef.current;
        const previousRendered = renderedPromptsRef.current;
        const added = prompts.length - prevLengthRef.current;
        firstTurnIdRef.current = prompts[0]?.turnId;
        prevLengthRef.current = prompts.length;
        renderedPromptsRef.current = filteredPrompts;
        if (added <= 0 || !previousFirst || prompts[0]?.turnId === previousFirst) {
            return;
        }
        setHighlightedIndex((index) => {
            if (index === null) {
                return null;
            }
            const highlightedTurnId = previousRendered[index]?.turnId;
            const nextIndex = highlightedTurnId
                ? filteredPrompts.findIndex((prompt) => prompt.turnId === highlightedTurnId)
                : -1;
            if (nextIndex >= 0) {
                return nextIndex;
            }
            return filteredPrompts.length > 0 ? 0 : null;
        });
        const list = listRef.current;
        const previousFirstRow = previousRendered[0]?.turnId;
        const oldFirstRow = list && previousFirstRow ? document.getElementById(rowId(previousFirstRow)) : null;
        const newFirstRow = list?.firstElementChild;
        if (list && oldFirstRow && newFirstRow instanceof HTMLElement) {
            list.scrollTop += oldFirstRow.offsetTop - newFirstRow.offsetTop;
        }
    }, [filteredPrompts, prompts]);

    const handleSearchChange = React.useCallback((value: string) => {
        setSearchQuery(value);
        const hasFirstMatch = value.trim().length > 0
            && filterPromptEntries(prompts, previewsByTurnId, value).length > 0;
        setHighlightedIndex(hasFirstMatch ? 0 : null);
    }, [previewsByTurnId, prompts]);

    React.useEffect(() => {
        if (!isKeyboardNavOpen) {
            return;
        }
        (isSearchShown ? searchInputRef : listRef).current?.focus();
        setHighlightedIndex((index) => index ?? currentIndexRef.current);
    }, [isKeyboardNavOpen, isSearchShown]);

    const moveHighlight = React.useCallback((index: number) => {
        const next = Math.max(0, Math.min(filteredPrompts.length - 1, index));
        setHighlightedIndex(next);
        const list = listRef.current;
        const prompt = filteredPrompts[next];
        const row = list && prompt ? document.getElementById(rowId(prompt.turnId)) : null;
        if (!list || !row) {
            return;
        }
        if (row.offsetTop < list.scrollTop) {
            list.scrollTop = row.offsetTop;
        } else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
            list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
        }
    }, [filteredPrompts]);

    const handleKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
        if (filteredPrompts.length === 0) {
            return;
        }
        const current = highlightedIndex ?? currentIndex;
        const navigationKey = dropdownNavigationKey(event);
        if (navigationKey) {
            moveHighlight(current + (navigationKey === 'ArrowUp' ? -1 : 1));
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault();
            moveHighlight(current + (event.key === 'ArrowUp' ? -1 : 1));
            return;
        }
        if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            moveHighlight(event.key === 'Home' ? 0 : filteredPrompts.length - 1);
            return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            handleSelect(current);
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            close();
            listRef.current?.blur();
        }
    }, [close, currentIndex, filteredPrompts.length, handleSelect, highlightedIndex, moveHighlight]);

    const handleSearchKeyDown = React.useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
        if (isIMECompositionEvent(event)) {
            return;
        }
        const current = highlightedIndex ?? currentIndex;
        const navigationKey = dropdownNavigationKey(event);
        if (filteredPrompts.length > 0 && navigationKey) {
            moveHighlight(current + (navigationKey === 'ArrowUp' ? -1 : 1));
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (filteredPrompts.length === 0) {
                return;
            }
            event.preventDefault();
            moveHighlight(current + (event.key === 'ArrowDown' ? 1 : -1));
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            if (filteredPrompts.length > 0) {
                handleSelect(current);
            }
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            close();
        }
    }, [close, currentIndex, filteredPrompts.length, handleSelect, highlightedIndex, moveHighlight]);

    const handlePanelBlur = React.useCallback((event: React.FocusEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget)) {
            return;
        }
        if (isKeyboardNavOpen) {
            close();
        }
    }, [close, isKeyboardNavOpen]);

    if (prompts.length === 0) {
        return null;
    }

    const tickCount = Math.min(prompts.length, INDICATOR_TICKS);
    const currentTick = resolveIndicatorTick(currentIndex, prompts.length, tickCount);
    const highlightedPrompt = highlightedIndex !== null ? filteredPrompts[highlightedIndex] : undefined;

    return (
        <nav
            aria-label={"Prompt navigation"}
            className="oc-prompt-navigator pointer-events-none absolute inset-y-3 inset-s-3 z-20 flex flex-col items-end"
            onMouseEnter={handleNavEnter}
            onMouseLeave={handleNavLeave}
        >
            {isOpen ? (
                <div
                    ref={panelRef}
                    onBlur={handlePanelBlur}
                    className={cn(
                        'pointer-events-auto flex max-h-[min(100%,24rem)] w-full max-w-80 flex-col overflow-hidden rounded-xl',
                        'oc-glass-popover oc-glass-floating',
                    )}
                >
                    {isSearchShown ? (
                        <div className="relative mx-1 mt-1 shrink-0">
                            <Icon
                                name="search"
                                className="pointer-events-none absolute inset-s-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                            />
                            <Input
                                ref={searchInputRef}
                                role="combobox"
                                aria-expanded
                                aria-controls={listboxId}
                                aria-autocomplete="list"
                                aria-activedescendant={highlightedPrompt ? rowId(highlightedPrompt.turnId) : undefined}
                                aria-label={"Search prompts"}
                                value={searchQuery}
                                placeholder={"Search prompts..."}
                                onChange={(event) => handleSearchChange(event.target.value)}
                                onKeyDown={handleSearchKeyDown}
                                className="ps-8"
                            />
                        </div>
                    ) : null}
                    {canLoadEarlier ? (
                        <button
                            type="button"
                            tabIndex={-1}
                            className={cn(
                                'mx-1 mt-1 flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-start',
                                'typography-meta text-muted-foreground transition-colors hover:text-foreground',
                                isLoadingOlder && 'cursor-wait',
                            )}
                            disabled={isLoadingOlder}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => {
                                if (!isLoadingOlder) {
                                    onLoadEarlier();
                                }
                            }}
                        >
                            {isLoadingOlder ? (
                                <Icon name="loader-4" className="size-3.5 shrink-0 animate-spin" />
                            ) : (
                                <Icon name="arrow-up-s" className="size-3.5 shrink-0" />
                            )}
                            <span className="truncate">{loadMoreLabel}</span>
                        </button>
                    ) : null}
                    <ScrollableOverlay
                        ref={listRef}
                        id={listboxId}
                        role="listbox"
                        tabIndex={-1}
                        aria-label={"Prompt navigation"}
                        aria-activedescendant={highlightedPrompt ? rowId(highlightedPrompt.turnId) : undefined}
                        outerClassName="min-h-0"
                        className="relative overscroll-contain p-1 outline-none"
                        onKeyDown={handleKeyDown}
                        disableHorizontal
                    >
                        {filteredPrompts.length === 0 ? (
                            <div
                                role="presentation"
                                className="cursor-default truncate rounded-lg px-2 py-1.5 typography-meta text-muted-foreground"
                                onMouseDown={(event) => event.preventDefault()}
                            >
                                {"No matching prompts"}
                            </div>
                        ) : filteredPrompts.map((prompt, index) => {
                            const isActive = index === activeIndex;
                            const isHighlighted = index === highlightedIndex;
                            const text = prompt.preview.trim() || emptyPreviewLabel;
                            return (
                                <div
                                    key={prompt.turnId}
                                    id={rowId(prompt.turnId)}
                                    role="option"
                                    aria-selected={isHighlighted}
                                    aria-current={isActive ? 'true' : undefined}
                                    data-prompt-index={index}
                                    title={isActive ? `${currentPromptLabel}: ${text}` : text}
                                    className={cn(
                                        'cursor-pointer truncate rounded-lg px-2 py-1.5 typography-meta',
                                        isActive
                                            ? 'bg-interactive-selection text-interactive-selection-foreground'
                                            : isHighlighted
                                                ? 'text-foreground'
                                                : 'text-muted-foreground',
                                    )}
                                    onMouseMove={() => {
                                        if (highlightedIndex !== index) {
                                            setHighlightedIndex(index);
                                        }
                                    }}
                                    onMouseDown={(event) => event.preventDefault()}
                                    onClick={() => handleSelect(index)}
                                >
                                    {text}
                                </div>
                            );
                        })}
                    </ScrollableOverlay>
                </div>
            ) : (
                <button
                    type="button"
                    tabIndex={-1}
                    aria-label={"Prompt navigation"}
                    aria-haspopup="listbox"
                    aria-expanded={false}
                    className="pointer-events-auto flex flex-col items-end gap-[3px] rounded-md bg-background/85 p-1"
                    onMouseEnter={handleIndicatorEnter}
                    onClick={() => {
                        clearTimers();
                        setIsHoverOpen(true);
                    }}
                >
                    {Array.from({ length: tickCount }, (_, tick) => (
                        <span
                            key={tick}
                            aria-hidden="true"
                            className={cn(
                                'block h-[1.5px] w-3 rounded-full',
                                tick === currentTick
                                    ? 'bg-muted-foreground'
                                    : 'bg-muted-foreground/40',
                            )}
                        />
                    ))}
                </button>
            )}
        </nav>
    );
}