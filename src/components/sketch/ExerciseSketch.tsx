import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { paintSketch, positionAt, sketch, type Paint } from 'gym-illustration-maker';
import { illustrationFor, musclesOf, type Drawable } from './illustrations';

const sketcherFor = (exercise: Drawable) => sketch(illustrationFor(exercise), musclesOf(exercise));

/** Pixels of a small picture: the largest one in the app is 80 wide, on screens with up to 3 pixels per unit. */
const SMALL = 200;
const pictures = new Map<string, string>();
const keyOf = (exercise: Drawable) => {
  const { primary, secondary = [] } = musclesOf(exercise);
  return [exercise.illustration ? JSON.stringify(exercise.illustration) : `${exercise.id} ${exercise.name} ${exercise.movementPattern} ${exercise.equipmentType}`, primary, secondary].join('|');
};

function drawPicture(exercise: Drawable): void {
  const key = keyOf(exercise);
  if (pictures.has(key)) return;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SMALL;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const sketcher = sketcherFor(exercise);
  paintSketch(ctx, sketcher.still(), sketcher.box);
  pictures.set(key, canvas.toDataURL('image/webp', 0.9));
}

/** Pictures waiting to be drawn, a few at a time so that a long list keeps scrolling smoothly. */
const waiting = new Set<() => void>();
function drawNext(): void {
  const until = performance.now() + 8;
  for (const job of waiting) {
    waiting.delete(job);
    job();
    if (performance.now() > until) break;
  }
  if (waiting.size) setTimeout(drawNext);
}
function drawSoon(job: () => void): () => void {
  waiting.add(job);
  if (waiting.size === 1) setTimeout(drawNext);
  return () => waiting.delete(job);
}

/**
 * Picture of one exercise: the lifter in the defining position, the other end of the rep as a
 * shadow and an arrow for the effort. Green = primary muscles, blue = helpers, amber = the load.
 * It is drawn once, when it first comes near the screen.
 */
export const ExerciseSketch = memo(function ExerciseSketch({ exercise }: { exercise: Drawable }) {
  const frame = useRef<HTMLSpanElement>(null);
  const latest = useRef(exercise);
  latest.current = exercise;
  const key = keyOf(exercise);
  const [, setDrawn] = useState('');
  const url = pictures.get(key);

  useEffect(() => {
    if (pictures.has(key) || !frame.current) return;
    let cancel: () => void = () => {};
    const watcher = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      watcher.disconnect();
      cancel = drawSoon(() => {
        drawPicture(latest.current);
        setDrawn(key);
      });
    }, { rootMargin: '300px' });
    watcher.observe(frame.current);
    return () => {
      watcher.disconnect();
      cancel();
    };
  }, [key]);

  return (
    <span ref={frame} className="block w-full h-full">
      {url && <img src={url} alt="" className="w-full h-full" />}
    </span>
  );
});

/** The exercise performed on a loop, like a GIF. */
export function AnimatedSketch({ exercise, playing }: { exercise: Drawable; playing: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const elapsed = useRef(0);
  const player = useMemo(() => {
    const sketcher = sketcherFor(exercise);
    const { move } = sketcher;
    // Each position is worked out once, during the first round
    const steps = Math.max(48, Math.round((move.loop ?? 0) / 25));
    const frames = new Map<number, Paint[]>();
    return {
      box: sketcher.box,
      stepAt: (ms: number) => Math.round(positionAt(move, ms) * steps) % (move.loop ? steps : steps + 1),
      frame(step: number) {
        const paints = frames.get(step) ?? sketcher.frame(step / steps);
        frames.set(step, paints);
        return paints;
      },
    };
  }, [exercise]);

  useEffect(() => {
    const target = canvas.current;
    const ctx = target?.getContext('2d');
    if (!target || !ctx) return;
    let shown = -1;
    const draw = () => {
      const size = Math.round(target.clientWidth * Math.min(3, window.devicePixelRatio || 1));
      const step = player.stepAt(elapsed.current);
      if (!size || (step === shown && target.width === size)) return;
      if (target.width !== size) target.width = target.height = size;
      shown = step;
      paintSketch(ctx, player.frame(step), player.box);
    };
    draw();
    if (!playing) return;
    let last: number | null = null;
    let id = requestAnimationFrame(function tick(now) {
      elapsed.current += last === null ? 0 : Math.min(now - last, 100);
      last = now;
      draw();
      id = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(id);
  }, [player, playing]);

  return <canvas ref={canvas} className="block w-full h-full" />;
}
