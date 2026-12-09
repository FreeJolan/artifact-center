// Server-Timing for every response: total time in the app, and the parts spent in the database and in storage.
// The timings of the request being handled live in async local storage, so code reports into them from anywhere.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { BlobStore } from '@artifact-center/storage';
import type { MiddlewareHandler } from 'hono';

type Timings = Map<string, number>;
const current = new AsyncLocalStorage<Timings>();

/** Adds `milliseconds` to the `name` timing of the request being handled, if any. */
export function recordTiming(name: string, milliseconds: number): void {
  const timings = current.getStore();
  if (timings) timings.set(name, (timings.get(name) ?? 0) + milliseconds);
}

/**
 * Captures the request being handled now and returns a function that adds a duration to its `name` timing later,
 * from any async context (database drivers report from socket events).
 */
export function timingFor(name: string): (milliseconds: number) => void {
  const timings = current.getStore();
  return (milliseconds) => {
    if (timings) timings.set(name, (timings.get(name) ?? 0) + milliseconds);
  };
}

async function measure<T>(name: string, work: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await work();
  } finally {
    recordTiming(name, performance.now() - start);
  }
}

/** The same store, reporting the time its calls take as `storage`. */
export function timedStore(store: BlobStore): BlobStore {
  return new Proxy(store, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        const result = value.apply(target, args);
        return result instanceof Promise ? measure('storage', () => result) : result;
      };
    },
  });
}

export function serverTiming(): MiddlewareHandler {
  return async (c, next) => {
    const timings: Timings = new Map();
    const start = performance.now();
    await current.run(timings, () => next());
    const parts = [`app;dur=${(performance.now() - start).toFixed(1)}`];
    for (const [name, milliseconds] of timings) parts.push(`${name};dur=${milliseconds.toFixed(1)}`);
    const headers = new Headers(c.res.headers);
    headers.set('Server-Timing', parts.join(', '));
    c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers });
  };
}
