import { centerCrop } from './studio-state.js';

export function signalPeak(samples) {
  let peak = 0;
  for (const value of samples) peak = Math.max(peak, Math.abs(value));
  return peak;
}

export function prepareVideo(stage, format) {
  const portrait = format === 'portrait';
  const surface = portrait ? document.createElement('canvas') : stage;
  let context;
  if (portrait) {
    surface.width = 720;
    surface.height = 1280;
    context = surface.getContext('2d', { alpha: false });
  }
  const explicit = typeof window.CanvasCaptureMediaStreamTrack?.prototype.requestFrame === 'function';
  const stream = surface.captureStream(explicit ? 0 : portrait ? 30 : 60);
  const track = stream.getVideoTracks()[0];
  let last = -Infinity;
  function capture(now) {
    if (!track || (portrait && now - last < 32)) return;
    if (portrait) {
      const source = centerCrop(stage.width, stage.height, 9 / 16);
      context.drawImage(stage, source.x, source.y, source.w, source.h, 0, 0, surface.width, surface.height);
    }
    track.requestFrame?.();
    last = now;
  }
  return { tracks: stream.getTracks(), track, capture, portrait };
}
