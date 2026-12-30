import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { GymDatabase } from '../db/database';
import type {
  AppLanguage,
  DayEdit,
  GeneratedWorkoutPlan,
  Gym,
  MuscleGroup,
  UserProfile,
} from '../types/domain';

export type AppTab = 'today' | 'workout' | 'progress' | 'plan' | 'library' | 'coach';
export type CoachSection = 'coach_api' | 'form' | 'settings';

/** What the user set on Today. Lives here so that a look at another tab does not reset it. */
export interface TodayChoices {
  /** Calendar day the choices were made on; the next day starts fresh. */
  day: string;
  freshness: number;
  sleep: number;
  soreness: number;
  soreMuscles: MuscleGroup[];
  availableMinutes: number;
  focusOverride: string | null;
  /** Day of the plan picked by hand, null = the suggested one. */
  slotId: string | null;
}

const freshChoices = (availableMinutes: number): TodayChoices => ({
  day: new Date().toDateString(),
  freshness: 4,
  sleep: 4,
  soreness: 2,
  soreMuscles: [],
  availableMinutes,
  focusOverride: null,
  slotId: null,
});

/** The time chosen last, also when no workout was started with it. */
const MINUTES_KEY = 'ironpulse.minutes';
const rememberedMinutes = (): number | null => {
  try {
    return Number(localStorage.getItem(MINUTES_KEY)) || null;
  } catch {
    return null;
  }
};

interface AppContextValue {
  db: GymDatabase;
  version: number;
  refresh: () => void;
  profile: UserProfile;
  lang: AppLanguage;
  setLanguage: (lang: AppLanguage) => void;
  audioCoachEnabled: boolean;
  setAudioCoachEnabled: (enabled: boolean) => void;
  gyms: Gym[];
  activeGymId: string;
  setActiveGymId: (id: string) => void;
  activeTab: AppTab;
  setActiveTab: (tab: AppTab) => void;
  coachSection: CoachSection;
  setCoachSection: (section: CoachSection) => void;
  openSettings: () => void;
  today: TodayChoices;
  updateToday: (patch: Partial<TodayChoices>) => void;
  /** The user's own changes to today and coming days, by day of the plan. They are stored. */
  dayEdits: Map<string, DayEdit>;
  saveDayEdit: (slotId: string, edit: DayEdit | null) => void;
  activePlan: GeneratedWorkoutPlan | null;
  /** New for every started workout, so that each one gets its own screen state. */
  workoutKey: number;
  /** The workout is stored; its summary may still be on the screen. */
  workoutSaved: boolean;
  markWorkoutSaved: () => void;
  startWorkoutFromPlan: (plan: GeneratedWorkoutPlan) => void;
  clearActiveWorkout: () => void;
  pendingFormTarget: { exerciseId: string; weightKg?: number; reps?: number; onFlagDegraded?: () => void } | null;
  openFormCoachForExercise: (target: {
    exerciseId: string;
    weightKg?: number;
    reps?: number;
    onFlagDegraded?: () => void;
  }) => void;
  clearPendingFormTarget: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [db, setDb] = useState<GymDatabase | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [activeTab, setActiveTab] = useState<AppTab>('today');
  const [activeGymId, setActiveGymIdState] = useState<string>('gym_main');
  const [coachSection, setCoachSection] = useState<CoachSection>('coach_api');
  const [todayState, setTodayState] = useState<TodayChoices>(() => freshChoices(60));
  const [activePlan, setActivePlan] = useState<GeneratedWorkoutPlan | null>(null);
  const [workoutKey, setWorkoutKey] = useState(0);
  const [workoutSaved, setWorkoutSaved] = useState(false);
  const [pendingFormTarget, setPendingFormTarget] = useState<AppContextValue['pendingFormTarget']>(null);

  useEffect(() => {
    let mounted = true;
    GymDatabase.openPersistent()
      .then((instance) => {
        if (!mounted) return;
        setDb(instance);
        setActiveGymIdState(instance.getUserProfile().defaultGymId);
        setTodayState(freshChoices(rememberedMinutes() ?? instance.getLatestReadinessCheckin()?.availableMinutes ?? 60));
      })
      .catch((err) => {
        if (!mounted) return;
        setInitError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      mounted = false;
    };
  }, []);

  const refresh = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);

