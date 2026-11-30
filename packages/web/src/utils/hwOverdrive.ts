// packages/web/src/utils/hwOverdrive.ts
//
// Self-contained SDP profile override for hardware H.264 encoding.
// Zero imports from our codebase — operates at the WebRTC API layer.

let _active = false;
let _originalCreateOffer: typeof RTCPeerConnection.prototype.createOffer | null = null;
let _trackId: string | null = null;

const PROFILE_RE = /profile-level-id=(42e01f|42c01f)/gi;

/**
 * Rewrite the H.264 profile only inside the m= section that carries `trackId`.
 * An offer lists every transceiver of the publisher connection, so a blanket
 * rewrite also moved the webcam's H.264 to Main level 5.0 whenever the camera
 * was on while the share was published (or published during that window): the
 * camera's encoder and the SFU's negotiated profile disagreed and the camera
 * went black. Sections are identified by their `a=msid:` track id.
 */
export function rewriteSdp(sdp: string, trackId: string): string {
  const parts = sdp.split(/(?=^m=)/m);
  return parts
    .map((part) => {
      if (!part.startsWith('m=video')) return part;
      const msid = /^a=msid:\S+\s+(\S+)/m.exec(part);
      if (!msid || msid[1] !== trackId) return part;
      return part.replace(PROFILE_RE, 'profile-level-id=4d0032');
    })
    .join('');
}

/**
 * Activate the SDP profile override.
 * Patches RTCPeerConnection.prototype.createOffer to rewrite
 * H.264 Constrained Baseline (42e01f/42c01f) → Main Profile (4d0032) for the
 * m= section of `trackId` (the screen share) only.
 * No-op if already active.
 */
export function activate(trackId: string): void {
  _trackId = trackId;
  if (_active) return;

  _originalCreateOffer = RTCPeerConnection.prototype.createOffer;
  _active = true;

  // RTCPeerConnection.prototype.createOffer has two overloads in the WebRTC typings.
  // We cast through unknown to satisfy TypeScript while keeping the runtime shape correct.
  const patched: typeof RTCPeerConnection.prototype.createOffer = async function (
    this: RTCPeerConnection,
    options?: RTCOfferOptions,
  ): Promise<RTCSessionDescriptionInit> {
    const offer = await (_originalCreateOffer as (options?: RTCOfferOptions) => Promise<RTCSessionDescriptionInit>).call(this, options);
    if (_active && _trackId && offer.sdp) {
      return { type: offer.type, sdp: rewriteSdp(offer.sdp, _trackId) };
    }
    return offer;
  } as unknown as typeof RTCPeerConnection.prototype.createOffer;

  RTCPeerConnection.prototype.createOffer = patched;
}

/**
 * Deactivate the SDP profile override.
 * Restores the original createOffer prototype. No-op if not active.
 */
export function deactivate(): void {
  if (!_active) return;
  if (_originalCreateOffer) {
    RTCPeerConnection.prototype.createOffer = _originalCreateOffer;
    _originalCreateOffer = null;
  }
  _active = false;
  _trackId = null;
}

/** Check if the SDP override is currently active. */
export function isActive(): boolean {
  return _active;
}
