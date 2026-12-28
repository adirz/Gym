import { seekVideo } from './media';
import type { KinematicMetrics } from '../types/domain';

interface Landmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface PoseFrameSample {
  timestampSec: number;
  landmarks: Landmark[];
}

export interface LocalPoseAnalysisResult {
  metrics: KinematicMetrics;
  samples: PoseFrameSample[];
  note: string;
}

function angleDeg(a: Landmark, b: Landmark, c: Landmark): number {
  const abx = a.x - b.x;
  const aby = a.y - b.y;
  const cbx = c.x - b.x;
  const cby = c.y - b.y;
  const dot = abx * cbx + aby * cby;
  const mag1 = Math.hypot(abx, aby);
  const mag2 = Math.hypot(cbx, cby);
  if (mag1 < 1e-5 || mag2 < 1e-5) return 180;
  const cos = Math.max(-1, Math.min(1, dot / (mag1 * mag2)));
  return (Math.acos(cos) * 180) / Math.PI;
}

function torsoLeanFromVertical(shoulder: Landmark, hip: Landmark): number {
  const dx = shoulder.x - hip.x;
  const dy = hip.y - shoulder.y; // y increases downward in image coords
  if (Math.hypot(dx, dy) < 1e-5) return 0;
  return Math.abs((Math.atan2(dx, dy) * 180) / Math.PI);
}

/**
 * Lazy-loads MediaPipe PoseLandmarker and analyzes sampled frames from a video element.
 * Runs 100% locally in browser WASM/WebGL.
 */
export async function analyzeVideoKinematicsLocally(
  videoEl: HTMLVideoElement,
  onProgress?: (pct: number) => void,
): Promise<LocalPoseAnalysisResult> {
  const duration = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : 10;
  const maxDuration = Math.min(duration, 25);
  const sampleFps = 4;
  const totalSamples = Math.max(4, Math.min(80, Math.floor(maxDuration * sampleFps)));

  const vision = await import('@mediapipe/tasks-vision');
  const filesetResolver = await vision.FilesetResolver.forVisionTasks(
    'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.17/wasm',
  );
  const landmarker = await vision.PoseLandmarker.createFromOptions(filesetResolver, {
    baseOptions: {
      modelAssetPath:
        'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
      delegate: 'GPU',
    },
    runningMode: 'IMAGE',
    numPoses: 1,
  });

  const canvas = document.createElement('canvas');
  const targetW = Math.min(480, videoEl.videoWidth || 480);
  const targetH = Math.round(
    targetW * ((videoEl.videoHeight || 640) / Math.max(1, videoEl.videoWidth || 480)),
  );
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to create offscreen canvas');

  const samples: PoseFrameSample[] = [];
  const kneeAngles: number[] = [];
  const hipAngles: number[] = [];
  const elbowAngles: number[] = [];
  const torsoLeans: number[] = [];
  const symmetryDiffs: number[] = [];
  const wristYSeries: { t: number; y: number }[] = [];

  try {
    for (let i = 0; i < totalSamples; i++) {
      const t = (i / Math.max(1, totalSamples - 1)) * maxDuration;
      await seekVideo(videoEl, t);
      ctx.drawImage(videoEl, 0, 0, targetW, targetH);

      const res = landmarker.detect(canvas);
      const lm = res.landmarks?.[0];
      if (lm && lm.length >= 29) {
        samples.push({ timestampSec: Number(t.toFixed(2)), landmarks: lm });

        // MediaPipe Pose indices:
        // 11/12 shoulders, 13/14 elbows, 15/16 wrists, 23/24 hips, 25/26 knees, 27/28 ankles
        const lKnee = angleDeg(lm[23], lm[25], lm[27]);
        const rKnee = angleDeg(lm[24], lm[26], lm[28]);
        const lHip = angleDeg(lm[11], lm[23], lm[25]);
        const rHip = angleDeg(lm[12], lm[24], lm[26]);
        const lElbow = angleDeg(lm[11], lm[13], lm[15]);
        const rElbow = angleDeg(lm[12], lm[14], lm[16]);

        kneeAngles.push(Math.min(lKnee, rKnee));
        hipAngles.push(Math.min(lHip, rHip));
        elbowAngles.push(Math.min(lElbow, rElbow));
        torsoLeans.push((torsoLeanFromVertical(lm[11], lm[23]) + torsoLeanFromVertical(lm[12], lm[24])) / 2);

        const symDiff =
          (Math.abs(lKnee - rKnee) + Math.abs(lElbow - rElbow) + Math.abs(lHip - rHip)) / 3;
        symmetryDiffs.push(symDiff);

        // Track composite vertical motion (average hip + wrist Y) for rep counting
        const avgY = (lm[15].y + lm[16].y + lm[23].y + lm[24].y) / 4;
        wristYSeries.push({ t, y: avgY });
      }
      onProgress?.(Math.round(((i + 1) / totalSamples) * 100));
    }
  } finally {
    landmarker.close();
  }

  // Estimate reps & tempo from local extrema of vertical movement
  const { repCountEst, avgEccentricSec, avgConcentricSec } = estimateRepsAndTempo(wristYSeries);

  const avgSymDiff =
    symmetryDiffs.length > 0
      ? symmetryDiffs.reduce((a, b) => a + b, 0) / symmetryDiffs.length
      : 8;
  const symmetryScore = Math.max(40, Math.min(100, Math.round(100 - avgSymDiff * 1.4)));

  const metrics: KinematicMetrics = {
    repCountEst,
    avgEccentricSec,
    avgConcentricSec,
    minKneeAngleDeg: kneeAngles.length ? Math.round(Math.min(...kneeAngles)) : null,
    minHipAngleDeg: hipAngles.length ? Math.round(Math.min(...hipAngles)) : null,
    minElbowAngleDeg: elbowAngles.length ? Math.round(Math.min(...elbowAngles)) : null,
    torsoLeanDeg: torsoLeans.length ? Math.round(Math.max(...torsoLeans)) : null,
    symmetryScore,
    framesAnalyzed: samples.length,
  };

  return {
    metrics,
    samples,
    note:
      samples.length > 0
        ? `Analyzed ${samples.length} skeletal frames locally via MediaPipe Pose.`
        : 'No full-body pose detected — ensure camera captures full body cleanly.',
  };
}

