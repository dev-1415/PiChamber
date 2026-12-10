import { describe, expect, it } from 'vitest';

import { createPiServerEventBus } from './server-event-bus.js';

describe('Pi server event bus', () => {
  it('delivers a published announcement to every live listener', () => {
    const bus = createPiServerEventBus();
    const first = [];
    const second = [];
    bus.subscribe((name, payload) => first.push([name, payload]));
    bus.subscribe((name, payload) => second.push([name, payload]));
    expect(bus.size).toBe(2);

    bus.publish('settings-changed', { changedKeys: ['chatFontSize'] });

    expect(first).toEqual([['settings-changed', { changedKeys: ['chatFontSize'] }]]);
    expect(second).toEqual(first);
  });

  it('drops invalid names instead of writing a malformed frame', () => {
    const bus = createPiServerEventBus();
    const seen = [];
    bus.subscribe((name) => seen.push(name));
    bus.publish('bad\nname', {});
    bus.publish('has space', {});
    bus.publish('');
    bus.publish(42, {});
    bus.publish(undefined, {});
    expect(seen).toEqual([]);
    bus.publish('settings-changed', {});
    expect(seen).toEqual(['settings-changed']);
  });

  it('keeps delivering when one listener throws', () => {
    const bus = createPiServerEventBus();
    const seen = [];
    bus.subscribe(() => {
      throw new Error('dead connection');
    });
    bus.subscribe((name) => seen.push(name));
    expect(() => bus.publish('settings-changed', {})).not.toThrow();
    expect(seen).toEqual(['settings-changed']);
  });

  it('unsubscribes exactly once and stops delivery', () => {
    const bus = createPiServerEventBus();
    const seen = [];
    const unsubscribe = bus.subscribe((name) => seen.push(name));
    bus.publish('settings-changed', {});
    unsubscribe();
    unsubscribe();
    bus.publish('settings-changed', {});
    expect(seen).toEqual(['settings-changed']);
    expect(bus.size).toBe(0);
  });
});