  // Apart from `version`, so that every tap on plus or minus does not read the whole log again
  const [editsVersion, setEditsVersion] = useState(0);
  const dayEdits = useMemo(() => db?.getDayEdits() ?? new Map<string, DayEdit>(), [db, version, editsVersion]);
  const saveDayEdit = useCallback(
    (slotId: string, edit: DayEdit | null) => {
      db?.saveDayEdit(slotId, edit);
      setEditsVersion((v) => v + 1);
    },
    [db],
  );

  const setLanguage = useCallback(
    (language: AppLanguage) => {
      if (!db) return;
      db.updateUserProfile({ language });
      refresh();
    },
    [db, refresh],
  );

  const setAudioCoachEnabled = useCallback(
    (audioCoachEnabled: boolean) => {
      if (!db) return;
      db.updateUserProfile({ audioCoachEnabled });
      refresh();
    },
    [db, refresh],
  );

  const setActiveGymId = useCallback(
    (id: string) => {
      setActiveGymIdState(id);
      if (db) {
        db.updateUserProfile({ defaultGymId: id });
        refresh();
      }
    },
    [db, refresh],
  );

  // The app can stay open for days: yesterday's sleep and edits do not count today
  const today = todayState.day === new Date().toDateString() ? todayState : freshChoices(todayState.availableMinutes);
  const updateToday = useCallback((patch: Partial<TodayChoices>) => {
    if (patch.availableMinutes !== undefined) {
      try {
        localStorage.setItem(MINUTES_KEY, String(patch.availableMinutes));
      } catch {
        // Then the time of the last workout is used after a restart
      }
    }
    setTodayState((prev) => ({
      ...(prev.day === new Date().toDateString() ? prev : freshChoices(prev.availableMinutes)),
      ...patch,
    }));
  }, []);

  const startWorkoutFromPlan = useCallback((plan: GeneratedWorkoutPlan) => {
    setActivePlan(plan);
    setWorkoutKey((k) => k + 1);
    setWorkoutSaved(false);
    setPendingFormTarget(null);
    setActiveTab('workout');
  }, []);

  const markWorkoutSaved = useCallback(() => {
    setWorkoutSaved(true);
    updateToday({ slotId: null, focusOverride: null });
    refresh();
  }, [refresh, updateToday]);

  const clearActiveWorkout = useCallback(() => {
    setActivePlan(null);
    refresh();
  }, [refresh]);

  const openSettings = useCallback(() => {
    setCoachSection('settings');
    setActiveTab('coach');
  }, []);

  const openFormCoachForExercise = useCallback(
    (target: { exerciseId: string; weightKg?: number; reps?: number; onFlagDegraded?: () => void }) => {
      setPendingFormTarget(target);
      setCoachSection('form');
      setActiveTab('coach');
    },
    [],
  );

  const clearPendingFormTarget = useCallback(() => {
    setPendingFormTarget(null);
  }, []);

  const profile = db ? db.getUserProfile() : null;
  const lang: AppLanguage = profile?.language ?? 'en';

  // Apply RTL/LTR and lang attribute dynamically on the root HTML element
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
  }, [lang]);

  const textScale = profile?.textScale ?? 1;
  useEffect(() => {
    document.documentElement.style.setProperty('--text-scale', String(textScale));
  }, [textScale]);

  if (initError) {
    return (
      <div className="min-h-screen bg-surface-950 text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-surface-900 border border-rose-500/40 rounded-2xl p-6 space-y-3">
          <h1 className="text-lg font-bold text-rose-400">Database Initialization Error</h1>
          <p className="text-sm text-slate-300">{initError}</p>
        </div>
      </div>
    );
  }

  if (!db || !profile) {
    return (
      <div className="min-h-screen bg-surface-950 text-slate-100 flex flex-col items-center justify-center gap-3 p-6">
        <div className="w-10 h-10 rounded-full border-2 border-emerald-400 border-t-transparent animate-spin" />
        <p className="text-sm text-slate-400">Opening local SQLite database…</p>
      </div>
    );
  }

  const gyms = db.listGyms();

  return (
    <AppContext.Provider
      value={{
        db,
        version,
        refresh,
        profile,
        lang,
        setLanguage,
        audioCoachEnabled: profile.audioCoachEnabled,
        setAudioCoachEnabled,
        gyms,
        activeGymId,
        setActiveGymId,
        activeTab,
        setActiveTab,
        coachSection,
        setCoachSection,
        openSettings,
        today,
        updateToday,
        dayEdits,
        saveDayEdit,
        activePlan,
        workoutKey,
        workoutSaved,
        markWorkoutSaved,
        startWorkoutFromPlan,
        clearActiveWorkout,
        pendingFormTarget,
        openFormCoachForExercise,
        clearPendingFormTarget,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
