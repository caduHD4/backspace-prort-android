import { Track, type Room } from 'livekit-client';
import { useVoiceStore } from '../stores/voiceStore';
import { encodeWhisperSignal, WHISPER_TOPIC } from './whisperProtocol';

/** The identity this client is whispering to right now, or null. */
let outgoingTarget: string | null = null;
/** Identities currently whispering to this client. */
const incoming = new Set<string>();

/** The user id part of a LiveKit identity (`<userId>:<name>`). */
function userIdOf(identity: string): string {
  const sep = identity.indexOf(':');
  return sep === -1 ? identity : identity.substring(0, sep);
}

/**
 * Publishes who is involved in a whisper to the store, as user ids, for the
 * speaking rings: both sides of an outgoing whisper and of every incoming one.
 */
function syncStore(room: Room | null): void {
  const ids = new Set<string>();
  const self = room?.localParticipant.identity;
  if (outgoingTarget) {
    ids.add(userIdOf(outgoingTarget));
    if (self) ids.add(userIdOf(self));
  }
  for (const identity of incoming) {
    ids.add(userIdOf(identity));
    if (self) ids.add(userIdOf(self));
  }
  useVoiceStore.getState().setWhisperUserIds(ids);
}

/**
 * Starts whispering to one participant: from now on only they may subscribe
 * to this client's microphone. Everyone else keeps the other tracks (camera,
 * screen share). Returns false when a whisper cannot start (muted, deafened,
 * not connected, or already whispering).
 */
export function startWhisper(room: Room, targetIdentity: string): boolean {
  const { isMuted, isDeafened } = useVoiceStore.getState();
  if (isMuted || isDeafened || outgoingTarget) return false;
  if (targetIdentity === room.localParticipant.identity) return false;

  const nonMicSids = room.localParticipant.getTrackPublications()
    .filter((publication) => publication.source !== Track.Source.Microphone && publication.trackSid)
    .map((publication) => publication.trackSid);
  const permissions = [...room.remoteParticipants.values()].map((participant) => (
    participant.identity === targetIdentity
      ? { participantIdentity: participant.identity, allowAll: true }
      : { participantIdentity: participant.identity, allowedTrackSids: nonMicSids }
  ));
  room.localParticipant.setTrackSubscriptionPermissions(false, permissions);
  room.localParticipant
    .publishData(encodeWhisperSignal(true), { reliable: true, topic: WHISPER_TOPIC, destinationIdentities: [targetIdentity] })
    .catch(() => undefined);
  outgoingTarget = targetIdentity;
  syncStore(room);
  return true;
}

/** Ends the whisper: everyone may subscribe to the microphone again. */
export function stopWhisper(room: Room | null): void {
  const target = outgoingTarget;
  if (!target) return;
  outgoingTarget = null;
  if (room) {
    room.localParticipant.setTrackSubscriptionPermissions(true);
    room.localParticipant
      .publishData(encodeWhisperSignal(false), { reliable: true, topic: WHISPER_TOPIC, destinationIdentities: [target] })
      .catch(() => undefined);
  }
  syncStore(room);
}

/** A whisper signal from another participant, addressed to this client. */
export function receiveWhisper(room: Room, fromIdentity: string, active: boolean): void {
  if (active) incoming.add(fromIdentity);
  else incoming.delete(fromIdentity);
  syncStore(room);
}

/** A participant left the room: any whisper involving them is over. */
export function forgetWhisperParticipant(room: Room | null, identity: string): void {
  const hadIncoming = incoming.delete(identity);
  const hadOutgoing = outgoingTarget === identity;
  if (hadOutgoing) outgoingTarget = null;
  if (hadIncoming || hadOutgoing) syncStore(room);
}

/** The room is gone: forget every whisper. */
export function resetWhispers(): void {
  outgoingTarget = null;
  incoming.clear();
  useVoiceStore.getState().setWhisperUserIds(new Set());
}
