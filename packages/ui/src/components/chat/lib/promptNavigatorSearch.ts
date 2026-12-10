// Prompt-navigator search filtering (OpenChamber parity).
//
// The navigator panel grows a search field once the transcript holds more
// prompts than the threshold; filtering matches the full prompt text (not
// just the truncated preview).
import type { Part } from '@/lib/chat/types';

import { getFullText } from './messagePreview';

export const PROMPT_NAVIGATOR_SEARCH_THRESHOLD = 20;

export function filterPromptEntries<T extends { turnId: string }>(
    entries: T[],
    previewsByTurnId: Map<string, Part[]>,
    rawQuery: string,
): T[] {
    const query = rawQuery.trim().toLowerCase();
    if (!query) {
        return entries;
    }
    return entries.filter((entry) =>
        getFullText(previewsByTurnId.get(entry.turnId) ?? []).toLowerCase().includes(query),
    );
}