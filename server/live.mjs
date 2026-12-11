import { request as httpsRequest } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { updateRoster } from './roster.mjs';
import { checkStep, personalOptions } from './orders.mjs';
import { ManualHolds } from './manual-holds.mjs';
import { estimateRings } from '../game/rings.mjs';

const origins = new Map([
  ['test', 'https://games-test.datsteam.dev'],
  ['prod', 'https://games.datsteam.dev'],
]);
const listFields = ['mice', 'enemy', 'cells', 'walls', 'coins', 'cheese', 'bags', 'boots', 'belts', 'armors', 'caps', 'traps', 'trapEvents', 'moves'];
const requestSpacing = 350;
const clock = () => performance.now();
const infoPaths = new Map([['rounds', '/api/rounds'], ['logs', '/api/logs']]);

function checkCredentials(environment, token) {
  if (!origins.has(environment)) throw new Error('Неизвестный игровой сервер.');
  if (typeof token !== 'string' || !/^[\x21-\x7E]{1,8192}$/.test(token)) throw new Error('Проверьте токен команды.');
}

function errorText(error, token) {
  const text = String(error?.message || 'Ошибка соединения');
  return (token ? text.replaceAll(token, '•••') : text).slice(0, 360);
}

function journalOptions({ mode, command, exit, waypoint, turnLimit, formation, escort, mouseOrders }) {
  return { mode, command, exit, waypoint, turnLimit, formation, escort, mouseOrders };
}

