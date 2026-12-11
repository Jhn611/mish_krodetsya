import { createSimulation } from '../game/simulator.mjs';
import { createPlanner } from '../game/strategy.mjs';
import { esc, hydrate, icon, spriteSvg } from './art.mjs';
import { createMap } from './map.mjs';
import { setupLab } from './lab.mjs';

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const num = (n) => (n == null ? '—' : n.toLocaleString('ru-RU'));
const modes = {
  balanced: ['Баланс', 'Разведка, сбор и сдача монет'],
  cautious: ['Осторожная', 'Меньше риска для мышей с грузом'],
  evacuate: ['Эвакуация', 'Направить отряд к выходу'],
};
const roleNames = {
  explore: 'Разведка',
  collect: 'Сбор',
  evacuate: 'Эвакуация',
  heal: 'Лечение',
  attack: 'Атака',
  rally: 'Метка',
  wait: 'Ожидание',
  recall: 'Отзыв',
};
const phaseNames = {
  stopped: 'Отключено',
  connecting: 'Подключение',
  playing: 'В игре',
  retrying: 'Повтор запроса',
  error: 'Ошибка',
};
const local = { seed: 42, limit: 900, mode: 'balanced', waypoint: null, speed: 1, centerKnown: true };
let sim,
  planner,
  world,
  localArena,
  localPlan,
  live = {},
  source = 'live',
  tab = 'arena';
let playing = false,
  timer = null,
  full = true,
  marking = false,
  selected = null,
  slots = [],
  slotGeneration = '',
  busy = false,
  liveRevision = 0;
let toastTimer,
  localAvailable = true,
  previousRound = null;
let diagnosticResource = null;
let localJournal;

function showJournalFile() {
  const file = source === 'live' ? live.logFile : localJournal?.file;
  const error = source === 'live' ? live.logError : localJournal?.error;
  const node = $('journal-file');
  node.hidden = !file && !error;
  node.textContent = [file, error].filter(Boolean).join(' · ');
}

async function flushLocalJournal(session) {
  if (session.sending || session.retryTimer) return;
  session.sending = true;
  while (session.records.length) {
    try {
      const result = await api('simulation-log', session.records[0], { signal: AbortSignal.timeout(8000), keepalive: true });
      session.file = result.file;
      session.error = null;
      session.records.shift();
    } catch (error) {
      session.error = 'Запись ожидает повтора: ' + error.message;
      session.retryTimer = setTimeout(() => {
        session.retryTimer = null;
        void flushLocalJournal(session);
      }, 3000);
      break;
    }
    if (session === localJournal) showJournalFile();
  }
  session.sending = false;
  if (session === localJournal) showJournalFile();
}

function queueLocalRecord(fields) {
  localJournal.records.push({ sessionId: localJournal.id, ...fields });
  void flushLocalJournal(localJournal);
}

