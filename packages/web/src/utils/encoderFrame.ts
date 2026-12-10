/**
 * Prepares a decoded frame for the WebRTC encoder, on the GPU (2D canvas
 * `drawImage`, no pixel readback):
 *
 * - Some hardware WebRTC paths scale the coded surface instead of its visible
 *   rectangle, so padded frames are materialized at display size.
 * - When `target` names a size and the frame is another, it is scaled to it.
 *   The fallback capture's NVENC stream arrives at source size on purpose
 *   (scaling inside ffmpeg went through the CPU; see desktop gameCapture.ts).
 *   A missing width follows the height at the frame's aspect, rounded even.
 *
 * Ordinary frames already at the target size pass through untouched.
 */
export function createEncoderFrameNormalizer(
  target: () => { width?: number; height?: number } = () => ({}),
): (frame: VideoFrame) => VideoFrame {
  let canvas: OffscreenCanvas | undefined;
  let context: OffscreenCanvasRenderingContext2D | null = null;
  return (frame) => {
    // A frame without a usable size has nothing to scale against.
    if (!(frame.displayWidth > 0 && frame.displayHeight > 0)) return frame;
    const visible = frame.visibleRect;
    const padded = !!visible && !(visible.x === 0 && visible.y === 0
      && visible.width === frame.codedWidth && visible.height === frame.codedHeight);
    const wanted = target();
    const height = wanted.height && wanted.height >= 16 ? wanted.height : frame.displayHeight;
    const width = wanted.width && wanted.width >= 16
      ? wanted.width
      : (wanted.height ? Math.max(2, Math.round((frame.displayWidth * height) / frame.displayHeight / 2) * 2) : frame.displayWidth);
    const resize = width !== frame.displayWidth || height !== frame.displayHeight;
    if (!padded && !resize) return frame;
    if (!canvas) {
      canvas = new OffscreenCanvas(width, height);
      context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('Encoder frame surface unavailable');
    }
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    // drawImage honors visibleRect; all visible rows survive this conversion.
    context!.drawImage(frame, 0, 0, width, height);
    return new VideoFrame(canvas, {
      timestamp: frame.timestamp,
      ...(frame.duration !== null ? { duration: frame.duration } : {}),
    });
  };
}
