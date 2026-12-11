import { esc, hydrate, icon, spriteSvg } from './art.mjs';
import { createMap } from './map.mjs';
import { unitOutcome } from './unit-feedback.mjs';
import { bindManualInput, createManualInput } from './manual-input.mjs';

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const num = (n) => (n == null ? '—' : n.toLocaleString('ru-RU'));
const modes = {
  balanced: ['Баланс', 'Разведывает, собирает груз и атакует, когда может добить соперника.'],
  cautious: ['Осторожная', 'Берегает носителей, раньше возвращает груз и избегает атак по своей инициативе.'],
  evacuate: ['Эвакуация', 'При приказе «Автопилот» ищет выход даже с пустым карманом.'],
};
const commands = {
  auto: ['Автопилот', 'Мыши выбирают задачу по своему профилю.'],
  coins: ['Искать монеты', 'Найти монету, закончить ход на ней и доставить груз'],
  escape: ['Побег', 'Искать выход при любом профиле. «Автопилот» вернёт обычное поведение.'],
  split: ['Разделиться', 'Развести разведчиков по разным участкам карты'],
  fight: ['Сражаться', 'Искать подходящую цель для атаки'],
  explore: ['Исследовать', 'Открывать новые проходы'],
  gather: ['Собраться', 'Собрать мышей рядом и удерживать группу'],
};
const directionNames = { up:'вверх', right:'вправо', down:'вниз', left:'влево' };
const statusNames = { absent:'Покинула арену', dead:'Погибла', recalled:'Отозвана', evacuated:'Эвакуирована' };
const roleNames = {
  explore: 'Разведка',
  collect: 'Сбор',
  evacuate: 'Эвакуация',
  heal: 'Лечение',
  attack: 'Атака',
  rally: 'Метка',
  wait: 'Ожидание',
  recall: 'Отзыв',
  depart: 'Выход со спавна',
  regroup: 'К проходу отряда',
  escort: 'Сопровождение', formation: 'Строй', gather: 'Сбор отряда', manual: 'Ручное управление',
  split: 'Рассредоточение', fight: 'Сближение для атаки', defend: 'Защита',
};
const phaseNames = {
  stopped: 'Отключено',
  connecting: 'Подключение',
  playing: 'В игре',
  retrying: 'Повтор запроса',
  error: 'Ошибка',
};
let live = {};
let draft = { mode: 'balanced', command: 'auto', escort: false, formation: false };
let marking = null, selected = null;
let busy = false, polling = false, liveRevision = 0;
let toastTimer, previousRound = null, diagnosticResource = null;
let localAvailable = false;
const manualInput = createManualInput({
  context() {
    if (busy || !localAvailable || !live.running || live.phase !== 'playing' || !selected ||
        !live.options?.mouseOrders?.[selected]?.manual || !live.arena?.mice?.some(m => m.id === selected && m.hp !== 0)) return null;
    return {...mouseContext(selected), environment:live.environment, session:live.logFile};
  },
  post(path, body, keepalive = false) {
    return api(path, body, keepalive ? {keepalive: true} : {signal: AbortSignal.timeout(1400)});
  },
  accepted(state, step) {
    const pending = state.pendingSteps?.[step.mouseId];
    if (state.arena?.roundId === step.roundId && pending?.turnNo >= live.arena.turnNo) {
      live.pendingSteps = {...live.pendingSteps, [step.mouseId]: pending};
      renderManualStatus();
    }
  },
  changed: renderManualStatus,
  failed: error => feedback(error.message),
});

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
async function api(path, body, fetchOptions = {}) {
  const response = await fetch('/control/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    ...fetchOptions,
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
    ...draft,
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
  const round = state.arena?.roundId;
  const newRound = round && previousRound && round !== previousRound;
  if (started || newRound || state.arena?.turnNo < live.arena?.turnNo) manualInput.cancel();
  if (round) previousRound = round;
  live = state;
  manualInput.check();
  if (firstState || started || newRound) updateLiveForms();
  if (firstState && !state.running) $('exit-x').value = $('exit-y').value = '';
  if (firstState || state.running) {
    for (const key of Object.keys(draft)) if (state.options?.[key] !== undefined) draft[key] = state.options[key];
  }
  if (started || newRound) {
    marking = false;
    selected = null;
    map.reset();
  }
  if (!live.running) marking = false;
  render();
}
async function sync() {
  if (busy || polling) return;
  const revision = liveRevision;
  polling = true;
  try {
    const state = await api('state');
    if (revision !== liveRevision) return;
    localAvailable = true;
    gotLive(state);
  } catch {
    if (revision === liveRevision) {
      localAvailable = false;
      manualInput.cancel();
      render();
    }
  } finally {
    polling = false;
  }
}
async function editLive(action) {
  if (busy) return;
  busy = true;
  liveRevision++;
  render();
  try {
    await action();
  } catch (error) {
    feedback(error.message);
  } finally {
    busy = false;
    render();
  }
}
function updateOption(part) {
  if (Object.hasOwn(part, 'waypoint')) marking = null;
  if (live.running) void editLive(async () => gotLive(await api('options', part)));
  else { Object.assign(draft, part); render(); }
}
function mouseContext(id) {
  return { mouseId: id, roundId: live.arena?.roundId, turnNo: live.arena?.turnNo };
}
function updateMouse(part) {
  if (!live.running || !selected) return;
  const context = mouseContext(selected);
  if (Object.hasOwn(part, 'waypoint')) marking = null;
  void editLive(async () => gotLive(await api('mouse', { ...context, ...part })));
}
function renderMetrics(arena) {
  const mice = arena?.mice;
  const coins = mice?.reduce((sum, m) => sum + (m.pocket?.coins || 0), 0);
  const stats = [
    ['Мыши в строю', mice?.length, 'mouse', '#77dfc1', '#22312d', 'Текущий состав по данным арены'],
    ['Монеты в карманах', coins, 'coins', '#ffca65', '#332d22', 'Монеты, которые сейчас несут мыши отряда'],
    ['Мешки в поле зрения', arena?.bags?.length, 'bag', '#b49afb', '#2c2838', 'Содержимое мешка становится известно при подборе'],
    ['За выход всего отряда', mice && mice.length + 15 * coins, 'trophy', '#77dfc1', '#22312d',
      'Возможное начисление, если все нынешние мыши выйдут с этим грузом. До штрафов.'],
  ];
  $('metrics').innerHTML = stats
    .map(
      ([label, value, pic, color, bg, hint]) =>
        `<div class="metric" title="${esc(hint)}"><div><div class="metric-name">${label}</div><div class="metric-num">${num(value)}</div></div><div class="metric-icon" style="--tone:${color};--tone-bg:${bg}">${spriteSvg(pic)}</div></div>`,
    )
    .join('');
}
function chooseMouse(id, focus = false) {
  if (id !== selected) manualInput.cancel();
  if (id !== selected && marking?.scope === 'mouse') marking = null;
  selected = id;
  render();
  if (focus && map.focus(id)) $('map-stage').scrollIntoView({ block: 'nearest' });
}
function renderSquad(arena, plan) {
  const mice = new Map((arena.mice || []).map(m => [m.id, m]));
  const roster = live.roster || [...mice.keys()].map(id => ({ id, status: 'active' }));
  if (!roster.some(r => r.id === selected)) selected = mice.keys().next().value || null;
  const decisions = new Map((plan?.decisions || []).map(d => [d.id, d]));
  const orders = new Map((plan?.command?.mice || []).map(o => [o.id, o]));
  const numbers = new Map(roster.map((r, i) => [r.id, pad(i + 1)]));
  const results = new Map((arena.moves || []).map(m => [m.mouseId, m]));
  const previous = new Map((live.previousMice || []).map(m => [m.id, m]));
  const container = $('squad');
  const units = Array.from(container.children);
  if (roster.length !== units.length || roster.some((r, i) => units[i].dataset.id !== r.id)) {
    container.replaceChildren(...roster.map(({ id }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'roster-unit';
      button.dataset.id = id;
      button.innerHTML = '<strong></strong><small></small><span class="unit-action"></span><span class="unit-reason"></span><span class="unit-outcome"></span><span class="unit-waypoint unit-reason" hidden></span>';
      return button;
    }));
  }
  roster.forEach(({ id, status }, i) => {
    const mouse = mice.get(id), decision = decisions.get(id), result = results.get(id);
    const button = container.children[i];
    button.classList.toggle('selected', id === selected);
    button.classList.toggle('departed', !mouse);
    button.setAttribute('aria-pressed', String(id === selected));
    button.children[0].textContent = 'Мышь ' + pad(i + 1);
    button.children[1].textContent = mouse ? (mouse.hp ?? '—') + ' HP · ' + (mouse.pocket?.coins || 0) + ' мон.' : '';
    const order = orders.get(id);
    let role = decision && (roleNames[decision.role] || decision.role);
    if (order && !plan.command.recall && !order.path?.length && !order.heal && !order.target && !order.equip?.length) {
      if (order.facing) role = 'Разворот';
      else if (decision?.role !== 'manual') role = 'Ожидание';
    }
    button.children[2].textContent = mouse ? (role ? 'План · ' + role : 'Ожидает решения') : statusNames[status] || 'Покинула арену';
    const reason = decision?.reason || '';
    button.children[3].textContent = mouse ? reason.replace(/мыш(?:и|ью) (\S+)/gu,
      (phrase, id) => numbers.has(id) ? phrase.replace(id, '№' + numbers.get(id)) : phrase) : '';
    const outcome = unitOutcome(mouse, previous.get(id), result);
    button.children[4].textContent = outcome ? 'Итог · ' + outcome : '';
    button.children[4].classList.toggle('negative', Boolean(result?.reason || mouse?.hp < previous.get(id)?.hp));
    const marker = decision?.waypoint;
    button.children[5].hidden = !mouse || !marker;
    if (mouse && marker) {
      const label = marker.scope === 'mouse' ? 'Личная точка' : 'Точка отряда';
      const states = { approaching:'в пути', waiting:'ждёт доступа', blocked:'проход закрыт',
        paused:'движение отложено', reached:'достигнута' };
      button.children[5].textContent = label + ' (' + marker.position.join(', ') + ') · ' + (states[marker.status] || marker.status);
    }
    button.title = mouse ? 'Двойной щелчок — показать на карте' : 'Состояние по последнему ответу арены';
  });
  $('squad-count').textContent = roster.length ? mice.size + ' из ' + roster.length + ' в строю' : '—';
  $('roster-note').textContent = roster.length ? 'Состав этого похода по данным жюри. Двойной щелчок приближает мышь.' : 'Ожидание состава от сервера жюри.';
  const m = mice.get(selected), order = live.options?.mouseOrders?.[selected] || {};
  const entry = roster.find(r => r.id === selected);
  $('personal-heading').textContent = entry ? 'Управление · Мышь ' + pad(roster.indexOf(entry) + 1) : 'Выбранная мышь';
  $('unit-focus').disabled = !m;
  $('mouse-detail').textContent = m ? [
    m.hp + ' HP', (m.pocket?.coins || 0) + ' мон.', (m.pocket?.cheese || 0) + ' сыр.',
    ...Object.entries({ boots:'сапоги', belt:'пояс', armor:'броня', cap:'кепка' }).filter(([key]) => m.equipment?.[key]).map(([,name]) => name),
    '(' + m.position.join(', ') + ')',
  ].join(' · ') : entry ? statusNames[entry.status] : 'Выберите мышь в списке.';
  $('personal-control').hidden = !m;
  $('unit-mode').value = order.mode || '';
  $('unit-command').value = order.command || '';
  $('unit-manual').checked = Boolean(order.manual);
  $('manual-pad').hidden = !order.manual;
  const awaitingArena = !localAvailable || live.phase !== 'playing';
  renderManualStatus();
  for (const el of $('personal-control').querySelectorAll('button, input, select')) el.disabled = busy || !live.running || !m;
  if (awaitingArena) for (const button of $('manual-pad').querySelectorAll('button')) button.disabled = true;
  targetButton('unit-waypoint', 'Личная точка', 'mouse', order.waypoint);
}
function targetButton(id, label, scope, point) {
  const button = $(id);
  button.classList.toggle('active', marking?.scope === scope || Boolean(point));
  button.querySelector('span').textContent = marking?.scope === scope ? 'Отменить выбор' :
    point ? 'Снять · ' + label + ' (' + point.join(', ') + ')' : label;
}
function render() {
  const { arena = null, options, log = [], running, plan } = live;
  if (marking?.scope === 'mouse' && !arena?.mice?.some(m => m.id === marking.mouseId)) marking = null;
  const waypoint = options?.waypoint;
  const snapshot = arena?.roundId && !running;
  $('env-badge').innerHTML = '<b></b>' + (live.environment === 'prod' ? 'Турнирный сервер' :
    live.environment === 'test' ? 'Тестовый сервер' : 'Арена жюри');
  $('round-sub').innerHTML =
    `${snapshot ? 'Последний полученный ход' : 'Сервер жюри'} <span class="sep">/</span> ${esc(arena?.roundId || 'Ожидание арены')} <span class="sep">/</span> <a href="https://gamethon.datsteam.dev/datsescape/stats" target="_blank" rel="noopener">Турнирная статистика ↗</a>`;
  buttonLabel($('play'), running ? 'stop' : 'play', running ? 'Остановить автопилот' : 'Запустить автопилот');
  $('play').disabled = busy || !live.phase || (!localAvailable && !running);
  $('map-state').textContent = !localAvailable && live.phase ? 'НЕТ СВЯЗИ' :
    snapshot ? 'СНИМОК' : (phaseNames[live.phase] || 'Ожидание').toUpperCase();
  $('pilot-badge').textContent = running ? (!localAvailable ? 'ПУЛЬТ БЕЗ СВЯЗИ' : live.phase === 'retrying' ? 'ПОВТОР ЗАПРОСА' :
    live.phase === 'playing' ? 'АКТИВЕН' : 'ПОДКЛЮЧЕНИЕ') : live.phase ? 'ОСТАНОВЛЕН' : '—';
  $('pilot-badge').classList.toggle('on', Boolean(localAvailable && running && live.phase === 'playing'));
  $('turn-counter').textContent = num(arena?.turnNo);
  renderMetrics(arena);
  $('team-mode').value = draft.mode;
  $('team-mode').disabled = busy;
  $('profile-description').textContent = modes[draft.mode]?.[1] || '';
  for (const key of ['escort','formation']) {
    $('team-' + key).checked = draft[key];
    $('team-' + key).disabled = busy;
  }
  for (const b of $('commands').children) {
    const active = b.dataset.command === draft.command;
    b.setAttribute('aria-pressed', String(active));
    b.classList.toggle('selected', active);
    b.disabled = busy;
  }
  $('waypoint').disabled = !running || busy;
  targetButton('waypoint', 'Точка отряда', 'team', waypoint);
  $('operator-hint').textContent = commands[draft.command]?.[1] || '';
  $('target-entry').hidden = !marking;
  $('target-owner').textContent = marking?.scope === 'mouse' ? 'Личная цель' : 'Цель отряда';
  renderSquad(arena || {}, plan);
  const remaining = arena?.mice?.length || 0;
  $('recall-row').hidden = !running || remaining < 1 || remaining > 3;
  $('recall').disabled = busy || live.recallPending;
  $('log-count').textContent = log.length ? 'Записей: ' + log.length : '';
  const file = $('journal-file');
  file.hidden = !live.logFile && !live.logError;
  file.textContent = [live.logFile, live.logError].filter(Boolean).join(' · ');
  $('events').innerHTML =
    log
      .slice(-18)
      .reverse()
      .map(
        (e) =>
          `<div class="event ${e.type === 'warn' || e.type === 'error' ? 'warn' : ''}"><time>${(e.turn ?? e.turnNo) == null ? 'API' : 'ХОД ' + String(e.turn ?? e.turnNo).padStart(3, '0')}</time><span>${esc(e.message)}</span></div>`,
      )
      .join('') || '<div class="event">Ожидание событий раунда.</div>';
  const known = plan?.known || live.known, rings = known?.rings;
  $('ring-status').textContent = rings ? [
    (rings.centerSource === 'exit' ? 'Центр по координатам выхода' : 'Оценка центра') + ' (' + rings.center.join(', ') + ')',
    ...[[rings.outer, 'Внешнее'], [rings.inner, 'Внутреннее']].map(([r,name]) => name + ' ≈ ' +
      r.radius.toLocaleString('ru-RU') + ' кл. ' + (r.source === 'corridor' ? '(по дуге)' : '(оценка)')),
  ].join(' · ') : known?.spawnSites?.length ? 'Спавн отмечен. Для расчёта колец нужны ещё ориентиры.' : '';
  map.render({ arena: arena || {}, known, plan, waypoint,
    personalWaypoint: options?.mouseOrders?.[selected]?.waypoint, selected, picking: Boolean(marking) });
  $('token').disabled = Boolean(live.running);
  $('token').required = !live.hasDefaultToken;
  $('token').placeholder = live.hasDefaultToken ? 'Уже настроен. Введите для замены' : 'X-Auth-Token';
  $('live-env').disabled = Boolean(live.running) || busy;
  $('live-save').disabled = busy;
  $('live-save').hidden = !live.running;
  $('live-info').innerHTML =
    `<dl class="stats-dl"><dt>Локальный сервер</dt><dd>${localAvailable ? 'Доступен' : 'Нет связи'}</dd><dt>Фаза</dt><dd>${esc(phaseNames[live.phase] || 'Отключено')}</dd><dt>Запросы к жюри</dt><dd>${num(live.requests ?? 0)}</dd><dt>Принято пакетов</dt><dd>${num(live.movesSent ?? 0)}</dd><dt>Пропущено окон хода</dt><dd>${num(live.missedDeadlines ?? 0)}</dd></dl>${live.lastError ? '<p class="negative">' + esc(live.lastError) + '</p>' : ''}`;
}
const map = createMap(
  $('map'),
  (pos) => {
    if (marking) {
      setTarget(pos);
      return;
    }
    const m = live.arena?.mice?.find((m) => m.position[0] === pos[0] && m.position[1] === pos[1]);
    if (m) {
      chooseMouse(m.id);
    }
  },
  (x, y) => {
    $('coords').textContent = 'X ' + x + '   Y ' + y;
  },
  (z, pixels) => {
    $('zoom-fit').textContent = (z < 0.1 ? Number(z.toPrecision(1)) : Number(z.toFixed(1))) + '×';
    $('zoom-fit').title = 'Вписать карту · ' + Number(pixels.toFixed(1)) + ' пикс./клетка';
  },
);

hydrate();
function addOptions(select, choices, inherit) {
  if (inherit) select.add(new Option(inherit, ''));
  for (const [value, [name]] of Object.entries(choices)) select.add(new Option(name, value));
}
addOptions($('team-mode'), modes);
addOptions($('unit-mode'), modes, 'Профиль отряда');
addOptions($('unit-command'), commands, 'Приказ отряда');
for (const [value, [name, hint]] of Object.entries(commands)) {
  const button = document.createElement('button');
  button.dataset.command = value;
  button.textContent = name;
  button.title = hint;
  button.onclick = () => updateOption({ command: value });
  $('commands').append(button);
}
$('team-mode').onchange = e => updateOption({ mode: e.target.value });
$('live-env').onchange = () => { $('exit-x').value = $('exit-y').value = ''; };
$('team-escort').onchange = e => updateOption({ escort: e.target.checked });
$('team-formation').onchange = e => updateOption({ formation: e.target.checked });
$('unit-mode').onchange = e => updateMouse({ mode: e.target.value || null });
$('unit-command').onchange = e => updateMouse({ command: e.target.value || null });
$('unit-manual').onchange = e => {
  if (!e.target.checked) manualInput.cancel();
  updateMouse({ manual: e.target.checked });
};
$('unit-focus').onclick = () => chooseMouse(selected, true);
$('squad').onclick = e => {
  const unit = e.target.closest('[data-id]');
  if (unit) chooseMouse(unit.dataset.id);
};
$('squad').ondblclick = e => {
  const unit = e.target.closest('[data-id]');
  if (unit) chooseMouse(unit.dataset.id, true);
};
function pickTarget(scope) {
  const target = scope === 'team' ? live.options?.waypoint : live.options?.mouseOrders?.[selected]?.waypoint;
  if (target) {
    if (scope === 'team') updateOption({ waypoint: null });
    else updateMouse({ waypoint: null });
  } else {
    marking = marking?.scope === scope ? null : { scope, mouseId: selected };
    render();
    if (marking) $('target-entry').scrollIntoView({ block:'nearest' });
  }
}
function setTarget(point) {
  if (!marking || !point.every(Number.isSafeInteger)) return;
  if (marking.scope === 'mouse') {
    if (selected === marking.mouseId) updateMouse({ waypoint: point });
  } else updateOption({ waypoint: point });
}
$('target-entry').onsubmit = e => {
  e.preventDefault();
  const point = [$('target-x').valueAsNumber, $('target-y').valueAsNumber];
  if (!point.every(Number.isSafeInteger)) return feedback('Введите две целые координаты.');
  setTarget(point);
};
$('target-cancel').onclick = () => { marking = null; render(); };
$('waypoint').onclick = () => pickTarget('team');
$('unit-waypoint').onclick = () => pickTarget('mouse');
function renderManualStatus() {
  for (const button of $('manual-pad').querySelectorAll('[data-direction]'))
    button.classList.toggle('held', manualInput.direction === button.dataset.direction);
  const pending = live.pendingSteps?.[selected];
  const hint = $('manual-hint');
  if (live.running && (!localAvailable || live.phase !== 'playing')) hint.textContent = 'Ожидаем свежий ход от сервера.';
  else if (manualInput.holding) hint.textContent = 'Удержание ' + directionNames[manualInput.direction] + ' · по шагу за ход. Отпустите, чтобы остановиться.';
  else if (pending) hint.textContent = 'Шаг запланирован на ход ' + pending.turnNo + '.';
  else hint.textContent = 'Нажмите стрелку или WASD для одного шага. Удерживайте для движения каждый ход.';
}
bindManualInput(manualInput, $('manual-pad'));
$('recall').onclick = () => {
  const mice = live.arena?.mice || [];
  if (!live.running || !mice.length || mice.length > 3) return;
  const cargo = mice.reduce((s, m) => s + (m.pocket?.coins || 0), 0);
  if (confirm(`Отозвать мышей: ${mice.length}? Будут потеряны монеты (${cargo}) и начислен штраф за потери похода.`)) {
    void editLive(async () => {
      gotLive(await api('recall', {}));
      feedback('Отзыв запрошен на ближайший доступный ход.');
    });
  }
};

function checkedOptions() {
  if (!$('live-form').checkValidity()) {
    $('advanced-settings').open = true;
    $('live-form').reportValidity();
    return null;
  }
  try {
    return liveOptions();
  } catch (error) {
    $('advanced-settings').open = true;
    feedback(error.message);
    return null;
  }
}
$('play').onclick = () => {
  if (live.running) {
    manualInput.cancel();
    void editLive(async () => {
      gotLive(await api('stop', {}));
      feedback('Автопилот остановлен.');
    });
    return;
  }
  const options = checkedOptions();
  if (!options) return;
  options.waypoint = null;
  void editLive(async () => {
    const state = await api('start', { environment: $('live-env').value, token: $('token').value, options });
    $('token').value = '';
    gotLive(state);
  });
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
$('help').onclick = () => $('guide').showModal();
$('close-guide').onclick = () => $('guide').close();
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && marking) {
    marking = false;
    render();
    return;
  }
});
$('live-form').onsubmit = (e) => {
  e.preventDefault();
  if (!live.running) return;
  const options = checkedOptions();
  if (options) void editLive(async () => {
    gotLive(await api('options', {exit:options.exit, turnLimit:options.turnLimit}));
    feedback('Настройки приняты.');
  });
};
for (const resource of ['rounds', 'logs'])
  $('api-' + resource).onclick = async () => {
    if (diagnosticResource) return;
    if (!live.running && !live.hasDefaultToken && !$('token').value.trim()) {
      feedback('Введите токен команды.');
      $('advanced-settings').open = true;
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
render();
void sync();
setInterval(() => void sync(), 1200);
