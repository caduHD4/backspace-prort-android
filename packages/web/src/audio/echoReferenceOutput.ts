/**
 * Plays the app's mix through a path the browser's echo canceller can hear.
 *
 * Chromium's echo canceller takes as its reference the audio of WebRTC remote
 * tracks played by a media element. What Web Audio sends to `ctx.destination`
 * is not part of it, so a mix played that way comes back through the microphone
 * untouched: the others hear themselves. This output sends the mix through a
 * peer connection to ourselves and plays the received track on an `<audio>`
 * element, which makes it a remote track like any other.
 */

/** How long the two local peers get to connect before the direct output is kept. */
const CONNECT_TIMEOUT_MS = 5000;
/** A connection that stays `disconnected` this long is given up: meanwhile nothing is heard. */
const DISCONNECT_GRACE_MS = 3000;

/** The mix carries shared-screen audio too, so it must not be squeezed as speech. */
const OPUS_PARAMS = 'stereo=1;sprop-stereo=1;maxaveragebitrate=510000;usedtx=0';

export interface UserAgentData {
  brands: ReadonlyArray<{ brand: string }>;
  mobile: boolean;
}

/**
 * Whether this engine needs the loopback: desktop Chromium does. Firefox and
 * Safari do not report `userAgentData`, and phones have their own echo path.
 */
export function needsEchoReferenceLoopback(ua: UserAgentData | undefined): boolean {
  if (!ua || ua.mobile) return false;
  return ua.brands.some((entry) => entry.brand === 'Chromium');
}

/** Asks Opus for stereo music quality in a session description. */
export function preferHighQualityOpus(sdp: string): string {
  const payload = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp)?.[1];
  if (!payload) return sdp;
  return sdp.replace(new RegExp(`a=fmtp:${payload} ([^\r\n]*)`), (_line, params: string) => {
    const kept = params.split(';').filter((param) => !/^(stereo|sprop-stereo|maxaveragebitrate|usedtx)=/.test(param));
    return `a=fmtp:${payload} ${[...kept, OPUS_PARAMS].join(';')}`;
  });
}

export class EchoReferenceOutput {
  private disconnectTimer: ReturnType<typeof setTimeout> | undefined;

  private constructor(
    /** Connect the mix here. */
    readonly input: MediaStreamAudioDestinationNode,
    private readonly sender: RTCPeerConnection,
    private readonly receiver: RTCPeerConnection,
    private readonly element: HTMLAudioElement,
  ) {}

  /**
   * Builds the loopback and starts playing on `sinkId` ('' is the default
   * device). Rejects when the peers cannot connect or playback is refused.
   */
  static async open(ctx: AudioContext, sinkId: string, onFailed: () => void): Promise<EchoReferenceOutput> {
    const input = ctx.createMediaStreamDestination();
    const sender = new RTCPeerConnection();
    const receiver = new RTCPeerConnection();
    // Never added to the document: the app silences <audio> elements it finds there.
    const element = new Audio();
    const output = new EchoReferenceOutput(input, sender, receiver, element);

    try {
      sender.onicecandidate = (e) => { if (e.candidate) receiver.addIceCandidate(e.candidate).catch(() => {}); };
      receiver.onicecandidate = (e) => { if (e.candidate) sender.addIceCandidate(e.candidate).catch(() => {}); };

      const remote = new Promise<MediaStreamTrack>((resolve) => { receiver.ontrack = (e) => resolve(e.track); });
      const connected = new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Echo reference loopback timed out')), CONNECT_TIMEOUT_MS);
        receiver.onconnectionstatechange = () => {
          clearTimeout(output.disconnectTimer);
          if (receiver.connectionState === 'disconnected') {
            output.disconnectTimer = setTimeout(onFailed, DISCONNECT_GRACE_MS);
          } else if (receiver.connectionState === 'connected') {
            clearTimeout(timeout);
            resolve();
          } else if (receiver.connectionState === 'failed') {
            clearTimeout(timeout);
            reject(new Error('Echo reference loopback failed'));
            onFailed();
          }
        };
      });
      // Observed below; this keeps an early throw from leaving a rejection unhandled.
      connected.catch(() => {});

      for (const track of input.stream.getAudioTracks()) sender.addTrack(track, input.stream);
      const offer = await sender.createOffer();
      const tunedOffer = { type: offer.type, sdp: preferHighQualityOpus(offer.sdp ?? '') };
      await sender.setLocalDescription(tunedOffer);
      await receiver.setRemoteDescription(tunedOffer);
      const answer = await receiver.createAnswer();
      const tunedAnswer = { type: answer.type, sdp: preferHighQualityOpus(answer.sdp ?? '') };
      await receiver.setLocalDescription(tunedAnswer);
      await sender.setRemoteDescription(tunedAnswer);

      element.srcObject = new MediaStream([await remote]);
      await connected;
      await output.setSinkId(sinkId);
      await element.play();
      return output;
    } catch (err) {
      output.close();
      throw err;
    }
  }

  async setSinkId(sinkId: string): Promise<void> {
    if (!('setSinkId' in this.element) || this.element.sinkId === sinkId) return;
    await this.element.setSinkId(sinkId);
  }

  close(): void {
    clearTimeout(this.disconnectTimer);
    this.element.pause();
    this.element.srcObject = null;
    this.sender.close();
    this.receiver.close();
  }
}
