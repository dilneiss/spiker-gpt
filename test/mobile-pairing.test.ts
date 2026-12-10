import { describe, expect, it } from 'vitest';
import { findPrivateServeUrl } from '../src/main/mobile-pairing.js';

describe('private mobile pairing routes', () => {
  const address = 'desktop.tail123.ts.net:8443';
  const config = {
    TCP: { 8443: { HTTPS: true } },
    Web: { [address]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:8877' } } } }
  };

  it('finds the private HTTPS route for the mobile listener', () => {
    expect(findPrivateServeUrl(config, 8877)).toBe('https://' + address);
  });

  it('ignores public, non-HTTPS, and unrelated routes', () => {
    expect(findPrivateServeUrl({ ...config, AllowFunnel: { [address]: true } }, 8877)).toBeUndefined();
    expect(findPrivateServeUrl({ ...config, TCP: {} }, 8877)).toBeUndefined();
    expect(findPrivateServeUrl(config, 7000)).toBeUndefined();
    expect(findPrivateServeUrl(null, 8877)).toBeUndefined();
  });
});