function estimateRepsAndTempo(series: { t: number; y: number }[]): {
  repCountEst: number;
  avgEccentricSec: number;
  avgConcentricSec: number;
} {
  if (series.length < 5) {
    return { repCountEst: 1, avgEccentricSec: 2.0, avgConcentricSec: 1.2 };
  }
  const ys = series.map((p) => p.y);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const range = maxY - minY;
  if (range < 0.04) {
    return { repCountEst: 1, avgEccentricSec: 2.0, avgConcentricSec: 1.2 };
  }

  const threshold = range * 0.28;
  const extrema: { type: 'min' | 'max'; t: number; y: number }[] = [];
  let lookingFor: 'min' | 'max' = 'max';
  let curExtreme = series[0];

  for (const pt of series) {
    if (lookingFor === 'max') {
      if (pt.y > curExtreme.y) curExtreme = pt;
      else if (curExtreme.y - pt.y >= threshold) {
        extrema.push({ type: 'max', ...curExtreme });
        lookingFor = 'min';
        curExtreme = pt;
      }
    } else {
      if (pt.y < curExtreme.y) curExtreme = pt;
      else if (pt.y - curExtreme.y >= threshold) {
        extrema.push({ type: 'min', ...curExtreme });
        lookingFor = 'max';
        curExtreme = pt;
      }
    }
  }

  const reps = Math.max(1, Math.floor(extrema.length / 2));
  const downDurs: number[] = [];
  const upDurs: number[] = [];
  for (let i = 1; i < extrema.length; i++) {
    const dt = extrema[i].t - extrema[i - 1].t;
    if (dt <= 0.2 || dt > 8) continue;
    if (extrema[i].type === 'max') downDurs.push(dt);
    else upDurs.push(dt);
  }

  const avg = (arr: number[], fb: number) =>
    arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(1)) : fb;

  return {
    repCountEst: reps,
    avgEccentricSec: avg(downDurs, 2.1),
    avgConcentricSec: avg(upDurs, 1.1),
  };
}

const POSE_CONNECTIONS: [number, number][] = [
  [11, 12],
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [11, 23],
  [12, 24],
  [23, 24],
  [23, 25],
  [25, 27],
  [24, 26],
  [26, 28],
];

export function drawPoseOverlay(
  canvas: HTMLCanvasElement,
  landmarks: Landmark[],
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = '#34d399';
  ctx.lineWidth = 3;
  for (const [a, b] of POSE_CONNECTIONS) {
    const la = landmarks[a];
    const lb = landmarks[b];
    if (!la || !lb) continue;
    ctx.beginPath();
    ctx.moveTo(la.x * canvas.width, la.y * canvas.height);
    ctx.lineTo(lb.x * canvas.width, lb.y * canvas.height);
    ctx.stroke();
  }

  ctx.fillStyle = '#f8fafc';
  for (const idx of [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28]) {
    const pt = landmarks[idx];
    if (!pt) continue;
    ctx.beginPath();
    ctx.arc(pt.x * canvas.width, pt.y * canvas.height, 4.5, 0, Math.PI * 2);
    ctx.fill();
  }
}
