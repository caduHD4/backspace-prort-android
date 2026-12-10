import { describe, expect, it } from 'vitest';
import { CUSTOM_STATUS_MAX_EXPIRY_MS, isValidCustomStatusExpiry } from '@backspace/shared/src/constants';
import { CUSTOM_STATUS_CLEAR_AFTER, customStatusExpiryFor, isCustomStatusClearAfter } from './customStatusExpiry';

describe('customStatusExpiryFor', () => {
  const now = new Date(2026, 11, 10, 23, 15, 0, 0);

  it('keeps the status for never', () => {
    expect(customStatusExpiryFor('never', now)).toBeNull();
  });

  it('adds fixed spans', () => {
    expect(customStatusExpiryFor('30m', now)).toBe(now.getTime() + 30 * 60 * 1000);
    expect(customStatusExpiryFor('1h', now)).toBe(now.getTime() + 60 * 60 * 1000);
    expect(customStatusExpiryFor('4h', now)).toBe(now.getTime() + 4 * 60 * 60 * 1000);
    expect(customStatusExpiryFor('week', now)).toBe(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  });

  it('ends today at the next local midnight', () => {
    expect(customStatusExpiryFor('today', now)).toBe(new Date(2026, 11, 11, 0, 0, 0, 0).getTime());
  });

  it('only produces expiries the server accepts', () => {
    for (const choice of CUSTOM_STATUS_CLEAR_AFTER) {
      const expiry = customStatusExpiryFor(choice, now);
      if (expiry !== null) expect(isValidCustomStatusExpiry(expiry, now.getTime())).toBe(true);
    }
    expect(isValidCustomStatusExpiry(now.getTime() + CUSTOM_STATUS_MAX_EXPIRY_MS + 1, now.getTime())).toBe(false);
  });

  it('recognises the choices', () => {
    expect(isCustomStatusClearAfter('4h')).toBe(true);
    expect(isCustomStatusClearAfter('forever')).toBe(false);
  });
});
