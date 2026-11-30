import { describe, expect, it } from 'vitest';
import { rewriteSdp } from './hwOverdrive';

const section = (mid: string, track: string) =>
  `m=video 9 UDP/TLS/RTP/SAVPF 102\r\na=mid:${mid}\r\na=msid:stream ${track}\r\na=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f\r\n`;

describe('rewriteSdp', () => {
  it('rewrites only the section of the screen share track, never the camera', () => {
    const sdp = `v=0\r\n${section('1', 'camera-track')}${section('2', 'screen-track')}`;
    const out = rewriteSdp(sdp, 'screen-track');
    const [, camera, screen] = out.split(/(?=^m=)/m);
    expect(camera).toContain('profile-level-id=42e01f');
    expect(screen).toContain('profile-level-id=4d0032');
  });

  it('leaves the offer untouched when no section carries the track', () => {
    const sdp = `v=0\r\n${section('1', 'camera-track')}`;
    expect(rewriteSdp(sdp, 'screen-track')).toBe(sdp);
  });
});