function feedback(message) {
  $('toast').hidden = false;
  $('toast').textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $('toast').hidden = true;
  }, 4500);
}
function buttonLabel(node, name, label) {
  node.innerHTML = icon(name) + '<span>' + esc(label) + '</span>';
}
function linkTab(page, updateHash = true) {
  tab = ['arena', 'lab', 'live'].includes(page) ? page : 'arena';
  for (const key of ['arena', 'lab', 'live']) $(key + '-page').hidden = key !== tab;
  document.querySelectorAll('[data-tab]').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-current', on ? 'page' : 'false');
  });
  if (updateHash && location.hash !== '#' + tab) history.pushState(null, '', '#' + tab);
  if (tab === 'arena') render();
}
function planLocal() {
  localPlan = sim.done
    ? { ...localPlan, decisions: [], command: null }
    : planner.plan(localArena, {
        mode: local.mode,
        waypoint: local.waypoint,
        exit: local.centerKnown ? world.center : null,
        turnLimit: local.limit,
      });
}
function reset(seed) {
  pause();
  if (localJournal?.started && !sim.done) queueLocalRecord({ kind: 'end' });
  localJournal = { id: crypto.randomUUID(), records: [], sending: false, started: false, file: null, error: null };
  local.seed = seed;
  local.waypoint = null;
  sim = createSimulation({ seed, maxTurns: local.limit });
  planner = createPlanner();
  world = sim.inspect();
  localArena = sim.arena();
  planLocal();
  full = true;
  selected = null;
  marking = false;
  slots = [];
  slotGeneration = '';
  map.fit();
  render();
}
function pause() {
  playing = false;
  clearTimeout(timer);
  timer = null;
}
function step(command = localPlan?.command) {
  if (sim.done || source !== 'local') return;
  const { roundId, turnNo } = localArena;
  const previousEvent = world.events.at(-1);
  const fromPlanner = command === localPlan.command;
  const decisions = fromPlanner ? localPlan.decisions : [];
  localArena = sim.step(command);
  world = sim.inspect();
  const firstEvent = localJournal.started ? world.events.indexOf(previousEvent) + 1 : 0;
  localJournal.started = true;
  queueLocalRecord({
    kind: 'turn', roundId, turnNo, playedAt: new Date().toISOString(), seed: local.seed,
    maxTurns: local.limit, centerKnown: local.centerKnown, mode: local.mode, waypoint: local.waypoint,
    actor: fromPlanner ? 'autopilot' : 'captain', command, decisions,
    moves: localArena.moves, trapEvents: localArena.trapEvents, events: world.events.slice(firstEvent),
    mice: localArena.mice, stats: world.stats, done: sim.done,
  });
  planLocal();
  if (sim.done) {
    pause();
    feedback('Раунд завершён. Итог: ' + num(world.stats.score) + ' очк.');
  }
  render();
}
function tick() {
  if (!playing) return;
  try {
    step();
    if (playing) timer = setTimeout(tick, 1500 / local.speed);
  } catch (error) {
    pause();
    feedback(error.message);
    render();
  }
}
function play() {
  if (playing) {
    pause();
    render();
    return;
  }
  if (sim.done) reset(local.seed);
  playing = true;
  tick();
}

