import { describe, it, expect, vi } from 'vitest';

vi.mock('../stores/spaceStore', () => ({ useSpaceStore: { getState: () => ({ members: [], dmChannels: [] }) } }));
vi.mock('../stores/voiceStore', () => ({ useVoiceStore: { getState: () => ({}) } }));
vi.mock('./dmCall', () => ({ voiceSessionOrigin: () => '' }));

import { personKeyForVoiceUser, storedPersonVolume } from './voicePersonKey';

describe('personKeyForVoiceUser', () => {
  it('gives the same key to a person whatever row id an instance has for them', () => {
    const onNova = personKeyForVoiceUser('row-a', { id: 'row-a', homeUserId: 'bob', homeInstance: 'orbit.ddns.net' }, 'https://nova.ddns.net');
    const onOrbit = personKeyForVoiceUser('bob', { id: 'bob' }, 'https://orbit.ddns.net');
    expect(onNova).toBe(onOrbit);
  });

  it('keeps two native users with the same id on different instances apart', () => {
    expect(personKeyForVoiceUser('1', null, 'https://nova.ddns.net'))
      .not.toBe(personKeyForVoiceUser('1', null, 'https://orbit.ddns.net'));
  });
});

describe('storedPersonVolume', () => {
  it('prefers the person key, falls back to a legacy row id, then 100', () => {
    expect(storedPersonVolume(new Map([['h:u', 40], ['u', 70]]), 'h:u', 'u')).toBe(40);
    expect(storedPersonVolume(new Map([['u', 70]]), 'h:u', 'u')).toBe(70);
    expect(storedPersonVolume(new Map(), 'h:u', 'u')).toBe(100);
  });
});
