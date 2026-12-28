import { randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * The dev server is open to everyone on the same Wi-Fi, so using the Claude plan takes
 * a code that only shows in the terminal of the computer running IronPulse.
 */

// No 0/O, 1/I/L: the code gets typed on a phone.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const LENGTH = 10;

const normalize = (code: string) => code.toUpperCase().replace(/[^0-9A-Z]/g, '');
export const formatCode = (code: string) => `${code.slice(0, LENGTH / 2)}-${code.slice(LENGTH / 2)}`;

export const pairingCodeFile = () =>
  join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'ironpulse', 'claude-pairing-code');

/** Reads the saved code, or makes one the first time, so phones stay paired across restarts. */
export function loadPairingCode(file = pairingCodeFile()): string {
  try {
    const saved = normalize(readFileSync(file, 'utf8'));
    if (saved.length === LENGTH) return saved;
  } catch {
    // Not made yet.
  }
  const code = Array.from({ length: LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${formatCode(code)}\n`, { mode: 0o600 });
  } catch {
    // Still works, but only until the server restarts.
  }
  return code;
}

export function codeMatches(expected: string, given: string): boolean {
  const [a, b] = [Buffer.from(expected), Buffer.from(normalize(given))];
  return a.length === b.length && timingSafeEqual(a, b);
}
