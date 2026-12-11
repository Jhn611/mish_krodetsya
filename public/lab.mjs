const $ = (id) => document.getElementById(id);
export function setupLab(onReplay) {
  let worker = null,
    results = [],
    mode,
    settings,
    detailSeed = null;
  const names = { balanced: 'Баланс', cautious: 'Осторожная', evacuate: 'Эвакуация', greedy: 'Базовый' };
  function chart(pair) {
    const el = $('score-chart');
    if (!el || !pair) return;
    const w = el.clientWidth,
      h = 150,
      dpr = Math.min(2, devicePixelRatio);
    if (!w) return;
    el.width = Math.round(w * dpr);
    el.height = Math.round(h * dpr);
    const c = el.getContext('2d');
    c.scale(dpr, dpr);
    const left = 52,
      right = w - 14,
      top = 12,
      bottom = h - 24,
      high = Math.max(
        1,
        ...Object.values(pair.history)
          .flat()
          .map((p) => p[1]),
      );
    c.font = '10px Consolas, monospace';
    c.fillStyle = '#a5a9b3';
    c.lineWidth = 1;
    for (let j = 0; j <= 3; j++) {
      const y = bottom - ((bottom - top) * j) / 3;
      c.strokeStyle = '#32363d';
      c.beginPath();
      c.moveTo(left, y);
      c.lineTo(right, y);
      c.stroke();
      c.textAlign = 'right';
      c.fillText(Math.round((high * j) / 3), left - 8, y + 3);
    }
    c.textAlign = 'left';
    c.fillText('Ход 0', left, h - 6);
    c.textAlign = 'right';
    c.fillText(settings.turns, right, h - 6);
    for (const [profile, color] of [
      [mode, '#ffc65a'],
      ['greedy', '#ae93fb'],
    ]) {
      c.beginPath();
      c.lineWidth = 2;
      c.strokeStyle = color;
      pair.history[profile].forEach(([t, v], i) => {
        const x = left + ((right - left) * t) / settings.turns,
          y = bottom - ((bottom - top) * v) / high;
        if (i) c.lineTo(x, y);
        else c.moveTo(x, y);
      });
      c.stroke();
    }
  }
  const observer = new ResizeObserver(() =>
    chart(results.find((p) => p.seed === detailSeed) || results.at(-1)),
  );
  observer.observe($('lab-results'));
  function showRows() {
    if (!results.length) {
      $('lab-results').textContent = 'Ожидание первого парного результата…';
      return;
    }
    let delta = 0,
      wins = 0;
    const rows = results
      .map((r) => {
        const a = r[mode],
          b = r.greedy,
          diff = a.score - b.score;
        delta += diff;
        if (diff > 0) wins++;
        return `<tr><td>${r.seed}</td><td>${a.score}</td><td>${b.score}</td><td class="${diff >= 0 ? 'positive' : 'negative'}">${diff > 0 ? '+' : ''}${diff}</td><td>${a.banked} / ${b.banked}</td><td>${a.lost} / ${b.lost}</td><td><button class="sub-btn" data-replay="${r.seed}">Разобрать ↗</button></td></tr>`;
      })
      .join('');
    const avg = (delta / results.length).toLocaleString('ru-RU', { maximumFractionDigits: 1 });
    const pair = results.find((p) => p.seed === detailSeed) || results.at(-1);
    $('lab-results').innerHTML =
      `<p>Побед у профиля «<strong>${names[mode]}</strong>» — ${wins} из ${results.length}. Средняя разница в счёте <strong>${delta > 0 ? '+' : ''}${avg}</strong>.</p><div class="table-wrap"><table class="results-table"><thead><tr><th>Seed</th><th>${names[mode]}</th><th>Базовый</th><th>Разница</th><th>Сдано монет¹</th><th>Потери¹</th><th></th></tr></thead><tbody>${rows}</tbody></table></div><p class="muted">¹ Выбранный профиль / базовый бот. Базовый бот идёт к ближайшей известной монете и сдаёт полный карман.</p><div class="chart-head"><strong>Очки по ходу раунда</strong><select id="chart-seed" aria-label="Карта для графика">${results.map((r) => `<option value="${r.seed}" ${r === pair ? 'selected' : ''}>Карта #${r.seed}</option>`).join('')}</select></div><canvas id="score-chart" aria-label="Динамика игровых очков двух профилей"></canvas><div class="legend"><span><b class="dot coin"></b>${names[mode]}</span><span><b class="dot" style="background:var(--violet)"></b>Базовый</span></div>`;
    $('chart-seed').onchange = (e) => {
      detailSeed = +e.target.value;
      chart(results.find((r) => r.seed === detailSeed));
    };
    chart(pair);
  }
  $('lab-results').onclick = (e) => {
    const b = e.target.closest('[data-replay]');
    if (b) onReplay({ ...settings, seed: +b.dataset.replay });
  };
  function end(status) {
    worker?.terminate();
    worker = null;
    $('lab-go').disabled = false;
    $('lab-stop').hidden = true;
    $('lab-progress').textContent = status;
  }
  $('lab-form').onsubmit = (e) => {
    e.preventDefault();
    if (worker) return;
    const count = +$('lab-count').value,
      turns = +$('lab-turns').value;
    mode = $('lab-mode').value;
    results = [];
    detailSeed = null;
    settings = { seed: +$('lab-seed').value, count, turns, mode, centerKnown: $('lab-center').checked };
    showRows();
    $('lab-go').disabled = true;
    $('lab-stop').hidden = false;
    $('lab-progress').textContent = 'Запуск…';
    worker = new Worker('/public/bench.mjs', { type: 'module' });
    worker.onmessage = ({ data: d }) => {
      if (d.type === 'progress')
        $('lab-progress').textContent =
          `${d.i + 1}/${d.count} · ${names[d.profile]} · ход ${d.turn}/${turns}`;
      if (d.type === 'pair') {
        results.push(d.pair);
        showRows();
      }
      if (d.type === 'done') end('Серия завершена');
      if (d.type === 'error') end('Ошибка: ' + d.message);
    };
    worker.onerror = (e) => end('Ошибка: ' + e.message);
    worker.postMessage(settings);
  };
  $('lab-stop').onclick = () => {
    end('Остановлено');
    if (!results.length) $('lab-results').textContent = 'Серия остановлена до завершения первой пары.';
  };
}
