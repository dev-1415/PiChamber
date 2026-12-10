/**
 * Server-originated Pi events that ride the `/api/pi/events` connection as
 * named SSE frames (the server publishes them through its server-event bus).
 *
 * Session frames stay protocol-guarded (`isPiEvent`) and feed the session
 * reducer. These are surface-level notifications keyed by event name — for
 * example `settings-changed` after any surface saves shared settings — so a
 * peer's change reaches every open surface immediately instead of at its
 * next poll. The WebSocket transport carries JSON session frames only, so
 * native-mobile surfaces do not receive these; they refresh on focus and
 * resume instead.
 */

interface PiServerEvent {
  name: string;
  payload: unknown;
}

type PiServerEventSubscriber = (event: PiServerEvent) => void;

const subscribers = new Set<PiServerEventSubscriber>();

/** Subscribe to server-originated events; returns the unsubscribe. */
export const subscribePiServerEvents = (subscriber: PiServerEventSubscriber): (() => void) => {
  subscribers.add(subscriber);
  return () => {
    subscribers.delete(subscriber);
  };
};

/** Deliver one event; a throwing subscriber never breaks the others. */
export const notifyPiServerEvent = (name: string, payload: unknown): void => {
  for (const subscriber of [...subscribers]) {
    try {
      subscriber({ name, payload });
    } catch {
      // One broken subscriber must not break the others.
    }
  }
};
