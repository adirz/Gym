import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLAUDE_COACH_PATH, CLAUDE_DRAW_PATH, CLAUDE_STATUS_PATH, type ClaudeCoachBody } from '../src/api/claudeBridgeContract';
import { buildReadOnlyContextSnapshot, ingestCoachResponse } from '../src/api/coachGateway';
import { COACH_API_VERSION, DEFAULT_COACH_PERMISSIONS } from '../src/api/protocol';
import { GymDatabase } from '../src/db/database';
import { createBridge } from './claudeBridge';
import { ClaudeError, claudeEnv, coachPrompt, parseOutput, parseStatus, promptArgs, promptInput } from './claudeCli';
import { buildAnswerSchema, parseCoachBody, toCoachResponse } from '../src/api/coachPrompt';
import { codeMatches, formatCode, loadPairingCode } from './pairingCode';

const ANSWER = {
  coachMessage: 'Add easy cardio.',
  trainingChanges: [
    {
      title: 'More Zone 2',
      summary: 'Adds 10 minutes.',
      action: 'update_slot_cardio',
      targetSlotId: 'slot_3_a1_z2',
      newAerobicTargetMin: 45,
      rationale: 'Low volume.',
    },
  ],
};

let dir: string;
let db: GymDatabase;
let body: ClaudeCoachBody;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ironpulse-test-'));
  db = await GymDatabase.createInMemory();
  body = {
    model: 'default',
    language: 'en',
    scopes: { allowInsights: true, allowTrainingChanges: true, allowCreateTrainingSet: true },
    request: {
      protocol: COACH_API_VERSION,
      intent: 'generate_insights',
      userMessage: 'How is my balance?',
      context: buildReadOnlyContextSnapshot(db, DEFAULT_COACH_PERMISSIONS, 'gym_main'),
    },
  };
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('pairing code', () => {
  it('is made once, kept private to the user, and forgiving to type', () => {
    const file = join(dir, 'config', 'code');
    const code = loadPairingCode(file);
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{10}$/);
    expect(loadPairingCode(file)).toBe(code);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(codeMatches(code, ` ${formatCode(code).toLowerCase()} `)).toBe(true);
    expect(codeMatches(code, '')).toBe(false);
    expect(codeMatches(code, code.slice(1))).toBe(false);
  });
});

describe('coach request', () => {
  it('accepts what the app sends', () => {
    expect(parseCoachBody(JSON.parse(JSON.stringify(body)))).toEqual({ ...body, request: { ...body.request, imageAttachment: undefined } });
  });

  it('refuses anything else', () => {
    const request = body.request;
    const bad: unknown[] = [
      null,
      { prompt: 'write me an essay' },
      { ...body, model: '--dangerously-skip-permissions' },
      { ...body, language: 'xx' },
      { ...body, request: { ...request, protocol: 'other' } },
      { ...body, request: { ...request, intent: 'connect_handshake' } },
      { ...body, request: { ...request, userMessage: 'x'.repeat(5_000) } },
      { ...body, request: { ...request, context: { cycleSlots: 'none' } } },
      { ...body, request: { ...request, imageAttachment: { mimeType: 'text/html', base64: 'AAAA' } } },
      { ...body, request: { ...request, imageAttachment: { mimeType: 'image/png', base64: '<svg>' } } },
    ];
    for (const b of bad) expect(parseCoachBody(b), JSON.stringify(b)?.slice(0, 80)).toBeNull();
  });

  it('offers Claude only the proposal kinds and cycle slots that exist', () => {
    const lists = (schema: Record<string, unknown>) => Object.keys(schema.properties as object);
    const all = buildAnswerSchema(body);
    expect(lists(all)).toEqual(['coachMessage', 'insights', 'trainingChanges', 'newExercises']);
    expect(JSON.stringify(all)).toContain('slot_3_a1_z2');
    const scopes = { allowInsights: true, allowTrainingChanges: false, allowCreateTrainingSet: false };
    expect(lists(buildAnswerSchema({ ...body, scopes }))).toEqual(['coachMessage', 'insights']);
  });

  it('puts odd answers in a shape the validator can judge', () => {
    for (const odd of [null, 'text', { insights: 'none' }, { newExercises: [null, 3] }]) {
      expect(toCoachResponse(odd)).toMatchObject({ protocol: COACH_API_VERSION, proposals: [] });
    }
    // The list decides the kind, whatever the item says.
    expect(toCoachResponse({ insights: [{ title: 'T', summary: 'S', kind: 'create_training_set' }] })).toMatchObject({
      proposals: [{ title: 'T', summary: 'S', payload: { kind: 'insight' } }],
    });
  });
});

