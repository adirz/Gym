import { useApp } from '../context/AppContext';
import { tf } from '../i18n/translations';
import type { TimeParts } from '../types/domain';

/** Where the minutes go, so that the estimate can be checked. */
export function TimeSplit({ time, workouts }: { time: TimeParts; workouts: number }) {
  const { lang } = useApp();
  const parts = (
    [
      ['timeLift', time.liftSec],
      ['timeRest', time.restSec],
      ['timeSetup', time.setupSec],
      ['timeCardio', time.cardioSec],
    ] as const
  )
    .filter(([, sec]) => sec >= 30)
    .map(([key, sec]) => tf(lang, key, { n: Math.round(sec / 60) }));
  return (
    <p className="text-xs text-slate-500">
      {tf(lang, 'timeSplit', { parts: parts.join(' · ') })}
      {workouts >= 2 && <> · {tf(lang, 'timePace', { n: workouts })}</>}
    </p>
  );
}
