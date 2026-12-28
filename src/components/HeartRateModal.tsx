import { useEffect, useRef, useState } from 'react';
import { Camera, Check, HeartPulse, X } from 'lucide-react';
import type { PulseVerdict } from '../engine/cardio';
import { t, tf } from '../i18n/translations';
import type { AerobicZone, AppLanguage } from '../types/domain';
import { useBackButton } from './backButton';

interface HeartRateModalProps {
  lang: AppLanguage;
  /** The time of a check in words, e.g. "45 s after set 2: Bench Press". */
  moment: (atMs: number) => string;
  judge: (bpm: number, atMs: number) => { verdict: PulseVerdict; zone: AerobicZone };
  /** `atMs` is when the pulse was measured, not when it was saved. */
  onSave: (result: { bpm: number; confidence: number; method: 'camera_ppg' | 'manual'; atMs: number }) => void;
  onClose: () => void;
}

interface SamplePoint {
  t: number;
  r: number;
}

/**
 * Rear-camera finger Photoplethysmography (PPG) heart-rate scanner.
 * Turns on the phone LED flashlight (when supported on Android Chrome),
 * samples red-channel pulsatile blood-volume changes at ~25 fps,
 * and computes live BPM + waveform + signal quality.
 */
export function HeartRateModal({ lang, moment, judge, onSave, onClose }: HeartRateModalProps) {
  useBackButton(onClose);
  const [scanning, setScanning] = useState(false);
  const [fingerDetected, setFingerDetected] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [liveBpm, setLiveBpm] = useState<number | null>(null);
  const [confidence, setConfidence] = useState(0);
  const [wavePoints, setWavePoints] = useState<number[]>([]);
  const [camError, setCamError] = useState<string | null>(null);
  const [manualBpm, setManualBpm] = useState('');
  const [measuredAt, setMeasuredAt] = useState<number | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const samplesRef = useRef<SamplePoint[]>([]);
  const scanStartRef = useRef<number>(0);

  const stopCamera = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setScanning(false);
  };

  useEffect(() => {
    return () => stopCamera();
  }, []);

  const startScan = async () => {
    setCamError(null);
    setLiveBpm(null);
    setMeasuredAt(null);
    setProgressPct(0);
    setWavePoints([]);
    samplesRef.current = [];

    if (!navigator.mediaDevices?.getUserMedia) {
      setCamError(
        lang === 'he'
          ? 'הדפדפן לא תומך בגישה למצלמה (נדרש HTTPS או localhost). ניתן להזין דופק ידנית למטה.'
          : 'Camera access unavailable (requires HTTPS or localhost). You can enter BPM manually below.',
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 160 },
          height: { ideal: 120 },
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
      streamRef.current = stream;

      // Enable Android rear flashlight torch for clean PPG illumination
      const track = stream.getVideoTracks()[0];
      try {
        const caps = track.getCapabilities?.() as { torch?: boolean } | undefined;
        if (caps?.torch) {
          await track.applyConstraints({
            advanced: [{ torch: true } as MediaTrackConstraintSet],
          });
        }
      } catch {
        // Torch not supported on this device/browser; ambient light still works
      }

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      setScanning(true);
      scanStartRef.current = performance.now();
      const targetDurationMs = 12000;

      const sampleLoop = () => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas || !streamRef.current) return;

        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx && video.readyState >= 2) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const frame = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let sumR = 0;
          let sumG = 0;
          const pixels = frame.length / 4;
          for (let i = 0; i < frame.length; i += 4) {
            sumR += frame[i];
            sumG += frame[i + 1];
          }
          const avgR = sumR / pixels;
          const avgG = sumG / pixels;
          const now = performance.now();

          // Finger over illuminated camera produces strong red dominance
          const covered = avgR > 105 && avgR > avgG * 1.25;
          setFingerDetected(covered);

          if (covered) {
            samplesRef.current.push({ t: now, r: avgR });
            // Keep rolling 12s window
            const cutoff = now - targetDurationMs;
            while (samplesRef.current.length > 0 && samplesRef.current[0].t < cutoff) {
              samplesRef.current.shift();
            }

            const elapsed =
              samplesRef.current.length > 1
                ? samplesRef.current[samplesRef.current.length - 1].t - samplesRef.current[0].t
                : 0;
            const pct = Math.min(100, Math.round((elapsed / targetDurationMs) * 100));
            setProgressPct(pct);

            const { bpm, conf, normWave } = estimateBpmFromPpg(samplesRef.current);
            setWavePoints(normWave.slice(-60));
            if (bpm !== null) {
              setLiveBpm(bpm);
              setMeasuredAt(Date.now());
              setConfidence(conf);
            }

            if (elapsed >= targetDurationMs && bpm !== null) {
              stopCamera();
              return;
            }
          }
        }
        rafRef.current = requestAnimationFrame(sampleLoop);
      };

      rafRef.current = requestAnimationFrame(sampleLoop);
    } catch (err) {
      setCamError(err instanceof Error ? err.message : 'Camera permission denied.');
      stopCamera();
    }
  };

  const atMs = measuredAt ?? Date.now();
  const handleSave = () => {
    const val = liveBpm ?? (manualBpm ? Number(manualBpm) : null);
    if (!val || val < 35 || val > 220) return;
    stopCamera();
    onSave({
      bpm: Math.round(val),
      confidence: liveBpm ? confidence : 1.0,
      method: liveBpm ? 'camera_ppg' : 'manual',
      atMs,
    });
  };

  const displayBpm = liveBpm ?? (manualBpm ? Number(manualBpm) : null);
  const judged = displayBpm && displayBpm >= 35 && displayBpm <= 220 ? judge(displayBpm, atMs) : null;
  const VERDICT_TEXT: Record<PulseVerdict, string | null> = {
    recovered: t(lang, 'hrRecovered'),
    too_early: t(lang, 'hrTooEarly'),
    still_high: t(lang, 'hrElevated'),
    during_cardio: judged && tf(lang, 'hrDuringCardio', { zone: t(lang, `zone_${judged.zone}`) }),
    no_moment: null,
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="w-full max-w-md bg-surface-900 border border-slate-700 rounded-t-3xl sm:rounded-3xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <HeartPulse className="w-5 h-5 text-rose-400 animate-pulse" />
            <h3 className="font-bold text-sm text-white">{t(lang, 'hrTitle')}</h3>
          </div>
          <button
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="p-1.5 rounded-full bg-surface-800 text-slate-400"
            aria-label={t(lang, 'close')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <p className="text-sm font-semibold text-slate-200" dir="auto">{moment(atMs)}</p>
        <p className="text-xs text-slate-400">{t(lang, 'hrSubtitle')}</p>

        {/* Hidden video & sampling canvas */}
        <video ref={videoRef} playsInline muted className="hidden" />
        <canvas ref={canvasRef} width={64} height={48} className="hidden" />

        {/* Live BPM Display + PPG Waveform */}
        <div className="bg-surface-950 border border-slate-800 rounded-2xl p-4 space-y-3 text-center">
          <div className="flex items-center justify-center gap-2">
            <span className="text-4xl font-black text-white font-mono">
              {displayBpm ? Math.round(displayBpm) : '--'}
            </span>
            <span className="text-xs font-bold text-rose-400 uppercase">BPM</span>
          </div>

          {/* Mini PPG Waveform */}
          <div className="h-14 w-full bg-surface-900/70 rounded-xl overflow-hidden flex items-center px-2">
            {wavePoints.length > 4 ? (
              <svg viewBox="0 0 120 40" className="w-full h-full" preserveAspectRatio="none">
                <polyline
                  fill="none"
                  stroke="#fb7185"
                  strokeWidth="2"
                  points={wavePoints
                    .map((v, idx) => {
                      const x = (idx / Math.max(1, wavePoints.length - 1)) * 120;
                      const y = 20 - v * 15;
                      return `${x.toFixed(1)},${y.toFixed(1)}`;
                    })
                    .join(' ')}
                />
              </svg>
            ) : (
              <div className="w-full text-2xs text-slate-500">
                {scanning
                  ? fingerDetected
                    ? t(lang, 'hrSignalGood')
                    : t(lang, 'hrSignalWaiting')
                  : ''}
              </div>
            )}
          </div>

          {scanning && (
            <div className="space-y-1">
              <div className="h-1.5 bg-surface-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-rose-400 transition-all duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <div className="text-2xs text-slate-400">
                {fingerDetected ? `${t(lang, 'hrSignalGood')} (${progressPct}%)` : t(lang, 'hrSignalWaiting')}
              </div>
            </div>
          )}

          {judged && !scanning && VERDICT_TEXT[judged.verdict] && (
            <div className={`text-xs font-medium ${judged.verdict === 'still_high' ? 'text-amber-300' : 'text-emerald-300'}`}>
              {VERDICT_TEXT[judged.verdict]}
            </div>
          )}
        </div>

        {camError && (
          <div className="text-xs bg-amber-500/15 border border-amber-500/30 text-amber-200 rounded-xl p-2.5">
            {camError}
          </div>
        )}

        {/* Camera Scan CTA */}
        <button
          onClick={() => (scanning ? stopCamera() : void startScan())}
          className={`w-full py-3 rounded-2xl font-bold text-sm flex items-center justify-center gap-2 ${
            scanning
              ? 'bg-rose-500 text-white'
              : 'bg-surface-800 border border-slate-700 text-white hover:border-rose-400'
          }`}
        >
          <Camera className="w-4 h-4" />
          {scanning ? t(lang, 'hrStop') : t(lang, 'hrStartCam')}
        </button>

        {/* Manual Fallback */}
        <div className="flex items-center gap-2 pt-1 border-t border-slate-800">
          <label className="text-xs text-slate-400 shrink-0">{t(lang, 'hrManualLabel')}</label>
          <input
            type="number"
            min={35}
            max={220}
            placeholder="118"
            value={manualBpm}
            onChange={(e) => {
              setManualBpm(e.target.value);
              setMeasuredAt(Date.now());
              setLiveBpm(null);
            }}
            className="w-20 bg-surface-800 border border-slate-700 rounded-xl px-2.5 py-1.5 text-sm text-white text-center"
          />
          <button
            disabled={!displayBpm || displayBpm < 35 || displayBpm > 220}
            onClick={handleSave}
            className="flex-1 py-2 rounded-xl bg-emerald-500 disabled:opacity-40 text-slate-950 font-bold text-xs flex items-center justify-center gap-1"
          >
            <Check className="w-4 h-4" /> {t(lang, 'hrSave')}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Bandpass-filtered peak detector for camera PPG red-channel samples.
 */
export function estimateBpmFromPpg(samples: SamplePoint[]): {
  bpm: number | null;
  conf: number;
  normWave: number[];
} {
  if (samples.length < 30) return { bpm: null, conf: 0, normWave: [] };

  // 1. Detrend via short moving-average subtraction (removes slow lighting/pressure drift)
  const win = 15;
  const detrended: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    const start = Math.max(0, i - win);
    const end = Math.min(samples.length - 1, i + win);
    let sum = 0;
    for (let j = start; j <= end; j++) sum += samples[j].r;
    detrended.push(samples[i].r - sum / (end - start + 1));
  }

  // 2. Smooth high-frequency noise (3-tap moving average)
  const smoothed = detrended.map((v, i) => {
    const prev = detrended[Math.max(0, i - 1)];
    const next = detrended[Math.min(detrended.length - 1, i + 1)];
    return (prev + 2 * v + next) / 4;
  });

  const maxAbs = Math.max(0.05, ...smoothed.map((v) => Math.abs(v)));
  const normWave = smoothed.map((v) => v / maxAbs);

  // 3. Peak detection with 300ms refractory period (max 200 BPM)
  const peakTimes: number[] = [];
  for (let i = 2; i < normWave.length - 2; i++) {
    if (
      normWave[i] > 0.25 &&
      normWave[i] > normWave[i - 1] &&
      normWave[i] >= normWave[i + 1] &&
      normWave[i] > normWave[i - 2]
    ) {
      const t = samples[i].t;
      if (peakTimes.length === 0 || t - peakTimes[peakTimes.length - 1] >= 300) {
        peakTimes.push(t);
      }
    }
  }

  if (peakTimes.length < 3) return { bpm: null, conf: 0.2, normWave };

  const intervals: number[] = [];
  for (let i = 1; i < peakTimes.length; i++) {
    const dt = peakTimes[i] - peakTimes[i - 1];
    if (dt >= 300 && dt <= 1500) intervals.push(dt); // 40..200 BPM
  }

  if (intervals.length < 2) return { bpm: null, conf: 0.3, normWave };

  // Median interval resists single motion artifact
  intervals.sort((a, b) => a - b);
  const medianMs = intervals[Math.floor(intervals.length / 2)];
  const bpm = Math.round(60000 / medianMs);

  // Confidence from interval consistency
  const deviations = intervals.map((d) => Math.abs(d - medianMs) / medianMs);
  const avgDev = deviations.reduce((a, b) => a + b, 0) / deviations.length;
  const conf = Number(Math.max(0.3, Math.min(0.98, 1 - avgDev * 2)).toFixed(2));

  return { bpm, conf, normWave };
}
