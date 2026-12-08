import { describe, expect, it } from 'vitest';
import { isAllowedDevRequest } from './dev-request-guard.js';

describe('dev-only route guard', () => {
  it('allows same-origin requests to the loopback dev server', () => {
    expect(isAllowedDevRequest({ host: '127.0.0.1:5173' }, 5173)).toBe(true);
    expect(
      isAllowedDevRequest(
        {
          host: 'localhost:5173',
          origin: 'http://localhost:5173',
          'sec-fetch-site': 'same-origin',
        },
        5173,
      ),
    ).toBe(true);
    expect(isAllowedDevRequest({ host: '[::1]:5173', 'sec-fetch-site': 'none' }, 5173)).toBe(true);
  });

  it('rejects other sites, rebinding hosts and other ports', () => {
    expect(isAllowedDevRequest({}, 5173)).toBe(false);
    expect(isAllowedDevRequest({ host: 'evil.example:5173' }, 5173)).toBe(false);
    expect(isAllowedDevRequest({ host: '127.0.0.1:4173' }, 5173)).toBe(false);
    expect(isAllowedDevRequest({ host: '127.0.0.1' }, 5173)).toBe(false);
    expect(
      isAllowedDevRequest({ host: '127.0.0.1:5173', origin: 'https://evil.example' }, 5173),
    ).toBe(false);
    expect(
      isAllowedDevRequest({ host: '127.0.0.1:5173', 'sec-fetch-site': 'cross-site' }, 5173),
    ).toBe(false);
    expect(
      isAllowedDevRequest({ host: '127.0.0.1:5173', 'sec-fetch-site': 'same-site' }, 5173),
    ).toBe(false);
  });
});
