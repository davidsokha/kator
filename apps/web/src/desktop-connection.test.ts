import { describe, expect, it } from 'vitest';
import { readInjectedConnection } from './desktop-connection.js';

describe('desktop connection injection', () => {
  it('reads a valid connection injected by the desktop shell', () => {
    expect(
      readInjectedConnection({
        __KATOR_BOOTSTRAP__: {
          serverUrl: 'http://127.0.0.1:41234',
          projectId: 'proj-1',
          token: 'capability-token',
        },
      }),
    ).toEqual({
      serverUrl: 'http://127.0.0.1:41234',
      projectId: 'proj-1',
      token: 'capability-token',
    });
  });

  it('rejects missing or malformed injections', () => {
    expect(readInjectedConnection(undefined)).toBeNull();
    expect(readInjectedConnection({})).toBeNull();
    expect(readInjectedConnection({ __KATOR_BOOTSTRAP__: null })).toBeNull();
    expect(
      readInjectedConnection({ __KATOR_BOOTSTRAP__: { serverUrl: '', token: 'x' } }),
    ).toBeNull();
    expect(
      readInjectedConnection({ __KATOR_BOOTSTRAP__: { serverUrl: 'http://127.0.0.1:1' } }),
    ).toBeNull();
  });
});
