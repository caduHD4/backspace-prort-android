import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Track, type Room } from 'livekit-client';
vi.mock('../audio/AudioManager', () => ({
  AudioManager: { getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) },
}));

import { useVoiceStore } from '../stores/voiceStore';
import { forgetWhisperParticipant, receiveWhisper, resetWhispers, startWhisper, stopWhisper } from './whisper';
import { encodeWhisperSignal, parseWhisperSignal, WHISPER_TOPIC } from './whisperProtocol';

function fakeRoom() {
  const setTrackSubscriptionPermissions = vi.fn();
  const publishData = vi.fn().mockResolvedValue(undefined);
  const room = {
    localParticipant: {
      identity: '1:me',
      getTrackPublications: () => [
        { source: Track.Source.Microphone, trackSid: 'TR_mic' },
        { source: Track.Source.ScreenShare, trackSid: 'TR_screen' },
      ],
      setTrackSubscriptionPermissions,
      publishData,
    },
    remoteParticipants: new Map([
      ['2:bia', { identity: '2:bia' }],
      ['3:cleo', { identity: '3:cleo' }],
    ]),
  } as unknown as Room;
  return { room, setTrackSubscriptionPermissions, publishData };
}

describe('whisper protocol', () => {
  it('round-trips the signal and rejects anything else', () => {
    expect(parseWhisperSignal(encodeWhisperSignal(true))).toEqual({ type: 'whisper', active: true });
    expect(parseWhisperSignal(encodeWhisperSignal(false))).toEqual({ type: 'whisper', active: false });
    expect(parseWhisperSignal(new TextEncoder().encode('{"type":"x"}'))).toBeNull();
    expect(parseWhisperSignal(new TextEncoder().encode('nope'))).toBeNull();
  });
});

describe('whisper', () => {
  beforeEach(() => {
    resetWhispers();
    useVoiceStore.setState({ isMuted: false, isDeafened: false });
  });

  it('lets only the target subscribe to the microphone, and everyone to the rest', () => {
    const { room, setTrackSubscriptionPermissions, publishData } = fakeRoom();
    expect(startWhisper(room, '2:bia')).toBe(true);
    expect(setTrackSubscriptionPermissions).toHaveBeenCalledWith(false, [
      { participantIdentity: '2:bia', allowAll: true },
      { participantIdentity: '3:cleo', allowedTrackSids: ['TR_screen'] },
    ]);
    expect(publishData).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ topic: WHISPER_TOPIC, destinationIdentities: ['2:bia'] }));
    expect([...useVoiceStore.getState().whisperUserIds].sort()).toEqual(['1', '2']);
  });

  it('restores everyone when it ends', () => {
    const { room, setTrackSubscriptionPermissions } = fakeRoom();
    startWhisper(room, '2:bia');
    stopWhisper(room);
    expect(setTrackSubscriptionPermissions).toHaveBeenLastCalledWith(true);
    expect(useVoiceStore.getState().whisperUserIds.size).toBe(0);
  });

  it('does not start while muted, deafened or already whispering', () => {
    const { room } = fakeRoom();
    useVoiceStore.setState({ isMuted: true });
    expect(startWhisper(room, '2:bia')).toBe(false);
    useVoiceStore.setState({ isMuted: false, isDeafened: true });
    expect(startWhisper(room, '2:bia')).toBe(false);
    useVoiceStore.setState({ isDeafened: false });
    expect(startWhisper(room, '2:bia')).toBe(true);
    expect(startWhisper(room, '3:cleo')).toBe(false);
  });

  it('marks both sides of a whisper received, and forgets it when they leave', () => {
    const { room } = fakeRoom();
    receiveWhisper(room, '2:bia', true);
    expect([...useVoiceStore.getState().whisperUserIds].sort()).toEqual(['1', '2']);
    forgetWhisperParticipant(room, '2:bia');
    expect(useVoiceStore.getState().whisperUserIds.size).toBe(0);
  });
});
