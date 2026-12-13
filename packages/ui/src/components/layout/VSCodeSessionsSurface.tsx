// The VS Code full-surface sessions view (OpenChamber parity).
//
// Replaces the chat column while open: a "Sessions" title bar over the
// native SessionSidebar (search, folder tree, sessions) at full panel
// width — the surface OpenChamber's back arrow shows in its narrow mode.
// Return to chat: select a session, open a new-session draft (both via the
// sidebar's own actions), or the title bar's close button.
import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { SessionSidebar } from '@/components/session/SessionSidebar';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useMultiRunStore } from '@/stores/multiRunLaunchStore';
import { useVSCodeSessionsViewStore } from './vscodeSessionsViewStore';

export const VSCodeSessionsSurface: React.FC = () => {
    const setOpen = useVSCodeSessionsViewStore((state) => state.setOpen);
    const currentSessionId = useSessionUIStore((state) => state.currentSessionId);
    const draftOpen = useSessionUIStore((state) => Boolean(state.newSessionDraft?.open));

    // Close when navigation moves into the chat — a session becoming
    // current, or a draft opening (the sidebar's "New session"). Change-
    // based, not value-based: the surface must not close instantly when it
    // opens on top of an already-current session or draft.
    const previousSessionId = React.useRef(currentSessionId);
    const previousDraftOpen = React.useRef(draftOpen);
    React.useEffect(() => {
        if (previousSessionId.current !== currentSessionId) {
            previousSessionId.current = currentSessionId;
            if (currentSessionId) setOpen(false);
        }
    }, [currentSessionId, setOpen]);
    React.useEffect(() => {
        if (previousDraftOpen.current !== draftOpen) {
            previousDraftOpen.current = draftOpen;
            if (draftOpen) setOpen(false);
        }
    }, [draftOpen, setOpen]);

    // Opening a run overview is navigation into the chat column too: the
    // overview replaces the chat surface, so the sessions view must not
    // keep covering it.
    const overviewGroupId = useMultiRunStore((state) => state.overviewGroupId);
    const previousOverviewId = React.useRef(overviewGroupId);
    React.useEffect(() => {
        if (previousOverviewId.current !== overviewGroupId) {
            previousOverviewId.current = overviewGroupId;
            if (overviewGroupId) setOpen(false);
        }
    }, [overviewGroupId, setOpen]);

    return (
        <div className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-background" data-page-scroll-lock="true">
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-background px-3">
                <span className="typography-ui-label font-medium text-foreground truncate">{"Sessions"}</span>
                <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="ml-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-interactive-hover/60 hover:text-foreground"
                    aria-label={"Back to chat"}
                    title={"Back to chat"}
                >
                    <Icon name="close" className="h-4 w-4" />
                </button>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">
                <SessionSidebar
                  isVisible
                  onSessionSelected={() => setOpen(false)}
                  allowReselect
                  viewModeOverride="folder"
                  initialSearchOpen
                  hideAddFolder
                />
            </div>
        </div>
    );
};
