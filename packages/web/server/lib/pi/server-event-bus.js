/**
 * Server-originated event bus for live `/api/pi/events` connections.
 *
 * The session daemons own the stream's session frames; this bus carries
 * server-level announcements (e.g. `settings-changed` after a UI-settings
 * write) as named SSE events on the same connection, so every open surface
 * learns about a peer's change immediately instead of at its next poll.
 * OpenChamber parity: their settings-save broadcast invalidates the
 * recipient's cached document before its settings sync runs; here the
 * recipient's settings bridge turns the named event into a forced refresh.
 *
 * Listeners are per-connection (one `/api/pi/events` subscription each).
 * Announcements are notifications, not stream positions: a connection that
 * misses one (it was opening, backpressured, or the event name was invalid)
 * simply picks the change up at its next poll. A listener that throws never
 * breaks the other listeners or the publisher.
 */

/** SSE event names must survive the frame grammar without quoting. */
const EVENT_NAME_PATTERN = /^[A-Za-z0-9-]+$/;

export const createPiServerEventBus = () => {
  const listeners = new Set();
  return {
    /** Live connection listeners. */
    get size() {
      return listeners.size;
    },
    /**
     * Deliver `(name, payload)` to every live listener. Invalid names are
     * dropped rather than written into a malformed frame. Never throws.
     */
    publish: (name, payload) => {
      if (typeof name !== 'string' || !EVENT_NAME_PATTERN.test(name)) return;
      for (const listener of [...listeners]) {
        try {
          listener(name, payload);
        } catch {
          // A broken connection listener must not break the others.
        }
      }
    },
    /** Register a listener; returns an idempotent unsubscribe. */
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
