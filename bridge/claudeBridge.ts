import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import { CLAUDE_COACH_PATH, CLAUDE_DRAW_PATH, CLAUDE_STATUS_PATH, type ClaudeBridgeFailure } from '../src/api/claudeBridgeContract';
import { ClaudeError, askCoach, askToDraw, claudeStatus, parseDrawBody } from './claudeCli';
import { parseCoachBody } from '../src/api/coachPrompt';
import { codeMatches, formatCode, loadPairingCode } from './pairingCode';

const MAX_BODY = 12 * 1024 * 1024;

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new ClaudeError(413, 'That request is too large. Try a smaller photo.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ClaudeError(400, 'The request was not valid JSON.');
  }
}

/** Only the app itself may call: right address, same origin, right code. */
function checkCaller(req: IncomingMessage, pairingCode: string): void {
  if (req.method !== 'POST') throw new ClaudeError(405, 'Use POST.');
  const { origin, host } = req.headers;
  if (origin !== undefined && (!URL.canParse(origin) || new URL(origin).host !== host)) {
    throw new ClaudeError(403, 'Open IronPulse from the address your computer shows.');
  }
  if (!req.headers['content-type']?.startsWith('application/json')) throw new ClaudeError(415, 'Send JSON.');
  const given = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
  if (!codeMatches(pairingCode, given)) {
    throw new ClaudeError(401, 'Wrong pairing code. Copy the one shown in the terminal where IronPulse is running.');
  }
}

/** Request handler for the bridge's own paths. Everything else goes to `next`. */
export function createBridge({ pairingCode, bin = 'claude' }: { pairingCode: string; bin?: string }) {
  /** One coach question and one drawing at a time. */
  const busy = new Set<string>();

  async function answer(path: string, req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    if (path === CLAUDE_STATUS_PATH) return claudeStatus(bin);
    const given = await readJson(req);
    let ask: (signal: AbortSignal) => Promise<unknown>;
    if (path === CLAUDE_DRAW_PATH) {
      const body = parseDrawBody(given);
      if (!body) throw new ClaudeError(400, 'That is not a drawing request.');
      ask = (signal) => askToDraw(bin, body, signal);
    } else {
      const body = parseCoachBody(given);
      if (!body) throw new ClaudeError(400, 'That is not a coach request.');
      ask = (signal) => askCoach(bin, body, signal);
    }
    if (busy.has(path)) throw new ClaudeError(409, 'Claude is still answering the previous request.');
    busy.add(path);
    const cancel = new AbortController();
    const onClose = () => cancel.abort();
    res.on('close', onClose);
    try {
      return await ask(cancel.signal);
    } finally {
      res.off('close', onClose);
      busy.delete(path);
    }
  }

  return async (req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void> => {
    const path = req.url?.split('?')[0];
    if (path !== CLAUDE_STATUS_PATH && path !== CLAUDE_COACH_PATH && path !== CLAUDE_DRAW_PATH) return next();
    try {
      checkCaller(req, pairingCode);
      send(res, 200, await answer(path, req, res));
    } catch (err) {
      const known = err instanceof ClaudeError ? err : new ClaudeError(500, 'The Claude bridge failed.');
      if (known !== err) console.error('[claude bridge]', err);
      const failure: ClaudeBridgeFailure = { error: known.message };
      send(res, known.status, failure);
    }
  };
}

/** Lets the app use the Claude plan of whoever runs the server, through their own Claude Code. */
export function claudeBridge(): Plugin {
  const attach = (server: ViteDevServer | PreviewServer) => {
    // Without an HTTP server (such as under vitest) there is nobody to talk to.
    if (!server.httpServer) return;
    const pairingCode = loadPairingCode();
    server.middlewares.use(createBridge({ pairingCode }));
    const printUrls = server.printUrls.bind(server);
    server.printUrls = () => {
      printUrls();
      server.config.logger.info(`  ➜  Claude pairing code: ${formatCode(pairingCode)}`);
    };
  };
  return { name: 'ironpulse-claude-bridge', configureServer: attach, configurePreviewServer: attach };
}
