import i18n from '../../../i18n';
import type { ContextMenuItem } from '../../../stores/contextMenuStore';
import { getApiForOrigin } from '../../../stores/spaceStore';
import { applySpaceMemberUpdate } from '../../../stores/spaceMemberUpdates';
import { useUIStore } from '../../../stores/uiStore';
import { describeError } from '../../../i18n/errors';
import type { MemberTarget } from './memberRoleActions';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * The durations the Time out submenu offers, shortest first. The server takes
 * any end up to 28 days ahead (`MAX_MEMBER_TIMEOUT_MS`); these are the ones
 * the menu names.
 */
export const MEMBER_TIMEOUT_PRESETS = [
  { key: 'minute1', ms: MINUTE },
  { key: 'minutes5', ms: 5 * MINUTE },
  { key: 'minutes10', ms: 10 * MINUTE },
  { key: 'hour1', ms: HOUR },
  { key: 'day1', ms: DAY },
  { key: 'week1', ms: 7 * DAY },
] as const;

export type MemberTimeoutPresetKey = (typeof MEMBER_TIMEOUT_PRESETS)[number]['key'];

/**
 * Starts (`until` an epoch ms) or removes (`until` null) a member's timeout,
 * on the instance that hosts the space. The member row updates from the
 * answer; a refusal shows the server's reason.
 */
export async function setMemberTimeout(target: MemberTarget, until: number | null): Promise<void> {
  try {
    const updated = await getApiForOrigin(target.origin).spaces.updateMember(target.spaceId, target.userId, { timedOutUntil: until });
    applySpaceMemberUpdate(target.origin, updated);
  } catch (error) {
    useUIStore.getState().addToast(describeError(error), 'warning');
  }
}

/**
 * The timeout items of the member menu: a "Time out" submenu with the
 * presets, or "Remove timeout" while one is in effect. Empty when the viewer
 * may not moderate the member (`allowed`: MODERATE_MEMBERS, a higher rank,
 * not the owner, not themselves, the gate Kick uses). The server still
 * refuses a member who holds Administrator, which the client cannot always see.
 */
export function memberTimeoutMenuItems(target: MemberTarget, allowed: boolean, active: boolean): ContextMenuItem[] {
  if (!allowed) return [];
  if (active) {
    return [{
      type: 'action',
      key: 'remove-timeout',
      label: i18n.t('spaces:members.menu.removeTimeout'),
      onClick: () => { void setMemberTimeout(target, null); },
    }];
  }
  return [{
    type: 'submenu',
    key: 'timeout',
    label: i18n.t('spaces:members.menu.timeout'),
    children: MEMBER_TIMEOUT_PRESETS.map((preset) => ({
      type: 'action' as const,
      key: `timeout-${preset.key}`,
      label: i18n.t(`spaces:members.menu.timeoutPresets.${preset.key}`),
      danger: true,
      onClick: () => { void setMemberTimeout(target, Date.now() + preset.ms); },
    })),
  }];
}
