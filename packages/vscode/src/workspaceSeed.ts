// Seeds the server's UI settings with the workspace folder before the
// webview boots.
//
// Why: `useDirectoryStore` boots in the locally cached `lastDirectory` only
// until the server's settings arrive. When they carry no `lastDirectory`,
// the session-ui-store settings listener DISCARDS the cached boot directory
// ("Don't work in a folder"). Seeding the server setting makes the arriving
// settings confirm the boot directory instead, so the extension's workspace
// parity survives the UI's own reconciliation.
//
// The seed also registers the workspace folder as a project (read-modify-write
// over `settings.projects`): the sidebar's folder tree, session ownership, and
// the catalog feeder all key off the project registry, and without the entry
// the webview's session list stays empty for the folder the workspace boots
// in. An existing entry (label, icon, order) is never touched.
//
// The write uses the same partial-patch contract the UI itself relies on
// (`updateDesktopSettings({ lastDirectory })` → `PUT /api/pi/ui-settings`).
export interface WorkspaceSeedRequest {
  /** Loopback proxy origin the webview (and this seeder) talk to. */
  proxyOrigin: string;
  /** Absolute workspace folder to adopt as the boot directory. */
  workspaceRoot: string;
  /** Upstream server URL; part of the dedupe key (one seed per server). */
  serverUrl: string;
}

export interface WorkspaceSettingsSeeder {
  /** Seeds when needed; returns whether the setting is confirmed present. */
  seedIfNeeded(request: WorkspaceSeedRequest): Promise<boolean>;
}

const UI_SETTINGS_PATH = '/api/pi/ui-settings';

const sameProjectPath = (left: string, right: string): boolean =>
  left.replace(/\\/g, '/').toLowerCase() === right.replace(/\\/g, '/').toLowerCase();

export const createWorkspaceSettingsSeeder = (
  fetchImpl: typeof fetch = fetch,
  onLog?: (message: string) => void,
): WorkspaceSettingsSeeder => {
  let seededKey: string | null = null;
  return {
    async seedIfNeeded(request: WorkspaceSeedRequest): Promise<boolean> {
      const key = `${request.serverUrl}|${request.workspaceRoot}`;
      if (seededKey === key) return true;
      try {
        const body: Record<string, unknown> = { lastDirectory: request.workspaceRoot };
        // Register the workspace folder as a project when the user does not
        // have it yet. Read first so an existing entry (and its order, label,
        // icon) survives; a failed read simply skips the registration.
        try {
          const existing = await fetchImpl(`${request.proxyOrigin}${UI_SETTINGS_PATH}`, {
            headers: { Accept: 'application/json' },
          });
          if (existing.ok) {
            const settings = await existing.json().catch(() => null) as { projects?: unknown } | null;
            const projects = Array.isArray(settings?.projects) ? settings.projects : [];
            const registered = projects.some((entry) => (
              entry !== null && typeof entry === 'object'
              && typeof (entry as { path?: unknown }).path === 'string'
              && sameProjectPath((entry as { path: string }).path, request.workspaceRoot)
            ));
            if (!registered) {
              body.projects = [...projects, { path: request.workspaceRoot }];
            }
          }
        } catch {
          // Best-effort: without the read the folder just stays unregistered.
        }
        const response = await fetchImpl(`${request.proxyOrigin}${UI_SETTINGS_PATH}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(body),
        });
        if (!response.ok) {
          // A rejected seed is invisible otherwise: the UI just falls back to
          // "Don't work in a folder" with no trace of why.
          onLog?.(`[workspace-seed] ui-settings PUT rejected with ${response.status}`);
          return false;
        }
        seededKey = key;
        return true;
      } catch (error) {
        // Best-effort: a failed seed leaves the UI's own fallback behavior.
        onLog?.(`[workspace-seed] ui-settings PUT failed: ${error instanceof Error ? error.message : String(error)}`);
        return false;
      }
    },
  };
};
