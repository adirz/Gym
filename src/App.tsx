import { useEffect, useState } from 'react';
import {
  CalendarRange,
  Dumbbell,
  Library,
  Settings,
  Sparkles,
  Trophy,
  Video,
  Volume2,
  VolumeX,
  WifiOff,
} from 'lucide-react';
import { useBackButton } from './components/backButton';
import { ActiveWorkoutView } from './components/ActiveWorkoutView';
import { FormLabSettingsView } from './components/FormLabSettingsView';
import { LibraryView } from './components/LibraryView';
import { PlanView } from './components/PlanView';
import { ProgressView } from './components/ProgressView';
import { TodayView } from './components/TodayView';
import { useApp, type AppTab } from './context/AppContext';
import { usePhotos } from './context/PhotoContext';
import { t, type TranslationKey } from './i18n/translations';

const NAV_ITEMS: { id: AppTab; labelKey: TranslationKey; icon: typeof Sparkles }[] = [
  { id: 'today', labelKey: 'navToday', icon: Sparkles },
  { id: 'workout', labelKey: 'navWorkout', icon: Dumbbell },
  { id: 'progress', labelKey: 'navProgress', icon: Trophy },
  { id: 'plan', labelKey: 'navPlan', icon: CalendarRange },
  { id: 'library', labelKey: 'navLibrary', icon: Library },
  { id: 'coach', labelKey: 'navCoach', icon: Video },
];

export default function App() {
  const {
    db,
    version,
    lang,
    audioCoachEnabled,
    setAudioCoachEnabled,
    activeTab,
    setActiveTab,
    activePlan,
    workoutKey,
    workoutSaved,
    openSettings,
  } = useApp();
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [coachOpened, setCoachOpened] = useState(false);
  useEffect(() => {
    if (activeTab === 'coach') setCoachOpened(true);
  }, [activeTab]);
  const failedPhotos = usePhotos().jobs.filter((j) => j.state === 'failed').length;
  const pendingProposalsCount = db.listCoachProposals('pending').length;
  const badges: Partial<Record<AppTab, number>> = { coach: pendingProposalsCount, library: failedPhotos };
  void version;
  useBackButton(() => {
    if (activeTab === 'today') return false;
    setActiveTab('today');
  });

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  return (
    <div
      dir={lang === 'he' ? 'rtl' : 'ltr'}
      className="min-h-screen bg-surface-950 text-slate-100 flex flex-col"
    >
      <header className="bg-surface-950/95 border-b border-slate-900 px-4 py-0.5">
        <div className="max-w-lg mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <img src="/icon-192.svg" alt="IronPulse" className="w-6 h-6 rounded-md" />
            <span className="font-extrabold text-sm tracking-tight text-white">IronPulse</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setAudioCoachEnabled(!audioCoachEnabled)}
              className={`p-2.5 rounded-xl ${audioCoachEnabled ? 'text-emerald-300' : 'text-slate-500'}`}
              aria-label={t(lang, 'audioCoachLabel')}
              aria-pressed={audioCoachEnabled}
            >
              {audioCoachEnabled ? <Volume2 className="w-5 h-5" /> : <VolumeX className="w-5 h-5" />}
            </button>
            <button
              onClick={openSettings}
              className="p-2.5 rounded-xl text-slate-300"
              aria-label={t(lang, 'openSettings')}
            >
              <Settings className="w-5 h-5" />
            </button>
          </div>
        </div>
      </header>

      {/* Offline Banner */}
      {!isOnline && (
        <div className="bg-amber-500/15 border-b border-amber-500/30 px-4 py-1.5 text-2xs text-amber-200 flex items-center justify-center gap-1.5">
          <WifiOff className="w-3.5 h-3.5 shrink-0" />
          <span>{t(lang, 'offlineBanner')}</span>
        </div>
      )}

      {/* Main Content Container */}
      <main className="flex-1 w-full max-w-lg mx-auto px-4 pt-3 pb-24">
        {activeTab === 'today' && <TodayView />}
        {/* A running workout stays mounted behind the other tabs: its sets and timers live there */}
        {(activePlan || activeTab === 'workout') && (
          <div hidden={activeTab !== 'workout'}>
            <ActiveWorkoutView key={workoutKey} />
          </div>
        )}
        {activeTab === 'progress' && <ProgressView />}
        {activeTab === 'plan' && <PlanView />}
        {activeTab === 'library' && <LibraryView />}
        {/* So does a question to the AI: leaving this tab must not lose it */}
        {(coachOpened || activeTab === 'coach') && (
          <div hidden={activeTab !== 'coach'}>
            <FormLabSettingsView />
          </div>
        )}
      </main>

      {/* Android-Style Fixed Bottom Navigation */}
      <nav className="fixed bottom-0 inset-x-0 z-40 bg-surface-900/95 backdrop-blur-md border-t border-slate-800 safe-bottom">
        <div className="max-w-lg mx-auto grid grid-cols-6 px-1 pt-2">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            const showLiveDot = item.id === 'workout' && Boolean(activePlan) && !workoutSaved;
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id)}
                className={`relative min-w-0 flex flex-col items-center gap-1 py-1.5 rounded-xl transition ${
                  active ? 'text-emerald-400' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <div className="relative">
                  <Icon className="w-5 h-5" />
                  {showLiveDot && (
                    <span className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                  )}
                  {badges[item.id] ? (
                    <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-slate-950 text-3xs font-extrabold flex items-center justify-center">
                      {badges[item.id]}
                    </span>
                  ) : null}
                </div>
                <span className="max-w-full truncate text-nav font-semibold">{t(lang, item.labelKey)}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
