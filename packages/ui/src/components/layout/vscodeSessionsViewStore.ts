// Open/closed state of the VS Code full-surface sessions view.
//
// OpenChamber's VSCodeLayout switches between the chat and a full-width
// sessions list (its narrow mode's back arrow, and its showSessionsOnly
// surface). The PiChamber webview replicates that with this store: the
// header's back-arrow toggle opens the sessions surface over the chat, and
// selecting a session (or opening a draft) returns to the chat.
import { create } from 'zustand';

interface VSCodeSessionsViewState {
    open: boolean;
    setOpen: (open: boolean) => void;
    toggle: () => void;
}

export const useVSCodeSessionsViewStore = create<VSCodeSessionsViewState>((set) => ({
    open: false,
    setOpen: (open) => set({ open }),
    toggle: () => set((state) => ({ open: !state.open })),
}));
