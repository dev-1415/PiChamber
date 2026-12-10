import { subscribePiServerEvents } from '@/lib/pi/serverEvents';
import { refreshDesktopSettings } from '@/lib/persistence';

/**
 * OpenChamber parity (their `useSettingsFileSync`): when any surface saves
 * shared settings the server announces it on the event stream
 * (`settings-changed`), and every other surface re-reads immediately
 * instead of waiting for its next scheduled poll.
 *
 * A burst of announcements coalesces into one refresh. A refresh that
 * fails changes nothing — the announcement is a notification, not a
 * position, and the next announcement or the scheduled poll retries. The
 * saving client's own announcement lands as a harmless no-op refresh.
 *
 * Returns the stop function; call it where the settings lifecycle stops.
 */
export const startSettingsPeerSync = (): (() => void) => {
  let active = true;
  let running = false;
  let pending = false;

  const refresh = async (): Promise<void> => {
    pending = true;
    if (running) return;
    running = true;
    try {
      while (active && pending) {
        pending = false;
        await refreshDesktopSettings({ force: true });
      }
    } finally {
      running = false;
    }
  };

  const unsubscribe = subscribePiServerEvents((event) => {
    if (!active || event.name !== 'settings-changed') return;
    void refresh();
  });

  return () => {
    active = false;
    unsubscribe();
  };
};
