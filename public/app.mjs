import { esc, hydrate, icon, spriteSvg } from './art.mjs';
import { createMap } from './map.mjs';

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
let live = {};
let selectedMode = 'balanced';
let marking = false, selected = null, slots = [], slotGeneration = '';
let busy = false, polling = false, liveRevision = 0;
let toastTimer, previousRound = null, diagnosticResource = null;
let localAvailable = false;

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
async function api(path, body) {
  const response = await fetch('/control/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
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
    mode: selectedMode,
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
  const round = state.arena?.roundId;
  const newRound = round && previousRound && round !== previousRound;
  if (round) previousRound = round;
  live = state;
  if (firstState || started || newRound) updateLiveForms();
  if ((firstState || state.running) && state.options?.mode) selectedMode = state.options.mode;
  if (started || newRound) {
    marking = false;
    selected = null;
    slots = [];
    map.fit();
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
  marking = false;
  if (live.running) void editLive(async () => gotLive(await api('options', { ...live.options, ...part })));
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
  const generation = arena.roundId;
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
  const { arena = null, options, log = [], running, plan } = live;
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
  $('pilot-badge').textContent = running ? 'АКТИВЕН' : live.phase ? 'ОСТАНОВЛЕН' : '—';
  $('pilot-badge').classList.toggle('on', Boolean(running));
  $('turn-counter').textContent = num(arena?.turnNo);
  renderMetrics({}, arena?.mice);
  for (const b of $('modes').children) {
    b.classList.toggle('selected', b.dataset.mode === selectedMode);
    b.setAttribute('aria-pressed', b.classList.contains('selected'));
    b.disabled = busy;
  }
  $('waypoint').disabled = !running || busy;
  $('waypoint').classList.toggle('active', marking || Boolean(waypoint));
  $('waypoint').querySelector('span').textContent = waypoint
    ? 'Снять отметку ' + waypoint.join(', ')
    : marking
      ? 'Отменить выбор цели'
      : 'Указать цель на карте';
  $('operator-hint').textContent = marking ? 'Выберите проходимую клетку для разведчика.' : '';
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
  map.render({ arena: arena || {}, known: plan?.known, plan, waypoint, selected });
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
  (pos, tile) => {
    if (marking) {
      if (!tile || tile === '#') {
        feedback('Выберите известную проходимую клетку.');
        return;
      }
      updateOption({ waypoint: pos });
      return;
    }
    const m = live.arena?.mice?.find((m) => m.position[0] === pos[0] && m.position[1] === pos[1]);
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
$('modes').innerHTML = Object.entries(modes)
  .map(
    ([key, [name, sub]]) =>
      `<button class="mode" data-mode="${key}"><i>${icon(key)}</i><div><strong>${name}</strong><small>${sub}</small></div><span class="radio"></span></button>`,
  )
  .join('');
$('modes').onclick = (e) => {
  const button = e.target.closest('[data-mode]');
  if (!button || busy) return;
  if (live.running) updateOption({ mode: button.dataset.mode });
  else {
    selectedMode = button.dataset.mode;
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
  if (live.options?.waypoint) updateOption({ waypoint: null });
  else {
    marking = !marking;
    render();
  }
};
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
  }
});
$('live-form').onsubmit = (e) => {
  e.preventDefault();
  if (!live.running) return;
  const options = checkedOptions();
  if (options) void editLive(async () => {
    gotLive(await api('options', options));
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
