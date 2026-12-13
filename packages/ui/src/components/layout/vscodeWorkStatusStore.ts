// Open/closed state of the VS Code work-status overlay panel.
//
// OpenChamber persists its work-status enablement in the (removed) work
// status store family; PiChamber dropped that subsystem, so this small
// in-memory store drives the VS Code-gated overlay. The overlay-open state
// is intentionally not persisted — matching OpenChamber, whose
// `workStatusOverlayOpen` is session-local too.
import { create } from 'zustand';

interface VSCodeWorkStatusState {
    open: boolean;
    setOpen: (open: boolean) => void;
    toggle: () => void;
}

export const useVSCodeWorkStatusStore = create<VSCodeWorkStatusState>((set) => ({
    open: false,
    setOpen: (open) => set({ open }),
    toggle: () => set((state) => ({ open: !state.open })),
}));
