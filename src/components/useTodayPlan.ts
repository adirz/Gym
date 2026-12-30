import { useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { generateWorkoutPlan } from '../engine/adaptive';
import { applyDayEdit } from '../engine/dayEdits';
import { aerobicTarget10d, forecastFromDb, type ForecastDay } from '../engine/forecast';
import { calendarDaysBetween, rankCycleSlotsForToday } from '../engine/harmonizer';
import { computeReadinessCheckin } from '../engine/readiness';
import { usePlanContext, usePlanKnowledge } from './usePlanContext';

/** The workout the app suggests for today, with the user's own changes. */
export function useTodayPlan() {
  const { db, version, profile, today, dayEdits } = useApp();
  const planContext = usePlanContext();

  const nowHour = new Date().getHours();
  const recentWorkouts = useMemo(() => db.listWorkouts(60), [db, version]);
  const hoursSinceLast = useMemo(() => {
    const last = recentWorkouts.find((w) => w.status === 'completed');
    if (!last) return 48;
    const diffH = (Date.now() - new Date(last.startedAt).getTime()) / (1000 * 3600);
    return Math.max(0.5, Math.round(diffH * 10) / 10);
  }, [recentWorkouts, nowHour]);
  const doneToday = recentWorkouts.find(
    (w) => w.status === 'completed' && calendarDaysBetween(w.startedAt, new Date().toISOString()) === 0,
  );

  const { freshness, sleep, soreness, soreMuscles, availableMinutes, focusOverride } = today;
  const readiness = useMemo(
    () =>
      computeReadinessCheckin(
        { hourOfDay: nowHour, freshness, sleep, soreness, soreMuscles, hoursSinceLastWorkout: hoursSinceLast, availableMinutes, focusOverride },
        db.getReadinessWeights(),
      ),
    [db, version, nowHour, freshness, sleep, soreness, soreMuscles, hoursSinceLast, availableMinutes, focusOverride],
  );

  const rankedSlots = useMemo(() => {
    const { slots } = db.getActiveCycleTemplate();
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 3600 * 1000).toISOString();
    return rankCycleSlotsForToday(
      slots,
      recentWorkouts,
      db.listRecentAerobicLogs(tenDaysAgo),
      db.getMuscleFatigueStates(),
      readiness,
      aerobicTarget10d(profile.aerobicWeeklyTargetMin),
    );
  }, [db, version, recentWorkouts, readiness, profile.aerobicWeeklyTargetMin]);

  const selected = rankedSlots.find((r) => r.slot.id === today.slotId) ?? rankedSlots[0];
  const planned = useMemo(
    () =>
      generateWorkoutPlan({
        ...planContext(selected.slot, readiness),
        recommendedAerobicFinisherMin: selected.recommendedAerobicFinisherMin,
      }),
    [planContext, selected, readiness],
  );
  const edit = dayEdits.get(selected.slot.id);
  const plan = useMemo(
    () => (edit ? applyDayEdit(planned, edit, planContext(selected.slot, readiness)) : planned),
    [edit, planned, planContext, selected, readiness],
  );
  return { planContext, readiness, rankedSlots, selected, planned, plan, recentWorkouts, doneToday };
}

/** Today and the days after it, as they stand with everything known now. */
export function useForecast({ selected, planned, plan }: Pick<ReturnType<typeof useTodayPlan>, 'selected' | 'planned' | 'plan'>): ForecastDay[] {
  const { db, version, profile, activeGymId, today, dayEdits } = useApp();
  const knowledge = usePlanKnowledge();
  return useMemo(
    () =>
      forecastFromDb(db, activeGymId, {
        knowledge,
        availableMinutes: today.availableMinutes,
        today: { slot: selected.slot, planned, plan },
        dayEdits,
      }),
    [db, version, profile.aerobicWeeklyTargetMin, activeGymId, knowledge, today.day, today.availableMinutes, dayEdits, selected, planned, plan],
  );
}
