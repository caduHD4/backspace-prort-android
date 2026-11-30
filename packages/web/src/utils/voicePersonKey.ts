import { useSpaceStore } from '../stores/spaceStore';
import { useVoiceStore } from '../stores/voiceStore';
import { voiceSessionOrigin } from './dmCall';
import { userKey, type IdentityFields } from './identity';

/**
 * The key a per-person voice preference (the volume slider) is stored under.
 *
 * A LiveKit identity carries the participant's row id on the instance that
 * hosts the call, so the raw id names a different person on every other
 * instance and a federated person has a different id in every call. The
 * preference is therefore keyed by {@link userKey}, `<home host>:<home user id>`,
 * which is the same for every instance's row of the same person.
 *
 * `row` is the participant's user row as the session's instance issued it
 * (null when none is known: the participant is then native to that instance
 * and their id is their identity there).
 */
export function personKeyForVoiceUser(
  userId: string,
  row: IdentityFields | null | undefined,
  sessionOrigin: string,
): string {
  return userKey(row ?? { id: userId }, sessionOrigin);
}

/** {@link personKeyForVoiceUser} with the row looked up in the stores, as `useVoiceParticipantMeta` does. */
export function voicePersonKey(userId: string): string {
  const origin = voiceSessionOrigin(useVoiceStore.getState());
  const space = useSpaceStore.getState();
  const member = space.members.find((m) => m.userId === userId)?.user;
  if (member) return personKeyForVoiceUser(userId, member, origin);
  for (const dm of space.dmChannels) {
    const dmMember = dm.members?.find((m) => m.id === userId);
    if (dmMember) return personKeyForVoiceUser(userId, dmMember, origin);
  }
  const cached = useVoiceStore.getState().participants.find((p) => p.userId === userId)?.cachedUser;
  return personKeyForVoiceUser(userId, cached, origin);
}

/**
 * The stored volume for a person. Falls back to the entry an older version
 * saved under the bare row id, so existing settings are not lost.
 */
export function storedPersonVolume(volumes: ReadonlyMap<string, number>, personKey: string, userId: string): number {
  return volumes.get(personKey) ?? volumes.get(userId) ?? 100;
}