async function api(path, body, options = {}) {
  const response = await fetch('/control/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    ...options,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Ошибка локального сервера');
  return data;
}
function liveOptions() {
  const x = $('exit-x').value.trim(),
    y = $('exit-y').value.trim(),
    limit = +$('live-limit').value;
  if (Boolean(x) !== Boolean(y)) throw new Error('Для выхода нужны обе координаты.');
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error('Укажите положительный номер последнего хода.');
  return {
    mode: live.options?.mode || local.mode,
    waypoint: live.options?.waypoint ?? null,
    exit: x ? [Number(x), Number(y)] : null,
    turnLimit: limit,
  };
}
function updateLiveForms() {
  const opt = live.options || {};
  $('exit-x').value = opt.exit?.[0] ?? '';
  $('exit-y').value = opt.exit?.[1] ?? '';
  $('live-limit').value = opt.turnLimit ?? 900;
  if (live.environment) $('live-env').value = live.environment;
}
function gotLive(state) {
  const firstState = !live.phase;
  const started = state.running && !live.running;
  const newRound = state.arena?.roundId && previousRound && state.arena.roundId !== previousRound;
  if (state.arena) previousRound = state.arena.roundId;
  live = state;
  if (started) {
    pause();
    source = 'live';
    slots = [];
    selected = null;
    slotGeneration = '';
    marking = false;
    map.fit();
    updateLiveForms();
  }
  if (firstState && !started) updateLiveForms();
  if (newRound) {
    updateLiveForms();
    slots = [];
    selected = null;
    marking = false;
    map.fit();
  }
  renderLive();
  if (tab === 'arena' && source === 'live') render();
}
async function sync() {
  if (busy) return;
  const seq = liveRevision;
  try {
    const s = await api('state');
    if (seq !== liveRevision || busy) return;
    localAvailable = true;
    gotLive(s);
  } catch {
    localAvailable = false;
    renderLive();
    if (source === 'live') render();
  }
}
async function editLive(action) {
  if (busy) return;
  busy = true;
  liveRevision++;
  try {
    await action();
  } catch (error) {
    feedback(error.message);
  } finally {
    busy = false;
    renderLive();
    render();
  }
}
function updateOption(part) {
  marking = false;
  if (source === 'live') {
    if (live.running) void editLive(async () => gotLive(await api('options', { ...live.options, ...part })));
    return;
  }
  Object.assign(local, part);
  planLocal();
  render();
}
function current() {
  if (source === 'live') {
    const arena = live.arena || {};
    return {
      arena,
      plan: live.plan,
      opts: live.options || {},
      stats: {},
      events: live.log || [],
      isLive: true,
    };
  }
  return {
    arena: localArena,
    plan: localPlan,
    opts: local,
    stats: world.stats,
    events: world.events,
    isLive: false,
  };
}
function renderMetrics(s, mice) {
  const stats = [
    ['Очки команды', s.score, 'trophy', '#ffca65', '#332d22', ''],
    ['Мыши в строю', mice?.length, 'mouse', '#77dfc1', '#22312d', ' / 10'],
    ['Сдано монет', s.banked, 'coins', '#b49afb', '#2c2838', ''],
    ['Потери отряда', s.lost, 'loss', '#f08891', '#34272c', ''],
  ];
  $('metrics').innerHTML = stats
    .map(
      ([label, value, pic, color, bg, suffix]) =>
        `<div class="metric"><div><div class="metric-name">${label}</div><div class="metric-num">${num(value)}<small>${suffix}</small></div></div><div class="metric-icon" style="--tone:${color};--tone-bg:${bg}">${spriteSvg(pic)}</div></div>`,
    )
    .join('');
}
function renderSquad(arena, plan) {
  if (!arena.roundId) {
    $('squad-count').textContent = '—';
    $('squad').replaceChildren();
    $('mouse-detail').textContent = 'Ожидание данных арены.';
    return;
  }
  const mice = arena.mice || [];
  const generation = source + '|' + (arena.roundId || '');
  if (
    generation !== slotGeneration ||
    (mice.length && slots.length && !mice.some((m) => slots.includes(m.id)))
  )
    slots = [];
  slotGeneration = generation;
  for (const m of mice)
    if (!slots.includes(m.id)) {
      const replace = slots.findIndex((id) => !mice.some((v) => v.id === id));
      if (slots.length >= 10 && replace >= 0) slots[replace] = m.id;
      else slots.push(m.id);
    }
  if (!selected || !slots.includes(selected)) selected = mice[0]?.id;
  $('squad-count').textContent = mice.length + ' / 10';
  $('squad').innerHTML = Array.from({ length: 10 }, (_, index) => {
    const id = slots[index],
      m = mice.find((u) => u.id === id),
      label = 'Мышь ' + pad(index + 1) + (m ? ' · ' + m.hp + ' HP' : ' · вне арены');
    return `<button ${id ? '' : 'disabled'} class="unit ${m ? '' : 'dead'} ${id && id === selected ? 'selected' : ''}" aria-pressed="${Boolean(id && id === selected)}" title="${esc(label)}" aria-label="${esc(label)}" data-slot="${index}">${spriteSvg('mouse')}<small>${pad(index + 1)}</small></button>`;
  }).join('');
  const m = mice.find((u) => u.id === selected),
    d = plan?.decisions?.find((v) => v.id === selected);
  $('mouse-detail').innerHTML = m
    ? `<strong>Мышь ${pad(slots.indexOf(m.id) + 1)}</strong> · ${esc(m.hp ?? '—')} HP · ${num(m.pocket?.coins ?? 0)} мон. · ${num(m.pocket?.cheese ?? 0)} сыр.<br><span>${esc(d ? (roleNames[d.role] || d.role) + ' · ' + d.reason : 'Ожидает решения')}</span>`
    : selected
      ? 'Мышь покинула арену.'
      : 'Ожидание появления отряда.';
}
function render() {
  const { arena, plan, opts, stats, events, isLive } = current();
  const active = isLive ? live.running : playing;
  const snapshot = isLive && arena.roundId && !live.running;
  document.body.classList.toggle('live-mode', isLive);
  $('env-badge').innerHTML =
    '<b></b>' + (!isLive ? 'Тренажёр' : live.environment === 'prod' ? 'Турнирный сервер' :
      live.environment === 'test' ? 'Тестовый сервер' : 'Арена жюри');
  $('round-sub').innerHTML = isLive
    ? `${snapshot ? 'Последний полученный ход' : 'Сервер жюри'} <span class="sep">/</span> ${esc(arena.roundId || 'Ожидание арены')} <span class="sep">/</span> <a href="https://gamethon.datsteam.dev/datsescape/stats" target="_blank" rel="noopener">Турнирная статистика ↗</a>`
    : `Локальная симуляция <span class="sep">/</span> Карта <span class="mono">#${String(local.seed).padStart(4, '0')}</span><span class="sep">/</span>${local.centerKnown ? 'Выход задан' : 'Поиск выхода'}`;
  $('step').hidden = isLive;
  $('step').disabled = !isLive && sim.done;
  buttonLabel(
    $('play'),
    isLive ? 'plug' : playing ? 'pause' : sim.done ? 'reset' : 'play',
    isLive
      ? 'К подключению'
      : playing
        ? 'Пауза'
        : sim.done
          ? 'Ещё раз'
          : 'Запустить',
  );
  $('map-state').textContent = isLive
    ? !localAvailable
      ? 'НЕТ СВЯЗИ'
      : snapshot ? 'СНИМОК' : (phaseNames[live.phase] || 'Ожидание').toUpperCase()
    : playing
      ? 'В ИГРЕ'
      : sim.done
        ? 'ЗАВЕРШЕНО'
        : 'ПАУЗА';
  $('map-size').textContent = isLive ? 'ОБЗОР ОТРЯДА' : world.width + ' × ' + world.height;
  $('pilot-badge').textContent = active ? 'АКТИВЕН' : isLive ? live.phase ? 'ОСТАНОВЛЕН' : '—' : sim.done ? 'ФИНИШ' : 'ГОТОВ';
  $('pilot-badge').classList.toggle('on', Boolean(active));
  $('map-view').disabled = isLive;
  $('map-view').querySelector('span').textContent = !isLive && full ? 'Вся карта' : 'Обзор отряда';
  $('turn-counter').textContent = isLive ? num(arena.turnNo) : num(arena.turnNo) + ' / ' + num(local.limit);
  $('turn-progress').parentElement.hidden = isLive;
  if (!isLive) $('turn-progress').style.width = 100 * Math.min(1, arena.turnNo / local.limit) + '%';
  renderMetrics(stats, arena.roundId ? arena.mice || [] : null);
  for (const b of $('modes').children) {
    b.classList.toggle('selected', b.dataset.mode === (opts.mode || 'balanced'));
    b.setAttribute('aria-pressed', b.classList.contains('selected'));
    b.disabled = isLive && !live.running;
  }
  for (const b of $('speeds').children) {
    b.classList.toggle('selected', Number(b.dataset.speed) === local.speed);
    b.setAttribute('aria-pressed', b.classList.contains('selected'));
  }
  $('waypoint').disabled = isLive && !live.running;
  $('waypoint').classList.toggle('active', marking || Boolean(opts.waypoint));
  $('waypoint').querySelector('span').textContent = opts.waypoint
    ? 'Снять отметку ' + opts.waypoint.join(', ')
    : marking
      ? 'Отменить выбор цели'
      : 'Указать цель на карте';
  $('operator-hint').textContent = marking ? 'Выберите проходимую клетку для разведчика.' : '';
  renderSquad(arena, plan);
  const remaining = (arena.mice || []).length;
  $('recall-row').hidden = remaining < 1 || remaining > 3 || (isLive ? !live.running : sim.done);
  $('recall').disabled = isLive && live.recallPending;
  $('log-count').textContent = events.length ? 'Записей: ' + events.length : '';
  showJournalFile();
  $('events').innerHTML =
    events
      .slice(-18)
      .reverse()
      .map(
        (e) =>
          `<div class="event ${e.type === 'warn' || e.type === 'error' ? 'warn' : ''}"><time>${(e.turn ?? e.turnNo) == null ? 'API' : 'ХОД ' + String(e.turn ?? e.turnNo).padStart(3, '0')}</time><span>${esc(e.message)}</span></div>`,
      )
      .join('') || '<div class="event">Ожидание событий раунда.</div>';
  map.render({
    world: isLive ? null : world,
    arena,
    known: plan?.known,
    full: full && !isLive,
    plan,
    waypoint: opts.waypoint,
    selected,
  });
}
function renderLive() {
  $('live-phase').textContent = (phaseNames[live.phase] || 'Отключено').toUpperCase();
  $('live-phase').classList.toggle('on', Boolean(live.running));
  $('token').disabled = Boolean(live.running);
  $('token').required = !live.hasDefaultToken;
  $('token').placeholder = live.hasDefaultToken ? 'Уже настроен. Введите для замены' : 'X-Auth-Token';
  $('live-env').disabled = Boolean(live.running);
  $('live-start').hidden = Boolean(live.running);
  $('live-stop').hidden = !live.running;
  $('live-save').hidden = !live.running;
  $('live-info').innerHTML =
    `<dl class="stats-dl"><dt>Локальный сервер</dt><dd>${localAvailable ? 'Доступен' : 'Нет связи'}</dd><dt>Фаза</dt><dd>${esc(phaseNames[live.phase] || 'Отключено')}</dd><dt>Запросы к жюри</dt><dd>${num(live.requests ?? 0)}</dd><dt>Принято пакетов</dt><dd>${num(live.movesSent ?? 0)}</dd><dt>Пропущено окон хода</dt><dd>${num(live.missedDeadlines ?? 0)}</dd></dl>${live.lastError ? '<p class="negative">' + esc(live.lastError) + '</p>' : ''}`;
}
const map = createMap(
  $('map'),
  (pos, tile) => {
    if (marking) {
      if (!tile || tile === '#') {
        feedback('Выберите известную проходимую клетку.');
        return;
      }
      updateOption({ waypoint: pos });
      return;
    }
    const m = current().arena.mice?.find((m) => m.position[0] === pos[0] && m.position[1] === pos[1]);
    if (m) {
      selected = m.id;
      render();
    }
  },
  (x, y) => {
    $('coords').textContent = 'X ' + x + '   Y ' + y;
  },
  (z) => {
    $('zoom-fit').textContent = Number(z.toFixed(1)) + '×';
  },
);