describe('Claude Code command', () => {
  it('runs without tools, extensions or saved sessions', () => {
    const args = promptArgs(coachPrompt(body));
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args).toEqual(expect.arrayContaining(['-p', '--safe-mode', '--strict-mcp-config', '--no-session-persistence']));
    expect(args).not.toContain('--model');
    // The athlete's text goes in through stdin, where it cannot be read as an option.
    expect(args.join(' ')).not.toContain(body.request.userMessage);
    expect(promptArgs(coachPrompt({ ...body, model: 'haiku' })).join(' ')).toContain('--model haiku');
  });

  it('sends the photo along', () => {
    const imageAttachment = { mimeType: 'image/jpeg', base64: 'AAAA' };
    const sent = JSON.parse(promptInput(coachPrompt({ ...body, request: { ...body.request, imageAttachment } })));
    expect(sent.message.content.map((c: { type: string }) => c.type)).toEqual(['image', 'text']);
  });

  it('cannot fall back to an API key from the environment', () => {
    const env = claudeEnv({ PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', CLAUDECODE: '1', CLAUDE_CONFIG_DIR: '/c' });
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', CLAUDE_CONFIG_DIR: '/c' });
  });

  it('reports the plan but never who the account belongs to', () => {
    const auth = { loggedIn: true, authMethod: 'claude.ai', email: 'someone@example.com', orgName: 'Org', subscriptionType: 'pro' };
    expect(parseStatus(JSON.stringify(auth), '2.1.278 (Claude Code)')).toEqual({ version: '2.1.278', signedIn: true, plan: 'pro' });
    expect(parseStatus('{"loggedIn":false}', '')).toMatchObject({ signedIn: false, plan: null });
    expect(parseStatus('Not logged in', '')).toMatchObject({ signedIn: false });
  });

  it('explains why there is no answer', () => {
    const failure = (result: object | null, stderr = '') => {
      try {
        parseOutput(result ? `{"type":"system"}\n${JSON.stringify({ type: 'result', ...result })}\n` : 'noise', stderr);
      } catch (err) {
        return err as ClaudeError;
      }
      throw new Error('expected a failure');
    };
    expect(failure({ is_error: true, result: "You've hit your limit · resets 3pm" })).toMatchObject({ status: 429, message: expect.stringContaining('resets 3pm') });
    expect(failure({ is_error: true, result: 'Not logged in · Please run /login' })).toMatchObject({ status: 401 });
    expect(failure({ is_error: false, result: 'plain text' })).toMatchObject({ status: 502 });
    expect(failure(null, 'boom')).toMatchObject({ status: 502, message: expect.stringContaining('boom') });
  });
});

describe('bridge over HTTP', () => {
  const pairingCode = 'ABCDE23456';
  let server: Server;
  let base: string;

  /** Stands in for Claude Code. Answers at once, or hangs while the file "hang" exists. */
  const fakeClaude = () => `#!${process.execPath}
const { existsSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'auth') console.log(JSON.stringify({ loggedIn: true, email: 'someone@example.com', subscriptionType: 'max' }));
else if (args[0] === '--version') console.log('9.8.7 (Claude Code)');
else {
  let input = '';
  process.stdin.on('data', (d) => (input += d)).on('end', () => {
    writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, input);
    if (existsSync(${JSON.stringify(join(dir, 'hang'))})) return setTimeout(() => {}, 60000);
    console.log(JSON.stringify({ type: 'result', is_error: false, structured_output: ${JSON.stringify(ANSWER)} }));
  });
}
`;

  const post = (path: string, data: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pairingCode}`, ...headers },
      body: JSON.stringify(data),
      signal,
    });

  beforeAll(async () => {
    const bin = join(dir, 'claude');
    writeFileSync(bin, fakeClaude());
    chmodSync(bin, 0o755);
    const bridge = createBridge({ pairingCode, bin });
    server = createServer((req, res) => void bridge(req, res, () => res.writeHead(404).end('app')));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('turns away callers without the code, from other sites, or with other methods', async () => {
    expect((await post(CLAUDE_STATUS_PATH, {}, { Authorization: '' })).status).toBe(401);
    expect((await post(CLAUDE_COACH_PATH, body, { Authorization: 'Bearer ABCDE-99999' })).status).toBe(401);
    expect((await post(CLAUDE_STATUS_PATH, {}, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(CLAUDE_STATUS_PATH, {}, { Origin: 'null' })).status).toBe(403);
    expect((await post(CLAUDE_STATUS_PATH, {}, { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await fetch(base + CLAUDE_STATUS_PATH)).status).toBe(405);
    expect((await fetch(`${base}/index.html`)).status).toBe(404);
    expect(existsSync(join(dir, 'seen.json'))).toBe(false);
  });

  it('reports the connection', async () => {
    const res = await post(CLAUDE_STATUS_PATH, {}, { Origin: base });
    expect(await res.json()).toEqual({ version: '9.8.7', signedIn: true, plan: 'max' });
  });

  it('returns proposals that still wait for approval in the app', async () => {
    const res = await post(CLAUDE_COACH_PATH, body);
    expect(res.status).toBe(200);
    expect(readFileSync(join(dir, 'seen.json'), 'utf8')).toContain('How is my balance?');
    const { staged, rejectedReasons } = ingestCoachResponse(db, await res.json(), 'claude_subscription');
    expect(rejectedReasons).toEqual([]);
    expect(staged).toMatchObject([{ kind: 'change_training', source: 'claude_subscription', status: 'pending' }]);
  });

  it('draws an exercise and refuses anything else on that path', async () => {
    const turn = { request: { name: 'Arnold Press', muscles: { primary: ['front_delts'] } } };
    const res = await post(CLAUDE_DRAW_PATH, { turn, model: 'sonnet' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(ANSWER);
    const seen = readFileSync(join(dir, 'seen.json'), 'utf8');
    expect(seen).toContain('Exercise: Arnold Press');
    expect((await post(CLAUDE_DRAW_PATH, { turn: { request: {} }, model: 'sonnet' })).status).toBe(400);
    expect((await post(CLAUDE_DRAW_PATH, { turn, model: 'other' })).status).toBe(400);
    expect((await post(CLAUDE_DRAW_PATH, { turn, model: 'sonnet' }, { Authorization: '' })).status).toBe(401);
  });

  it('answers one request at a time and stops when the app goes away', async () => {
    writeFileSync(join(dir, 'hang'), '');
    rmSync(join(dir, 'seen.json'));
    const phone = new AbortController();
    const first = post(CLAUDE_COACH_PATH, body, {}, phone.signal).catch(() => 'cancelled');
    await expect.poll(() => existsSync(join(dir, 'seen.json')), { timeout: 5000 }).toBe(true);
    expect((await post(CLAUDE_COACH_PATH, body)).status).toBe(409);
    phone.abort();
    expect(await first).toBe('cancelled');
    rmSync(join(dir, 'hang'));
    await expect.poll(async () => (await post(CLAUDE_COACH_PATH, body)).status, { timeout: 5000 }).toBe(200);
  });

  it('says so when Claude Code is not installed', async () => {
    const bridge = createBridge({ pairingCode, bin: join(dir, 'missing') });
    const other = createServer((req, res) => void bridge(req, res, () => res.end()));
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    const res = await fetch(`http://127.0.0.1:${(other.address() as AddressInfo).port}${CLAUDE_STATUS_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pairingCode}` },
      body: '{}',
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: expect.stringContaining('not installed') });
    other.closeAllConnections();
    other.close();
  });
});
