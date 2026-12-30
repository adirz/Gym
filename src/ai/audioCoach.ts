import { isAndroidApp, speakNatively, stopSpeakingNatively } from '../native';
import type { PulseVerdict } from '../engine/cardio';
import { getMuscleLabel, type AppLanguage, type Exercise } from '../types/domain';

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playChime(type: 'rest_done' | 'set_done' | 'hr_done' = 'rest_done'): void {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes =
      type === 'rest_done' ? [587.33, 880] : type === 'hr_done' ? [523.25, 659.25, 783.99] : [659.25];

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.14 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.24);
    });
  } catch {
    // Ignore audio context restriction errors
  }
}

export function stopSpeaking(): void {
  if (isAndroidApp) {
    stopSpeakingNatively().catch(() => {});
    return;
  }
  try {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  } catch {
    // Ignore
  }
}

export function speakCoach(text: string, lang: AppLanguage, enabled: boolean): void {
  if (!enabled || !text.trim()) return;
  if (isAndroidApp) {
    // Fails when the phone has no voice for this language; the workout goes on in silence.
    speakNatively(text, lang).catch(() => {});
    return;
  }
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = lang === 'he' ? 'he-IL' : 'en-US';
    utter.rate = 1.02;
    utter.pitch = 1.0;

    const voices = window.speechSynthesis.getVoices();
    const prefix = lang === 'he' ? 'he' : 'en';
    const match = voices.find((v) => v.lang.toLowerCase().startsWith(prefix));
    if (match) utter.voice = match;

    window.speechSynthesis.speak(utter);
  } catch {
    // Gracefully ignore when TTS is unsupported
  }
}

export function announceWorkoutStart(
  lang: AppLanguage,
  enabled: boolean,
  title: string,
  estMinutes: number,
): void {
  const msg =
    lang === 'he'
      ? `מתחילים אימון: ${title}. זמן משוער ${estMinutes} דקות. בוא ניתן עבודה מדויקת ונקייה!`
      : `Starting ${title}. Planned duration is about ${estMinutes} minutes. Stay focused and move with control!`;
  speakCoach(msg, lang, enabled);
}

export function announceExerciseExplanation(
  lang: AppLanguage,
  enabled: boolean,
  exercise: Exercise,
): void {
  const primaries = exercise.muscles
    .filter((m) => m.role === 'primary')
    .map((m) => getMuscleLabel(m.muscleGroup, lang))
    .join(', ');
  const addons = exercise.muscles
    .filter((m) => m.role === 'secondary')
    .map((m) => getMuscleLabel(m.muscleGroup, lang))
    .join(', ');

  const msg =
    lang === 'he'
      ? `${exercise.name}. שרירים עיקריים: ${primaries || 'כללי'}. ${
          addons ? `שרירים נלווים: ${addons}.` : ''
        } שמור על טכניקה מבוקרת ונשימה יציבה.`
      : `${exercise.name}. Primary focus: ${primaries || 'full body'}. ${
          addons ? `Add-on muscles: ${addons}. ` : ''
        }${exercise.instructions}`;

  speakCoach(msg, lang, enabled);
}

export function announceSetComplete(
  lang: AppLanguage,
  enabled: boolean,
  params: { setNumber: number; nextRestSec: number; adaptationNote: string | null; switchSides?: boolean },
): void {
  playChime('set_done');
  const { setNumber, nextRestSec, adaptationNote, switchSides } = params;
  if (switchSides) {
    speakCoach(lang === 'he' ? 'צד אחד הושלם. עכשיו הצד השני.' : 'One side done. Now the other side.', lang, enabled);
    return;
  }
  const msg =
    lang === 'he'
      ? `סט ${setNumber} הושלם. מנוחה של ${nextRestSec} שניות.`
      : `Set ${setNumber} done. Rest ${nextRestSec} seconds.${adaptationNote ? ` ${adaptationNote}` : ''}`;
  speakCoach(msg, lang, enabled);
}

export function announceRestMilestone(
  lang: AppLanguage,
  enabled: boolean,
  secLeft: number,
): void {
  if (secLeft === 0) {
    playChime('rest_done');
    const msg =
      lang === 'he' ? 'המנוחה הסתיימה. קדימה לסט הבא!' : 'Rest complete. Time to lift!';
    speakCoach(msg, lang, enabled);
  } else if (secLeft === 10) {
    const msg = lang === 'he' ? 'עוד עשר שניות, התכונן לסט.' : 'Ten seconds left. Get into position.';
    speakCoach(msg, lang, enabled);
  }
}

export function announceHeartRateResult(
  lang: AppLanguage,
  enabled: boolean,
  bpm: number,
  verdict: PulseVerdict,
): void {
  playChime('hr_done');
  const he = lang === 'he';
  const advice: Partial<Record<PulseVerdict, string>> = {
    recovered: he ? 'הדופק ירד, אפשר להמשיך.' : 'You have recovered.',
    too_early: he ? 'זה רגיל כל כך מהר אחרי סט.' : 'That is normal this soon after a set.',
    still_high: he ? 'עדיין גבוה. קח עוד שלושים שניות.' : 'Still high. Take thirty more seconds.',
  };
  const base = he ? `דופק ${bpm}.` : `Pulse ${bpm}.`;
  speakCoach([base, advice[verdict]].filter(Boolean).join(' '), lang, enabled);
}