async function sendRequest(url, { token, body, signal }) {
  const headers = { 'X-Auth-Token': token, Accept: 'application/json' };
  const data = body === undefined ? undefined : JSON.stringify(body);
  if (data !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(data);
  }
  return new Promise((resolve, reject) => {
    // node:https keeps connections alive on Node 20 and does not follow redirects.
    const req = httpsRequest(url, { method: data === undefined ? 'GET' : 'POST', headers, signal }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        let body;
        try { body = JSON.parse(raw); } catch { body = null; }
        resolve({ status: res.statusCode, body, retryAfter: res.headers['retry-after'] });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

function retryDelay(header) {
  if (!header) return 0;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  return Math.max(0, Date.parse(header) - Date.now()) || 0;
}

function readArena(value) {
  if (!value || typeof value.roundId !== 'string' || !value.roundId || !Number.isSafeInteger(value.turnNo) || value.turnNo < 0) {
    throw new Error('Сервер не вернул идентификаторы раунда и хода.');
  }
  const arena = { ...value };
  for (const name of listFields) {
    if (arena[name] == null) arena[name] = [];
    if (!Array.isArray(arena[name])) throw new Error('Некорректное поле арены ' + name + '.');
  }
  return arena;
}

function livingMice(arena) {
  return (arena?.mice ?? []).filter(mouse => mouse && (mouse.hp === undefined || mouse.hp > 0));
}

function recallGroup(arena) {
  const mice = livingMice(arena);
  if (!mice.length || mice.length > 3 || mice.some(mouse => !mouse.id)) return null;
  return JSON.stringify([arena.roundId, ...mice.map(mouse => mouse.id).sort()]);
}

function captainRecall(arena, plan) {
  return {
    ...plan,
    command: { roundId: arena.roundId, turnNo: arena.turnNo, recall: true, mice: [] },
    decisions: livingMice(arena).map(({ id }) => ({
      id, role: 'recall', reason: 'Отзыв по команде капитана', target: null, path: [],
    })),
  };
}

function hasAction(batch) {
  return batch.recall === true || batch.mice.some(m => m.path?.length || m.facing || m.target || m.heal > 0 || m.equip?.length);
}

function blankState() {
  return {
    running: false, phase: 'stopped', environment: null, options: {}, arena: null, previousMice: [], plan: null, roster: [], pendingSteps: {},
    lastError: null, log: [], logFile: null, logError: null, requests: 0, movesSent: 0, missedDeadlines: 0, recallPending: false,
  };
}

function surveyedMap(view) {
  const known = view.plan?.known || view.known;
  if (!view.arena || !known) return null;
  return {
    environment: view.environment, roundId: view.arena.roundId, turnNo: view.arena.turnNo,
    known: {
      cells: known.cells || [], walls: known.walls || [],
      spawnSites: known.spawnSites || [], spawnCells: known.spawnCells || [], confirmedExit: known.confirmedExit || null,
    },
  };
}

export class LiveSession {
  #createPlanner;
  #transport;
  #journalFactory;
  #state = blankState();
  #run = null;
  #info = null;
  #nextRequestAt = 0;
  #lastAttempt = null;
  #lastKnown = null;
  #resumeMap = null;

  constructor({ createPlanner, transport = sendRequest, journalFactory, lastView }) {
    if (lastView) this.#state = { ...blankState(), ...lastView };
    this.#createPlanner = createPlanner;
    this.#transport = transport;
    this.#journalFactory = journalFactory;
  }

  snapshot() {
    if (!this.#state.plan?.known && this.#lastKnown) return { ...this.#state, known: this.#lastKnown };
    return this.#state;
  }

  start({ environment, token, options = {} }) {
    if (this.#run) throw new Error('Сессия уже запущена.');
    checkCredentials(environment, token);
    if (this.#info) this.#finishInfo(this.#info, new Error('Запуск автопилота прервал диагностический запрос.'));
    this.#resumeMap = surveyedMap(this.snapshot()) || this.#resumeMap;
    const run = { environment, token, controller: new AbortController(), planner: null, recall: null, journal: null, holds: new ManualHolds() };
    const state = { ...blankState(), running: true, phase: 'connecting', environment, options: { ...options } };
    this.#state = state;
    this.#lastKnown = null;
    this.#run = run;
    const onError = error => {
      if (this.#state !== state || state.logError) return;
      state.logError = 'Ошибка записи игрового журнала. ' + errorText(error, run.token);
      this.#log('error', state.logError);
    };
    try {
      run.journal = this.#journalFactory?.({ source: 'live', environment, secret: token, onError });
      state.logFile = run.journal?.file ?? null;
    } catch (error) {
      onError(error);
    }
    this.#record(run, 'session.start', { environment, options: journalOptions(options) });
    this.#log('info', 'Подключение к ' + (environment === 'test' ? 'тестовому' : 'турнирному') + ' серверу.');
    void this.#play(run);
    return this.snapshot();
  }

  updateOptions(options) {
    this.#state.options = { ...this.#state.options, ...options };
    this.#record(this.#run, 'options', { options: journalOptions(this.#state.options) });
    return this.snapshot();
  }

  #checkMouse({ mouseId, roundId, turnNo }) {
    const arena = this.#state.arena;
    if (!this.#run || !arena || arena.roundId !== roundId || !Number.isInteger(turnNo) ||
        turnNo > arena.turnNo || turnNo < arena.turnNo - 1 || !livingMice(arena).some(m => m.id === mouseId))
      throw new Error('Состав или ход изменился. Выберите мышь на текущей арене.');
    return arena;
  }

  updateMouse(body) {
    this.#checkMouse(body);
    const { mouseId } = body;
    const orders = new Map(Object.entries(this.#state.options.mouseOrders || {}));
    const order = { ...orders.get(mouseId), ...personalOptions(body) };
    for (const key of Object.keys(order)) if (order[key] == null || order[key] === false) delete order[key];
    if (Object.keys(order).length) orders.set(mouseId, order);
    else orders.delete(mouseId);
    if (!order.manual) {
      delete this.#state.pendingSteps[mouseId];
      this.#run.holds.forget(mouseId);
    }
    return this.updateOptions({ mouseOrders: Object.fromEntries(orders) });
  }

  #checkManual(body) {
    const arena = this.#checkMouse(body);
    if (this.#state.phase !== 'playing' || clock() >= this.#run.stepExpiresAt)
      throw new Error('Нет свежего хода от жюри. Дождитесь обновления арены и повторите шаг.');
    const { mouseId } = body;
    if (!Object.hasOwn(this.#state.options.mouseOrders || {}, mouseId) || !this.#state.options.mouseOrders[mouseId].manual)
      throw new Error('Сначала включите ручное управление мышью.');
    return arena;
  }

  queueStep(body) {
    const arena = this.#checkManual(body);
    const { mouseId, delta } = body;
    checkStep(delta);
    if (!this.#run.holds.acceptTap(body)) return this.snapshot();
    const step = { delta, turnNo: arena.turnNo + 1 };
    this.#state.pendingSteps = { ...this.#state.pendingSteps, [mouseId]: step };
    this.#record(this.#run, 'manual.queue', { mouseId, ...step, targetTurn: step.turnNo, turnNo: arena.turnNo });
    return this.snapshot();
  }

  updateHold(body) {
    const arena = body.delta === null ? this.#state.arena : this.#checkManual(body);
    const changed = this.#run?.holds.update(body, arena?.turnNo, clock());
    if (changed && !body.renew) this.#record(this.#run, body.delta === null ? 'manual.release' : 'manual.hold',
      { mouseId: body.mouseId, delta: body.delta });
    return { ok: true };
  }

  requestRecall() {
    const { arena, environment, plan } = this.#state;
    if (!this.#run) throw new Error('Сначала подключите автопилот.');
    const group = recallGroup(arena);
    if (!group) throw new Error('Отзыв доступен, когда на арене осталось от одной до трёх ваших мышей.');
    if (this.#run.recall) throw new Error('Отзыв уже запрошен.');
    const sent = this.#lastAttempt === JSON.stringify([environment, arena.roundId, arena.turnNo]);
    if (sent && plan?.command?.recall) throw new Error('Автопилот уже отправил отзыв на этом ходу.');
    this.#run.recall = { group, sentTurn: null };
    this.#state.recallPending = true;
    if (!sent && plan) this.#state.plan = captainRecall(arena, plan);
    this.#record(this.#run, 'recall.request', { mice: livingMice(arena).map(m => m.id) });
    this.#log('info', 'Капитан запросил отзыв отряда.');
    return this.snapshot();
  }

  async readInfo({ resource, environment, token } = {}) {
    if (!infoPaths.has(resource)) throw new Error('Выберите расписание или журнал.');
    if (this.#info) throw new Error('Предыдущий диагностический запрос ещё выполняется.');
    if (!this.#run) checkCredentials(environment, token);
    const run = this.#run || { environment, token, controller: new AbortController() };
    return new Promise((resolve, reject) => {
      const job = { run, offline: !this.#run, resource, resolve, reject, controller: new AbortController() };
      this.#info = job;
      job.timer = setTimeout(() => this.#finishInfo(job, new Error('Время ожидания истекло. Попробуйте повторить запрос.')), 9000);
      if (job.offline) void this.#readInfo(job);
    });
  }

  #finishInfo(job, error, value) {
    if (this.#info !== job) return;
    clearTimeout(job.timer);
    this.#info = null;
    job.controller.abort();
    const message = error && errorText(error, job.run.token);
    if (job.offline) job.run.token = '';
    if (error) job.reject(new Error(message));
    else job.resolve(value);
  }

  async #readInfo(job, turnBoundary = null) {
    try {
      const signal = AbortSignal.any([job.run.controller.signal, job.controller.signal]);
      await this.#slot(signal);
      let requestSignal = signal;
      if (turnBoundary !== null) {
        // Leave enough time before the next arena request even if diagnostics time out.
        const budget = Math.floor(turnBoundary - clock() - 100);
        if (budget < requestSpacing) return;
        requestSignal = AbortSignal.any([signal, AbortSignal.timeout(budget)]);
      }
      const value = await this.#request(job.run, infoPaths.get(job.resource), undefined, requestSignal);
      const valid = job.resource === 'logs' ? Array.isArray(value) : Array.isArray(value.rounds);
      if (!valid) throw new Error('Некорректный ответ сервера на запрос диагностики.');
      if (job.resource === 'logs') this.#record(job.run, 'api.logs', { entries: value.map(({ time, message }) => ({ time, message })) });
      this.#finishInfo(job, null, value);
    } catch (error) {
      this.#finishInfo(job, error);
    }
  }

  stop() {
    if (this.#run) {
      this.#log('info', 'Управление остановлено.');
      this.#end('stopped');
    } else if (this.#info) this.#finishInfo(this.#info, new Error('Запрос остановлен.'));
    return this.snapshot();
  }

  #end(phase) {
    const { requests, movesSent, missedDeadlines } = this.#state;
    this.#record(this.#run, 'session.end', { phase, requests, movesSent, missedDeadlines });
    this.#run.journal?.close();
    if (this.#info) this.#finishInfo(this.#info, new Error('Сессия остановлена.'));
    this.#run.controller.abort();
    this.#run.token = '';
    if (this.#run.recall && this.#run.recall.sentTurn === null) this.#state.plan = null;
    this.#run = null;
    this.#state.recallPending = false;
    this.#state.pendingSteps = {};
    this.#state.running = false;
    this.#state.phase = phase;
  }

  #log(type, message) {
    const { log, arena } = this.#state;
    log.push({ time: new Date().toISOString(), turnNo: arena?.turnNo ?? null, type, message });
    if (log.length > 100) log.shift();
  }

  #record(run, type, fields, arena = this.#state.arena) {
    // A stopped run can still return from its transport after a reconnect.
    if (run && run === this.#run) run.journal?.write(type, {
      roundId: arena?.roundId ?? null,
      turnNo: arena?.turnNo ?? null,
      ...fields,
    });
  }

  async #slot(signal) {
    // The clock survives stop/start. A reconnect cannot burst through the token quota.
    while (this.#nextRequestAt > clock()) {
      await delay(Math.max(1, Math.ceil(this.#nextRequestAt - clock())), undefined, { signal });
    }
    signal.throwIfAborted();
  }

  async #request(run, path, body, signal = run.controller.signal) {
    signal.throwIfAborted();
    const url = origins.get(run.environment) + path;
    const started = clock();
    this.#nextRequestAt = started + requestSpacing;
    this.#state.requests++;
    let response, message;
    try {
      response = await this.#transport(url, {
        token: run.token, body, signal: AbortSignal.any([signal, AbortSignal.timeout(9000)]),
      });
      signal.throwIfAborted();
      const { status, body: result } = response;
      if (status === 429) {
        this.#nextRequestAt = Math.max(this.#nextRequestAt, clock() + Math.max(1000, retryDelay(response.retryAfter)));
      }
      if (status !== 200 || result?.code || result?.errors?.length) {
        const details = Array.isArray(result?.errors) ? result.errors.join(' · ') : String(result?.error || '');
        const code = result?.code ? ' / ' + result.code : '';
        const e = new Error('HTTP ' + status + code + (details ? ' — ' + details : ''));
        e.status = status;
        throw e;
      }
      if (result === null || typeof result !== 'object') throw new Error('Игровой сервер прислал некорректный JSON.');
      return result;
    } catch (err) {
      message = errorText(err, run.token);
      throw err;
    } finally {
      const result = response?.body;
      const context = path === '/api/arena' && typeof result?.roundId === 'string' ? result : this.#state.arena;
      this.#record(run, 'http.result', {
        path, method: body === undefined ? 'GET' : 'POST', status: response?.status ?? null,
        durationMs: Math.round(clock() - started), code: result?.code ?? result?.errCode ?? null,
        error: message ?? null, retryAfter: response?.retryAfter,
      }, context);
    }
  }

  async #play(run) {
    const signal = run.controller.signal;
    let failures = 0;
    while (!signal.aborted) {
      let operation = 'arena';
      try {
        await this.#slot(signal);
        const sentAt = clock();
        const arena = readArena(await this.#request(run, '/api/arena'));
        const receivedAt = clock();
        const seconds = arena.nextTurnIn;
        const deadline = Number.isFinite(seconds) && seconds > 0
          ? receivedAt + seconds * 1000 - Math.min((receivedAt - sentAt) / 2, 250)
          : null;
        const old = this.#state.arena;
        const newMap = !old || old.roundId !== arena.roundId || arena.turnNo < old.turnNo;
        const fresh = newMap || arena.turnNo !== old.turnNo;
        this.#state.arena = arena;
        if (fresh) {
          // Allow the next scheduled poll a request slot. Repeated copies of
          // the same frozen turn do not extend the lifetime of keyboard input.
          run.stepExpiresAt = (deadline ?? receivedAt + 1500) + requestSpacing;
          this.#state.previousMice = !newMap && arena.turnNo === old.turnNo + 1 ?
            old.mice.map(({id, position, hp}) => ({id, position, hp})) : [];
          if (newMap) {
            const saved = this.#resumeMap;
            const checkpoint = !old && saved?.environment === run.environment && saved.roundId === arena.roundId &&
              arena.turnNo >= saved.turnNo ? saved : null;
            run.planner = this.#createPlanner(checkpoint);
            this.#lastKnown = null;
            if (checkpoint) {
              const restored = { ...checkpoint.known, exit: checkpoint.known.confirmedExit };
              this.#lastKnown = { ...restored, rings: estimateRings(restored) };
              this.#record(run, 'map.restore', { fromTurn: checkpoint.turnNo, known: checkpoint.known });
            }
            this.#resumeMap = null;
          } else this.#lastKnown = this.#state.plan?.known || this.#lastKnown;
          this.#state.roster = updateRoster(newMap ? [] : this.#state.roster, arena);
          this.#state.plan = null;
          if (old?.roundId === arena.roundId && arena.turnNo > old.turnNo + 1) {
            this.#record(run, 'turn.gap', { first: old.turnNo + 1, last: arena.turnNo - 1 });
          }
          // Store the API observation, including the outcome of the previous turn,
          // instead of the entire growing planner atlas.
          const observation = Object.fromEntries(listFields.map(field => [field, arena[field]]));
          if (Array.isArray(arena.exits)) observation.exits = arena.exits;
          if (Array.isArray(arena.spawns)) observation.spawns = arena.spawns;
          this.#record(run, 'arena', { nextTurnIn: seconds, ...observation });
        }
        if (run.recall) {
          const { group, sentTurn } = run.recall;
          if (group !== recallGroup(arena) || (sentTurn !== null && arena.turnNo !== sentTurn)) {
            if (sentTurn === null) {
              this.#record(run, 'recall.cancel', { reason: 'squadChanged' });
              this.#log('info', 'Состав отряда изменился. Запрос отзыва снят.');
            }
            run.recall = null;
            this.#state.recallPending = false;
          }
        }
        if (newMap) {
          if (old) {
            this.#state.pendingSteps = {};
            run.holds.clear();
            const clear = { waypoint: null, exit: null };
            if (this.#state.options.mouseOrders) clear.mouseOrders = {};
            this.updateOptions(clear);
          }
          this.#log('info', 'Начался раунд ' + arena.roundId + '.');
        }
        const active = new Set(livingMice(arena).map(m => m.id));
        if (fresh && this.#state.options.mouseOrders) {
          const orders = Object.entries(this.#state.options.mouseOrders);
          for (const [id] of orders) if (!active.has(id)) run.holds.forget(id);
          if (orders.some(([id]) => !active.has(id)))
            this.updateOptions({ mouseOrders: Object.fromEntries(orders.filter(([id]) => active.has(id))) });
        }
        const singleSteps = Object.create(null);
        for (const [id, step] of Object.entries(this.#state.pendingSteps)) {
          if (!active.has(id) || step.turnNo < arena.turnNo) {
            this.#record(run, 'manual.expired', { mouseId: id, targetTurn: step.turnNo });
            delete this.#state.pendingSteps[id];
          } else if (step.turnNo === arena.turnNo) singleSteps[id] = step.delta;
        }
        this.#state.phase = 'playing';
        const key = JSON.stringify([this.#state.environment, arena.roundId, arena.turnNo]);
        let missed = false;
        if (key !== this.#lastAttempt) {
          // Plan during the mandatory GET/POST gap. The next plan picks up operator edits.
          operation = 'plan';
          const held = run.holds.steps(arena, clock());
          const makePlan = directions => run.planner.plan(arena, {
            ...this.#state.options, manualSteps: { ...directions, ...singleSteps },
          });
          const plan = makePlan(held);
          const command = plan?.command;
          if (command?.roundId !== arena.roundId || command.turnNo !== arena.turnNo || !Array.isArray(command.mice)) {
            throw new Error('Планировщик вернул команду для другой арены или хода.');
          }
          this.#state.plan = run.recall ? captainRecall(arena, plan) : plan;
          const slotAvailable = deadline === null || this.#nextRequestAt < deadline;
          if (slotAvailable) await this.#slot(signal);
          // A release during the GET/POST gap changes endpoint reservations for the whole group.
          if (!run.recall && Object.keys(held).length) {
            const current = run.holds.steps(arena, clock());
            if (Object.keys(held).some(id => !singleSteps[id] && held[id] !== current[id]))
              this.#state.plan = makePlan(current);
          }
          // The captain can replace a plan with a recall during the rate limit gap.
          const { command: batch, decisions } = this.#state.plan;
          const activeBatch = hasAction(batch);
          missed = activeBatch && (!slotAvailable || (deadline !== null && clock() >= deadline));
          if (!missed) {
            operation = 'move';
            // A network timeout can occur after the jury has accepted the batch.
            // Mark the turn before sending and always read the arena again on failure.
            this.#lastAttempt = key;
            if (run.recall) {
              // requestRecall can arrive while waiting for the POST slot.
              // Consume it before sending, even if the acknowledgement gets lost.
              run.recall.sentTurn = arena.turnNo;
              this.#log('info', 'Отправлен отзыв по команде капитана.');
            }
            for (const id of Object.keys(singleSteps)) {
              if (this.#state.pendingSteps[id]?.turnNo === arena.turnNo) delete this.#state.pendingSteps[id];
            }
            this.#record(run, activeBatch ? 'move.send' : 'move.idle', { command: batch, decisions: decisions ?? [] });
            if (activeBatch) {
              await this.#request(run, '/api/move', batch);
              this.#state.movesSent++;
            }
            this.#state.lastError = null;
          }
        }
        if (missed && fresh) {
          this.#state.missedDeadlines++;
          this.#record(run, 'turn.missed', { reason: 'deadline', nextTurnIn: seconds });
          this.#log('warn', 'Окно текущего хода истекло до отправки команды.');
        }
        const job = this.#info;
        if (job?.run === run && !missed && deadline !== null && deadline - Math.max(clock(), this.#nextRequestAt) > requestSpacing + 100) {
          await this.#readInfo(job, deadline);
        }
        failures = 0;
        const untilNext = deadline === null ? 0 : deadline - clock() + 20;
        if (untilNext > 0) await delay(Math.ceil(untilNext), undefined, { signal });
      } catch (err) {
        if (signal.aborted) return;
        const message = errorText(err, run.token);
        this.#state.lastError = message;
        this.#record(run, 'error', { operation, message });
        this.#log('error', message);
        if ([401, 403].includes(err.status) || (err.status === 400 && /token|токен/i.test(message))) {
          this.#end('error');
          return;
        }
        this.#state.phase = 'retrying';
        run.holds.clear();
        // A stale move requires a fresh arena immediately. The limiter still applies.
        const stale = operation === 'move' && err.status === 400;
        const backoff = stale ? 0 : Math.min(12000, 500 * 2 ** Math.min(failures++, 5));
        if (backoff) await delay(backoff, undefined, { signal }).catch(() => {});
      }
    }
  }
}
