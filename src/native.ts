import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { KeepAwake } from '@capacitor-community/keep-awake';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { blobToBase64 } from './ai/media';
import type { AppLanguage } from './types/domain';

/** What the Android app does through Android itself, because its built-in browser cannot. */

export const isAndroidApp = Capacitor.isNativePlatform();

export async function speakNatively(text: string, lang: AppLanguage): Promise<void> {
  await TextToSpeech.stop();
  await TextToSpeech.speak({ text, lang: lang === 'he' ? 'he-IL' : 'en-US', rate: 1.02 });
}

export const stopSpeakingNatively = () => TextToSpeech.stop();

export async function keepScreenOnNatively(): Promise<{ release: () => Promise<void> }> {
  await KeepAwake.keepAwake();
  return { release: () => KeepAwake.allowSleep() };
}

/** `DatabaseFilePlugin.java`: survives a crash or an empty battery, unlike the built-in browser's storage. */
const DatabaseFile = registerPlugin<{
  read(): Promise<{ data?: string }>;
  write(options: { data: string }): Promise<void>;
}>('DatabaseFile');

export async function readDatabaseNatively(): Promise<Uint8Array | null> {
  const { data } = await DatabaseFile.read();
  return data ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : null;
}

export async function writeDatabaseNatively(bytes: Uint8Array): Promise<void> {
  await DatabaseFile.write({ data: await blobToBase64(new Blob([bytes.slice().buffer])) });
}

/** Saves a file: a normal download in a browser, Android's share sheet in the app. */
export async function saveFile(name: string, blob: Blob): Promise<void> {
  if (isAndroidApp) {
    const { uri } = await Filesystem.writeFile({ path: name, data: await blobToBase64(blob), directory: Directory.Cache });
    await Share.share({ files: [uri], dialogTitle: name }).catch((err: unknown) => {
      // Closing the share sheet without choosing anything is not a failure.
      if (!/cancel/i.test(String(err))) throw err;
    });
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
