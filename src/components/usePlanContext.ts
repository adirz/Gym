import { useCallback, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import type { generateWorkoutPlan } from '../engine/adaptive';
import { loadPlanKnowledge, type PlanKnowledge } from '../engine/planContext';
import type { CycleSlot, ReadinessCheckin } from '../types/domain';

type PlanContext = Parameters<typeof generateWorkoutPlan>[0];

export function usePlanKnowledge(): PlanKnowledge {
  const { db, version, activeGymId } = useApp();
  return useMemo(() => loadPlanKnowledge(db, activeGymId), [db, version, activeGymId]);
}

export function usePlanContext(): (slot: CycleSlot, readiness: ReadinessCheckin) => PlanContext {
  const known = usePlanKnowledge();
  return useCallback((slot, readiness) => ({ slot, readiness, ...known }), [known]);
}
