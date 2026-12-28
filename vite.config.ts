import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { claudeBridge } from './bridge/claudeBridge';

/** Lists every built file in the service worker, so the phone saves the whole app on the first visit. */
function offlineFiles(): Plugin {
  let outDir = 'dist';
  return {
    name: 'ironpulse-offline-files',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    closeBundle() {
      const files = readdirSync(outDir, { recursive: true, encoding: 'utf8' })
        .filter((f) => f !== 'sw.js' && statSync(join(outDir, f)).isFile())
        .map((f) => f.replaceAll('\\', '/'))
        .sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update(readFileSync(join(outDir, f)));

      const path = join(outDir, 'sw.js');
      const source = readFileSync(path, 'utf8');
      const filled = source
        .replace("const BUILD_ID = 'dev';", `const BUILD_ID = '${hash.digest('hex').slice(0, 12)}';`)
        .replace('const BUILD_FILES = [];', `const BUILD_FILES = ${JSON.stringify(files.map((f) => `/${f}`))};`);
      if (filled.includes("BUILD_ID = 'dev'") || filled.includes('BUILD_FILES = []')) {
        throw new Error('public/sw.js has no BUILD_ID or BUILD_FILES line to fill in, so the app would not work offline.');
      }
      writeFileSync(path, filled);
    },
  };
}

export default defineConfig({
  plugins: [react(), claudeBridge(), offlineFiles()],
  server: { watch: { ignored: ['**/.android-tools/**', '**/android/**'] } },
  // Tailscale forwards its private https address to this port.
  preview: { port: 4173, strictPort: true, allowedHosts: ['.ts.net'] },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'bridge/**/*.test.ts'],
  },
});
