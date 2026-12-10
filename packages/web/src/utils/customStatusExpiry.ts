/**
 * The "Clear after" choices offered next to the custom status, and the epoch
 * time each one means. Pure so the menu and its tests agree on the instant.
 */
export const CUSTOM_STATUS_CLEAR_AFTER = ['never', '30m', '1h', '4h', 'today', 'week'] as const;
export type CustomStatusClearAfter = typeof CUSTOM_STATUS_CLEAR_AFTER[number];

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function isCustomStatusClearAfter(value: string): value is CustomStatusClearAfter {
  return (CUSTOM_STATUS_CLEAR_AFTER as readonly string[]).includes(value);
}

/**
 * When a status saved at `now` with this choice clears itself, or null for
 * `never`. `today` is the next local midnight, so a status set at 11 pm still
 * lasts until the day ends rather than for a fixed span.
 */
export function customStatusExpiryFor(choice: CustomStatusClearAfter, now: Date): number | null {
  const at = now.getTime();
  switch (choice) {
    case 'never':
      return null;
    case '30m':
      return at + 30 * MINUTE;
    case '1h':
      return at + HOUR;
    case '4h':
      return at + 4 * HOUR;
    case 'today': {
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      return midnight.getTime();
    }
    case 'week':
      return at + 7 * DAY;
  }
}