hydrate();
function openTraining(settings) {
  if (live.running) {
    feedback('Для разбора в арене сначала остановите сетевой автопилот.');
    return;
  }
  source = 'local';
  local.mode = settings.mode;
  local.limit = settings.turns;
  local.centerKnown = settings.centerKnown;
  $('seed').value = settings.seed;
  $('sim-limit').value = settings.turns;
  $('sim-center').checked = settings.centerKnown;
  reset(settings.seed);
  linkTab('arena');
}
setupLab(openTraining);
$('open-training').onclick = () => openTraining({
  mode: local.mode, turns: local.limit, centerKnown: local.centerKnown, seed: local.seed,
});
$('show-official').onclick = () => {
  pause();
  source = 'live';
  marking = false;
  map.fit();
  render();
};
$('modes').innerHTML = Object.entries(modes)
  .map(
    ([key, [name, sub]]) =>
      `<button class="mode" data-mode="${key}"><i>${icon(key)}</i><div><strong>${name}</strong><small>${sub}</small></div><span class="radio"></span></button>`,
  )
  .join('');
$('speeds').innerHTML = [1, 2, 4, 8].map((n) => `<button data-speed="${n}">${n}×</button>`).join('');
$('modes').onclick = (e) => {
  const b = e.target.closest('[data-mode]');
  if (b) updateOption({ mode: b.dataset.mode });
};
$('speeds').onclick = (e) => {
  const b = e.target.closest('[data-speed]');
  if (b) {
    local.speed = Number(b.dataset.speed);
    render();
  }
};
$('squad').onclick = (e) => {
  const b = e.target.closest('[data-slot]');
  if (b) {
    selected = slots[Number(b.dataset.slot)];
    render();
  }
};
$('waypoint').onclick = () => {
  if (current().opts.waypoint) updateOption({ waypoint: null });
  else {
    marking = !marking;
    render();
  }
};
$('seed-form').onsubmit = (e) => {
  e.preventDefault();
  local.limit = Number($('sim-limit').value);
  local.centerKnown = $('sim-center').checked;
  reset(Number($('seed').value));
};
$('recall').onclick = () => {
  const { arena, isLive } = current(),
    mice = arena.mice || [];
  if (!mice.length || mice.length > 3) return;
  const cargo = mice.reduce((s, m) => s + (m.pocket?.coins || 0), 0);
  if (
    !confirm(
      `Отозвать мышей: ${mice.length}? Будут потеряны монеты (${cargo}) и начислен штраф за потери похода.`,
    )
  )
    return;
  if (isLive) {
    void editLive(async () => {
      gotLive(await api('recall', {}));
      feedback('Отзыв запрошен на ближайший доступный ход.');
    });
    return;
  }
  step({ roundId: arena.roundId, turnNo: arena.turnNo, recall: true, mice: [] });
};
$('play').onclick = () => {
  if (source === 'local') {
    play();
    return;
  }
  linkTab('live');
};
$('step').onclick = () => {
  pause();
  step();
};
$('map-view').onclick = () => {
  full = !full;
  render();
};
$('expand').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.querySelector('.map-panel').requestFullscreen();
  } catch {
    feedback('Браузер отклонил полноэкранный режим.');
  }
};
$('zoom-in').onclick = () => map.change(1);
$('zoom-out').onclick = () => map.change(-1);
$('zoom-fit').onclick = () => map.fit();
document.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => linkTab(b.dataset.tab)));
window.addEventListener('hashchange', () => linkTab(location.hash.slice(1), false));
$('help').onclick = () => $('guide').showModal();
$('close-guide').onclick = () => $('guide').close();
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && marking) {
    marking = false;
    render();
  }
});
$('live-form').onsubmit = (e) => {
  e.preventDefault();
  void editLive(async () => {
    const options = liveOptions();
    options.waypoint = null;
    options.mode = local.mode;
    const s = await api('start', { environment: $('live-env').value, token: $('token').value, options });
    $('token').value = '';
    gotLive(s);
    linkTab('arena');
  });
};
$('live-stop').onclick = () =>
  void editLive(async () => {
    gotLive(await api('stop', {}));
    feedback('Автопилот остановлен.');
  });
