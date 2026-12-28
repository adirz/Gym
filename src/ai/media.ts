import { isAndroidApp, keepScreenOnNatively } from '../native';

/**
 * Client-side media compression & Android PWA device utilities
 * (Wake Lock, Haptic Vibration, Base64 conversion).
 */

export async function compressImageFile(
  file: Blob,
  maxDimension = 1024,
  quality = 0.82,
): Promise<{ blob: Blob; base64: string; mimeType: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode JPEG'))),
      'image/jpeg',
      quality,
    );
  });

  const base64 = await blobToBase64(blob);
  return { blob, base64, mimeType: 'image/jpeg' };
}

export async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result ?? '');
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

export function vibratePattern(pattern: number | number[]): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Ignore on unsupported devices
  }
}

export interface WakeLockHandle {
  release: () => Promise<void>;
}

export async function acquireWakeLock(): Promise<WakeLockHandle | null> {
  try {
    if (isAndroidApp) return await keepScreenOnNatively();
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
    };
    if (nav.wakeLock) {
      const sentinel = await nav.wakeLock.request('screen');
      return { release: () => sentinel.release() };
    }
  } catch {
    // Wake lock rejected or unsupported
  }
  return null;
}

export function seekVideo(video: HTMLVideoElement, timeSec: number): Promise<void> {
  return new Promise((resolve) => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked);
    video.currentTime = Math.min(timeSec, Math.max(0, (video.duration || 1) - 0.05));
    // Safety timeout in case seeked doesn't fire when already at target
    setTimeout(() => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    }, 350);
  });
}

const MAX_FRAMES = 12;
const FRAME_WIDTH = 512;

/** Still frames spread evenly over a clip, for AI services that take pictures but no video. */
export async function extractVideoFrames(
  video: Blob,
): Promise<{ timeSec: number; mimeType: string; base64: string }[]> {
  const el = document.createElement('video');
  const url = URL.createObjectURL(video);
  try {
    el.muted = true;
    el.playsInline = true;
    el.preload = 'auto';
    await new Promise<void>((resolve, reject) => {
      el.onloadeddata = () => resolve();
      el.onerror = () => reject(new Error('This phone cannot read that video. Try another clip.'));
      el.src = url;
    });
    const duration = Number.isFinite(el.duration) ? el.duration : 0;
    const count = Math.min(MAX_FRAMES, Math.max(1, Math.ceil(duration * 2)));
    const scale = Math.min(1, FRAME_WIDTH / Math.max(1, el.videoWidth));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(el.videoWidth * scale);
    canvas.height = Math.round(el.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx || !canvas.width || !canvas.height) throw new Error('This phone cannot read that video. Try another clip.');

    const frames = [];
    for (let i = 0; i < count; i++) {
      const timeSec = Number((((i + 0.5) / count) * duration).toFixed(1));
      await seekVideo(el, timeSec);
      ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
      frames.push({ timeSec, mimeType: 'image/jpeg', base64: canvas.toDataURL('image/jpeg', 0.7).split(',')[1] });
    }
    return frames;
  } finally {
    el.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}
