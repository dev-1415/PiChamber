import { create } from 'zustand';

import { piClient } from '@/lib/pi/client';
import type { PiMultiRunGroup, PiMultiRunModelRef } from '@/lib/pi/protocol';

export interface MultiRunLaunchInput {
  title?: string;
  models: PiMultiRunModelRef[];
  prompt: string;
  directory?: string;
}

interface MultiRunState {
  groups: PiMultiRunGroup[];
  loaded: boolean;
  loading: boolean;
  /** The run whose overview is open in the chat column, if any. */
  overviewGroupId: string | null;
  /** The launch dialog's open state (titlebar button, sidebar button). */
  launchOpen: boolean;
  setLaunchOpen: (open: boolean) => void;
  load: (options?: { refresh?: boolean }) => Promise<void>;
  launch: (input: MultiRunLaunchInput) => Promise<PiMultiRunGroup | null>;
  fuse: (input: { groupId: string; laneSessionIds: string[]; judgeModel: PiMultiRunModelRef }) => Promise<string | null>;
  openOverview: (groupId: string) => void;
  closeOverview: () => void;
}

/**
 * Multi-run state: the clubbed "Run on several models" groups (lanes + fusion
 * under one run) for the sidebar rows and the overview screen.
 */
export const useMultiRunStore = create<MultiRunState>((set, get) => ({
  groups: [],
  loaded: false,
  loading: false,
  overviewGroupId: null,
  launchOpen: false,
  load: async (options) => {
    if (get().loading || (get().loaded && options?.refresh !== true)) return;
    set({ loading: true });
    try {
      const groups = await piClient.listMultiRuns();
      set({ groups, loaded: true, loading: false });
    } catch {
      // A failed load keeps the previous groups; the sidebar simply shows none.
      set({ loading: false });
    }
  },
  launch: async (input) => {
    const group = await piClient.launchMultiRun(input);
    if (group) {
      set((state) => ({
        groups: [...state.groups.filter((entry) => entry.id !== group.id), group],
      }));
    }
    return group;
  },
  fuse: async (input) => {
    const sessionId = await piClient.fuseMultiRun(input);
    if (sessionId) await get().load({ refresh: true });
    return sessionId;
  },
  openOverview: (groupId) => set({ overviewGroupId: groupId }),
  closeOverview: () => set({ overviewGroupId: null }),
  setLaunchOpen: (open) => set({ launchOpen: open }),
}));