$('live-save').onclick = () =>
  void editLive(async () => {
    gotLive(await api('options', liveOptions()));
    feedback('Настройки приняты.');
  });
for (const resource of ['rounds', 'logs'])
  $('api-' + resource).onclick = async () => {
    if (diagnosticResource) return;
    if (!live.running && !live.hasDefaultToken && !$('token').value.trim()) {
      feedback('Введите токен команды.');
      $('token').focus();
      return;
    }
    diagnosticResource = resource;
    $('api-output').textContent = 'Ожидание ответа…';
    try {
      const response = await api('info', {
        resource,
        environment: $('live-env').value,
        token: live.running ? undefined : $('token').value,
      });
      const rows =
        resource === 'logs'
          ? (Array.isArray(response) ? response : []).slice(-40).map((r) => [r.time, r.message])
          : (response.rounds || [])
              .filter((r) => r.status !== 'finished')
              .slice(0, 25)
              .map((r) => [r.name, r.status + ' · ' + new Date(r.startAt).toLocaleString('ru-RU')]);
      $('api-output').replaceChildren(
        ...rows.map(([a, b]) => {
          const p = document.createElement('p');
          p.textContent = a + ' · ' + b;
          return p;
        }),
      );
      if (!rows.length)
        $('api-output').textContent =
          resource === 'logs' ? 'Журнал пока пуст.' : 'В расписании нет активных или предстоящих раундов.';
    } catch (error) {
      $('api-output').textContent = error.message;
    } finally {
      diagnosticResource = null;
    }
  };
linkTab(location.hash.slice(1), false);
renderLive();
void sync();
setInterval(() => void sync(), 1200);
