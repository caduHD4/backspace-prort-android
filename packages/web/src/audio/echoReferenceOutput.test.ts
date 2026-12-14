import { describe, expect, it } from 'vitest';
import { needsEchoReferenceLoopback, preferHighQualityOpus } from './echoReferenceOutput';

describe('needsEchoReferenceLoopback', () => {
  it('is needed on desktop Chromium engines only', () => {
    const chromium = [{ brand: 'Brave' }, { brand: 'Chromium' }];
    expect(needsEchoReferenceLoopback({ brands: chromium, mobile: false })).toBe(true);
    expect(needsEchoReferenceLoopback({ brands: chromium, mobile: true })).toBe(false);
    expect(needsEchoReferenceLoopback({ brands: [{ brand: 'Other' }], mobile: false })).toBe(false);
    expect(needsEchoReferenceLoopback(undefined)).toBe(false);
  });
});

describe('preferHighQualityOpus', () => {
  const sdp = 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 minptime=10;usedtx=1;useinbandfec=1\r\n';

  it('asks for stereo at full bitrate and no discontinuous transmission', () => {
    expect(preferHighQualityOpus(sdp)).toContain(
      'a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1;maxaveragebitrate=510000;usedtx=0\r\n',
    );
  });

  it('leaves a description without Opus alone', () => {
    expect(preferHighQualityOpus('m=audio 9 RTP 0\r\n')).toBe('m=audio 9 RTP 0\r\n');
  });
});
