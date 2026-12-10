// Minimal type declarations for bun:test to satisfy tsc (same precedent as
// packages/ui/src/types/bun-test.d.ts). Only the subset used by our test
// files is declared.

declare module "bun:test" {
  export function describe(name: string, fn: () => void): void;
  export function test(name: string, fn: () => void | Promise<void>, timeout?: number): void;
  export function expect(value: unknown): {
    toEqual(expected: unknown): void;
    toBe(expected: unknown): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toBeNull(): void;
    toBeUndefined(): void;
    toBeDefined(): void;
    toMatchObject(expected: unknown): void;
    toMatch(expected: RegExp | string): void;
    toThrow(expected?: string | RegExp | (new (...args: never[]) => unknown)): void;
    toContain(expected: unknown): void;
    toContainEqual(expected: unknown): void;
    rejects: {
      toBeInstanceOf(expected: unknown): Promise<void>;
      toThrow(expected?: string | RegExp | (new (...args: never[]) => unknown)): Promise<void>;
    };
    resolves: {
      toBeInstanceOf(expected: unknown): Promise<void>;
      toEqual(expected: unknown): Promise<void>;
    };
    toBeGreaterThan(expected: number): void;
    toBeGreaterThanOrEqual(expected: number): void;
    toBeLessThan(expected: number): void;
    toHaveLength(expected: number): void;
    toBeInstanceOf(expected: unknown): void;
    not: {
      toEqual(expected: unknown): void;
      toBe(expected: unknown): void;
      toContain(expected: unknown): void;
      toBeNull(): void;
      toBeDefined(): void;
      toThrow(expected?: string | RegExp): void;
    };
  };
  export function beforeEach(fn: () => void | Promise<void>): void;
  export function afterEach(fn: () => void | Promise<void>): void;
  export function beforeAll(fn: () => void | Promise<void>): void;
  export function afterAll(fn: () => void | Promise<void>): void;
  export function mock<T extends (...args: never[]) => unknown>(fn?: T): T;
  export namespace mock {
    function module(moduleName: string, factory: () => unknown): void;
  }
}
