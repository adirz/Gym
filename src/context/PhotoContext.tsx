import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { blobToBase64, compressImageFile } from '../ai/media';
import { PhotoQueue, type PhotoJob } from '../ai/photoQueue';
import { activeAi } from '../ai/providers';
import { identifyMachineFromPhoto } from '../ai/vision';
import { readBinaryFile, saveMediaBlob } from '../db/storage';
import { useApp } from './AppContext';

/** Machine photos being recognized. They go on while the user does something else in the app. */
interface PhotoContextValue {
  jobs: PhotoJob[];
  /** Whether an AI is connected that can look at photos. */
  canRecognize: boolean;
  add: (photo: Blob) => Promise<void>;
  retry: (id: string) => void;
  remove: (id: string) => void;
}

const PhotoContext = createContext<PhotoContextValue | null>(null);

const onScreen = () =>
  new Promise<void>((resolve) => {
    if (!document.hidden) return resolve();
    const check = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', check);
      resolve();
    };
    document.addEventListener('visibilitychange', check);
  });

export function PhotoProvider({ children }: { children: ReactNode }) {
  const { db, version, profile, activeGymId, refresh } = useApp();
  const ai = activeAi(db.getCoachConnectionConfig(), profile.geminiProxyUrl);
  const latest = useRef(ai);
  latest.current = ai;
  const queue = useMemo(
    () =>
      new PhotoQueue({
        db,
        read: readBinaryFile,
        identify: async (photo, connection, patience) => {
          const base64 = await blobToBase64(new Blob([photo.slice().buffer], { type: 'image/jpeg' }));
          return identifyMachineFromPhoto({ mimeType: 'image/jpeg', base64 }, db.listExercises(), connection, patience);
        },
        ai: () => latest.current,
        online: () => navigator.onLine,
        ready: onScreen,
        onChange: refresh,
      }),
    [db, refresh],
  );

  // Photos that were waiting for a connection, for an AI, or for the app to be opened again
  const canRecognize = ai !== null;
  useEffect(() => {
    const goOn = () => {
      if (!document.hidden) void queue.work();
    };
    goOn();
    window.addEventListener('online', goOn);
    document.addEventListener('visibilitychange', goOn);
    // The phone often says "online" in a basement gym without a usable signal
    const timer = setInterval(goOn, 60_000);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', goOn);
      document.removeEventListener('visibilitychange', goOn);
    };
  }, [queue, canRecognize]);

  const add = useCallback(
    async (photo: Blob) => {
      const { blob } = await compressImageFile(photo, 1024, 0.82);
      queue.add(await saveMediaBlob('photo', blob), activeGymId);
    },
    [queue, activeGymId],
  );
  const retry = useCallback((id: string) => queue.retry(id), [queue]);
  const remove = useCallback((id: string) => queue.remove(id), [queue]);

  const value = useMemo(
    () => ({ jobs: queue.jobs(), canRecognize, add, retry, remove }),
    [queue, version, canRecognize, add, retry, remove],
  );
  return <PhotoContext.Provider value={value}>{children}</PhotoContext.Provider>;
}

export function usePhotos(): PhotoContextValue {
  const ctx = useContext(PhotoContext);
  if (!ctx) throw new Error('usePhotos must be used inside PhotoProvider');
  return ctx;
}
