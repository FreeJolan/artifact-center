import { getDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { describe, expect, it } from 'vitest';
import { describeFetchError } from './http';

describe('network errors', () => {
  it('names the underlying cause of a failed fetch', () => {
    const error = new TypeError('fetch failed', {
      cause: Object.assign(new Error('Connect Timeout Error'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
    });
    expect(describeFetchError(error)).toBe('Connect Timeout Error [UND_ERR_CONNECT_TIMEOUT]');
    expect(describeFetchError(new Error('plain'))).toBe('plain');
  });

  it('gives each address of a host more than Node’s default 250 ms to connect', () => {
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBeGreaterThanOrEqual(2500);
  });
});
