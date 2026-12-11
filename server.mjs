import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { createPlanner } from './game/strategy.mjs';
import { LiveSession } from './server/live.mjs';
import { createJournal } from './server/journal.mjs';
import { createSimulationJournalReceiver } from './server/simulation-journal.mjs';
import { lastArena } from './server/last-arena.mjs';
import { defaultTeamToken, resolveTeamToken } from './server/team-token.mjs';

const lastView = await lastArena().catch(error => {
  console.error('Не удалось прочитать снимок последней игры.', error.message);
});
const live = new LiveSession({ createPlanner, journalFactory: createJournal, lastView });
const simulationLogs = createSimulationJournalReceiver(createJournal);
const port = Number(process.env.PORT || 4173);
const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const types = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.mjs': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.md': 'text/plain',
};

function controlState() {
  return { ...live.snapshot(), hasDefaultToken: Boolean(defaultTeamToken) };
}

function reply(res, status, body, type = 'application/json') {
  res.writeHead(status, {
    'Content-Type': type + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
  });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

async function bodyOf(req, limit = 16384) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Error('Требуется JSON.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('Слишком большой запрос.');
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Требуется объект.');
  return body;
}

function optionsOf(body) {
  const { mode = 'balanced', waypoint = null, exit = null, turnLimit = 900 } = body ?? {};
  if (!['balanced', 'cautious', 'evacuate'].includes(mode)) throw new Error('Неизвестный профиль.');
  for (const point of [waypoint, exit]) {
    if (point !== null && !(Array.isArray(point) && point.length === 2 && point.every(Number.isSafeInteger)))
      throw new Error('Проверьте координаты.');
  }
  if (!Number.isSafeInteger(turnLimit) || turnLimit < 1) throw new Error('Проверьте длительность раунда.');
  return { mode, waypoint, exit, turnLimit };
}

const server = http.createServer(async (req, res) => {
  if (!hosts.has(req.headers.host)) return reply(res, 403, { error: 'Требуется локальный адрес.' });
  try {
    const route = new URL(req.url, 'http://localhost').pathname;
    if (route.startsWith('/control/')) {
      if (req.method === 'GET' && route === '/control/state') return reply(res, 200, controlState());
      if (
        req.method !== 'POST' ||
        (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host)
      )
        return reply(res, 403, { error: 'Запрос отклонён.' });
      if (route === '/control/simulation-log') {
        const turn = await bodyOf(req, 128 * 1024);
        return reply(res, 200, await simulationLogs.accept(turn));
      }
      const body = await bodyOf(req);
      if (route === '/control/info') {
        if (!['rounds', 'logs'].includes(body.resource)) throw new Error('Неизвестный источник.');
        return reply(
          res,
          200,
          await live.readInfo({
            resource: body.resource,
            environment: body.environment,
            token: resolveTeamToken(body.token),
          }),
        );
      }
      if (route === '/control/start') {
        if (live.snapshot().running) return reply(res, 409, { error: 'Сессия уже активна.' });
        if (!['test', 'prod'].includes(body.environment)) throw new Error('Выберите игровой сервер.');
        live.start({
          token: resolveTeamToken(body.token),
          environment: body.environment,
          options: optionsOf(body.options),
        });
      } else if (route === '/control/stop') live.stop();
      else if (route === '/control/recall') live.requestRecall();
      else if (route === '/control/options') live.updateOptions(optionsOf(body));
      else return reply(res, 404, { error: 'Маршрут не найден.' });
      return reply(res, 200, controlState());
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, {});
    const file =
      route === '/'
        ? 'public/index.html'
        : /^\/(?:public|game)\/[a-z0-9_-]+\.(?:mjs|css|svg)$/.test(route) ||
            ['/STRATEGY.md', '/README.md', '/GAME.md'].includes(route)
          ? route.slice(1)
          : null;
    if (!file) return reply(res, 404, {});
    const content = await readFile(new URL('./' + file, import.meta.url));
    reply(res, 200, req.method === 'HEAD' ? '' : content, types[extname(file)]);
  } catch (error) {
    reply(res, error.code === 'ENOENT' ? 404 : 400, {
      error: error instanceof SyntaxError ? 'Проверьте формат JSON.' : error.message,
    });
  }
});
server.listen(port, '127.0.0.1', () => console.log(`DatsEscape • http://localhost:${port}`));
