/**
 * Auto-accept of extension confirm dialogs (the composer permission shield).
 *
 * Pi's permission gates are extension-driven prompts: an extension blocks on
 * `ctx.ui.confirm`-style dialogs the user must answer. When the shield is on
 * for a session (or its draft, seeded into the session at creation), this
 * hook answers those confirm dialogs with `confirmed: true` through the same
 * respond path the prompt dock uses, once per request id. Select/input/form
 * dialogs are never auto-answered — they carry user content.
 *
 * Scans the reducer's per-session dialog lists on session-store and shield
 * changes; the scan is a shallow walk of resident sessions and is skipped
 * entirely while no dialog is pending.
 */
import React from 'react';

import { usePiSessionStore } from '@/sync/pi-session-context';
import { useSessionUIStore } from '@/sync/session-ui-store';
import type { PiExtensionDialogPayload } from '@/lib/pi/protocol';
import { respondToExtensionDialog } from './extensionDialogRespond';

/** Confirm dialogs that should auto-answer, excluding ones already answered. */
export const selectAutoAcceptConfirmDialogs = (
  bySession: ReadonlyMap<string, { extensionDialogs?: PiExtensionDialogPayload[] }>,
  isEnabled: (sessionId: string) => boolean,
  alreadyResponded: ReadonlySet<string>,
): Array<{ sessionId: string; request: PiExtensionDialogPayload }> => {
  const dialogs: Array<{ sessionId: string; request: PiExtensionDialogPayload }> = [];
  for (const [sessionId, session] of bySession) {
    if (!isEnabled(sessionId)) continue;
    const pending = session.extensionDialogs ?? [];
    if (pending.length === 0) continue;
    for (const request of pending) {
      if (request.method !== 'confirm') continue;
      if (alreadyResponded.has(request.requestId)) continue;
      dialogs.push({ sessionId, request });
    }
  }
  return dialogs;
};

export const useAutoAcceptExtensionDialogs = (): void => {
  const sessionStore = usePiSessionStore();
  const respondedRef = React.useRef(new Set<string>());

  React.useEffect(() => {
    let disposed = false;
    const scan = (): void => {
      if (disposed) return;
      const autoAccept = useSessionUIStore.getState().sessionPermissionAutoAccept;
      const dialogs = selectAutoAcceptConfirmDialogs(
        sessionStore.getState().reducer.bySession,
        (sessionId) => autoAccept[sessionId] === true,
        respondedRef.current,
      );
      for (const { sessionId, request } of dialogs) {
        respondedRef.current.add(request.requestId);
        respondToExtensionDialog(sessionId, request.requestId, { confirmed: true })
          .catch(() => {
            // The dialog is still pending: drop the claim so the next scan
            // retries instead of stranding it.
            respondedRef.current.delete(request.requestId);
          });
      }
    };
    scan();
    const unsubscribeSessions = sessionStore.subscribe(scan);
    // The shield can toggle while a dialog is already pending.
    const unsubscribeShield = useSessionUIStore.subscribe(scan);
    return () => {
      disposed = true;
      unsubscribeSessions();
      unsubscribeShield();
    };
  }, [sessionStore]);
};