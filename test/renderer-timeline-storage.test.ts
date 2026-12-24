import { expect, it, vi } from 'vitest';
import { boot, closeDom } from './renderer-timeline.harness.js';

it('binds only the current window storage and restores the original global on close', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const key = 'spikergpt.interfaceSounds';
  const first = await boot([], false, [], [], { storage: { [key]: 'off' } });
  expect(globalThis.localStorage).toBe(first.w.localStorage);
  const toggle = first.w.document.getElementById('studioSound') as HTMLButtonElement;
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  toggle.click();
  expect(first.w.localStorage.getItem(key)).toBe('on');
  expect(toggle.getAttribute('aria-pressed')).toBe('true');

  closeDom();
  expect(Object.getOwnPropertyDescriptor(globalThis, 'localStorage')).toEqual(original);

  vi.resetModules();
  const second = await boot([], false);
  expect(globalThis.localStorage).toBe(second.w.localStorage);
  expect(second.w.localStorage.getItem(key)).toBeNull();
  expect(second.w.document.getElementById('studioSound')!.getAttribute('aria-pressed')).toBe('true');
  closeDom();
  expect(Object.getOwnPropertyDescriptor(globalThis, 'localStorage')).toEqual(original);
});
