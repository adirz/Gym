import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildQuestion, readTurn } from 'gym-illustration-maker';
import { CLAUDE_MODEL_CHOICES, type ClaudeCoachBody, type ClaudeDrawBody, type ClaudeModelChoice, type ClaudeStatus } from '../src/api/claudeBridgeContract';
import { CLI_SYSTEM_PROMPT, buildAnswerSchema, buildUserText, toCoachResponse } from '../src/api/coachPrompt';

/**
 * Runs the Claude Code command that the user installed and signed in to themselves.
 * Claude Code does its own sign-in and keeps its own credentials; nothing here reads them.
 */

export class ClaudeError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export const NOT_INSTALLED =
  'Claude Code is not installed on the computer running IronPulse. Install it from https://claude.com/claude-code, then run "claude auth login" there.';
export const NOT_SIGNED_IN =
  'Claude Code is not signed in on the computer running IronPulse. Run "claude auth login" there, then try again.';

const MINUTES = 60_000;

/**
 * Claude Code inherits the environment, minus settings that would switch it to an API key
 * or make it act as part of another Claude Code session.
 */
export function claudeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const keep = ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN'];
  return Object.fromEntries(
    Object.entries(env).filter(([k]) => keep.includes(k) || !/^(ANTHROPIC_|CLAUDE)/.test(k)),
  );
}

interface RunOptions {
  bin: string;
  args: string[];
  stdin?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  signal?: AbortSignal;
}

async function run({ bin, args, stdin = '', env = {}, timeoutMs, signal }: RunOptions): Promise<{ stdout: string; stderr: string }> {
  // An empty folder, so Claude Code finds no project files or settings to load.
  const cwd = await mkdtemp(join(tmpdir(), 'ironpulse-claude-'));
  try {
    return await new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new ClaudeError(499, 'Request cancelled.'));
      const child = spawn(bin, args, { cwd, env: { ...claudeEnv(process.env), ...env }, stdio: 'pipe' });
      let stdout = '';
      let stderr = '';
      const stop = (error: ClaudeError) => {
        child.kill();
        reject(error);
      };
      const timer = setTimeout(() => stop(new ClaudeError(504, 'Claude took too long to answer. Try again.')), timeoutMs);
      const onAbort = () => stop(new ClaudeError(499, 'Request cancelled.'));
      signal?.addEventListener('abort', onAbort);
      child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
      child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
      child.on('error', (e: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(e.code === 'ENOENT' ? new ClaudeError(503, NOT_INSTALLED) : new ClaudeError(502, `Could not start Claude Code (${e.code}).`));
      });
      child.on('close', () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve({ stdout, stderr });
      });
      // Claude Code can exit before it has read everything; its output says why.
      child.stdin.on('error', () => {});
      child.stdin.end(stdin);
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

/** Reads `claude auth status`, leaving out the account's email and organization. */
export function parseStatus(authJson: string, versionText: string): ClaudeStatus {
  let auth: { loggedIn?: unknown; authMethod?: unknown; subscriptionType?: unknown } = {};
  try {
    auth = JSON.parse(authJson);
  } catch {
    // Older versions print plain text; treat that as not signed in.
  }
  return {
    version: versionText.match(/\d+\.\d+\.\d+/)?.[0] ?? '',
    signedIn: auth.loggedIn === true,
    plan: auth.loggedIn === true && typeof auth.subscriptionType === 'string' ? auth.subscriptionType : null,
  };
}

/** Whether Claude Code is installed and signed in. Uses none of the plan's usage. */
export async function claudeStatus(bin: string): Promise<ClaudeStatus> {
  const [auth, version] = await Promise.all([
    run({ bin, args: ['auth', 'status'], timeoutMs: MINUTES / 2 }),
    run({ bin, args: ['--version'], timeoutMs: MINUTES / 2 }),
  ]);
  return parseStatus(auth.stdout, version.stdout);
}

interface Prompt {
  model: ClaudeModelChoice;
  system: string;
  text: string;
  images: { mediaType: string; base64: string }[];
  schema: object;
}

export function coachPrompt(body: ClaudeCoachBody): Prompt {
  const image = body.request.imageAttachment;
  return {
    model: body.model,
    system: CLI_SYSTEM_PROMPT,
    text: buildUserText(body),
    images: image ? [{ mediaType: image.mimeType, base64: image.base64 }] : [],
    schema: buildAnswerSchema(body),
  };
}

export const drawPrompt = ({ turn, model }: ClaudeDrawBody): Prompt => ({ model, ...buildQuestion(turn.request, turn.last) });

/** Checks a request body from the network. Returns null when it is not a step of a drawing. */
export function parseDrawBody(raw: unknown): ClaudeDrawBody | null {
  const { turn: given, model: wanted } = (raw ?? {}) as Partial<Record<keyof ClaudeDrawBody, unknown>>;
  const turn = readTurn(given);
  const model = CLAUDE_MODEL_CHOICES.find((m) => m === wanted);
  return turn && model ? { turn, model } : null;
}

export function promptArgs({ model, system, schema }: Prompt): string[] {
  return [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    // Only an answer is wanted: no tools, no plugins, no saved session.
    '--tools', '',
    '--safe-mode',
    '--strict-mcp-config',
    '--no-session-persistence',
    // The task is small, and more thinking mostly means a longer wait at the gym.
    '--effort', 'low',
    ...(model === 'default' ? [] : ['--model', model]),
    '--system-prompt', system,
    '--json-schema', JSON.stringify(schema),
  ];
}

/** Haiku can ignore the effort setting and think for over a minute, so it gets a fixed allowance. */
const promptEnv = ({ model }: Prompt): NodeJS.ProcessEnv =>
  model === 'haiku' ? { MAX_THINKING_TOKENS: '2000' } : {};

export function promptInput({ text, images }: Prompt): string {
  const content = [
    ...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.base64 } })),
    { type: 'text', text },
  ];
  return `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`;
}

/** Finds the answer in Claude Code's output, or explains why there is none. */
export function parseOutput(stdout: string, stderr = ''): unknown {
  let result: { is_error?: boolean; result?: unknown; structured_output?: unknown } | undefined;
  for (const line of stdout.split('\n')) {
    try {
      const event = JSON.parse(line);
      if (event?.type === 'result') result = event;
    } catch {
      // Not an event line.
    }
  }
  if (result && !result.is_error && result.structured_output) return result.structured_output;

  const said = (typeof result?.result === 'string' && result.result ? result.result : stderr).trim().slice(0, 300);
  if (/log ?in|logged out|authenticat|oauth|api key/i.test(said)) throw new ClaudeError(401, NOT_SIGNED_IN);
  if (/limit/i.test(said)) throw new ClaudeError(429, `Your Claude plan has reached its usage limit. Claude Code says: ${said}`);
  throw new ClaudeError(502, said ? `Claude Code could not answer: ${said}` : 'Claude gave no usable answer. Try again.');
}

async function ask(bin: string, prompt: Prompt, signal: AbortSignal): Promise<unknown> {
  const { stdout, stderr } = await run({
    bin,
    args: promptArgs(prompt),
    stdin: promptInput(prompt),
    env: promptEnv(prompt),
    timeoutMs: 3 * MINUTES,
    signal,
  });
  return parseOutput(stdout, stderr);
}

export const askCoach = async (bin: string, body: ClaudeCoachBody, signal: AbortSignal) => toCoachResponse(await ask(bin, coachPrompt(body), signal));
export const askToDraw = (bin: string, body: ClaudeDrawBody, signal: AbortSignal) => ask(bin, drawPrompt(body), signal);
