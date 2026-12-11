const key = (x, y) => x + ',' + y;
const facingAngle = { up: -Math.PI / 2, down: Math.PI / 2, left: Math.PI, right: 0 };
const normalCell = 8;
const maxCell = 128;
const focusedCell = 32;
const isPresent = (mouse) => mouse?.alive !== false && mouse?.hp !== 0 &&
  Number.isFinite(mouse?.position?.[0]) && Number.isFinite(mouse.position[1]);

export function createMap(canvas, onCell, onCoordinates, onZoom) {
  const ctx = canvas.getContext('2d');
  let scene, frame, camera, bounds, drag, lastTap;
  let fitRequested = false;
  const tiles = new Map();
  function updateTerrain({ arena, known, world, full }) {
    tiles.clear();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const include = (x, y) => {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    };
    const add = (x, y, type) => {
      tiles.set(key(x, y), [x, y, type]);
      include(x, y);
    };
    if (full && world) {
      for (let y = 0; y < world.height; y++)
        for (let x = 0; x < world.width; x++) {
          const t = world.terrain[y][x];
          if (t !== ' ') add(x, y, t);
        }
    } else {
      for (const [x, y] of known?.cells || arena.cells || []) add(x, y, '.');
      for (const [x, y] of known?.walls || arena.walls || []) add(x, y, '#');
      for (const mouse of arena.mice || []) if (isPresent(mouse)) add(...mouse.position, '.');
      for (const site of known?.spawnSites || []) include(...site);
      if (known?.rings) {
        const { center: [x, y], outer } = known.rings;
        include(x - outer.radius, y - outer.radius);
        include(x + outer.radius, y + outer.radius);
      }
    }
    bounds = world ? { minX: 0, minY: 0, maxX: world.width - 1, maxY: world.height - 1 } :
      tiles.size ? { minX, minY, maxX, maxY } : null;
  }
  function fitScale() {
    return Math.min((canvas.clientWidth - 32) / Math.max(1, bounds.maxX - bounds.minX + 1),
      (canvas.clientHeight - 32) / Math.max(1, bounds.maxY - bounds.minY + 1), maxCell);
  }
  function setCamera(x, y, cell) {
    const previous = camera?.cell;
    camera = { x, y, cell };
    if (previous !== cell) onZoom(cell / normalCell, cell);
  }
  function initCamera() {
    if (!bounds || canvas.clientWidth <= 32 || canvas.clientHeight <= 32) return;
    if (camera && !fitRequested) return;
    const scale = fitScale();
    const squad = scene.arena.mice || [];
    const first = squad.find(m => m.id === scene.selected && isPresent(m)) || squad.find(isPresent);
    if (!fitRequested && first && scale < 12) {
      setCamera(...first.position, 12);
    } else {
      const cell = fitRequested ? scale : Math.min(scale, focusedCell);
      setCamera((bounds.minX + bounds.maxX) / 2, (bounds.minY + bounds.maxY) / 2, cell);
    }
    fitRequested = false;
  }
  function polygon(points, fill, stroke) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const p of points.slice(1)) ctx.lineTo(...p);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 0.55;
      ctx.stroke();
    }
  }
  function line(x, y, x2, y2, color, width = 1) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  function rect(x, y, w, h, color) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  }
  function dot(x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  function textAt(s, x, y, color, align = 'left', size = 9) {
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.font = size + 'px Consolas,monospace';
    ctx.fillText(s, x, y);
  }
  function drawMouse(x, y, cell, mouse, enemy, selected) {
    const color = enemy ? '#fa858d' : '#6ee6cb';
    const radius = Math.max(2, Math.min(11, cell * 0.4));
    ctx.save();
    ctx.translate(x, y);
    if (mouse.id === selected) {
      ctx.beginPath();
      ctx.arc(0, 0, radius + 2, 0, 2 * Math.PI);
      ctx.strokeStyle = '#d2fff4';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    ctx.rotate(facingAngle[mouse.facing] ?? 0);
    ctx.scale(radius, radius);
    polygon(
      [
        [-0.85, -0.62],
        [0.14, -0.73],
        [1.12, 0],
        [0.14, 0.73],
        [-0.85, 0.62],
      ],
      color,
    );
    if (cell >= 13) {
      dot(0.08, -0.52, 0.3, enemy ? '#ffb6bb' : '#b3ffee');
      dot(0.08, 0.52, 0.3, enemy ? '#ffb6bb' : '#b3ffee');
      dot(0.58, -0.2, 0.11, '#152525');
    }
    ctx.restore();
  }
  function label(x, y, s, color, flip = false) {
    const dx = flip ? -15 : 15,
      length = s.length * 5.6 + 8;
    const ex = x + dx,
      ey = y - 17;
    line(x, y - 3, ex, ey, color, 0.8);
    line(ex, ey, ex + (flip ? -length : length), ey, color, 0.8);
    textAt(s, ex + (flip ? -3 : 3), ey - 4, color, flip ? 'right' : 'left', 8.5);
  }
  function drawRings(rings, screen, cell, w, h) {
    if (!rings) return;
    const [x, y] = screen(...rings.center);
    const nearest = Math.hypot(Math.max(-x, x - w, 0), Math.max(-y, y - h, 0));
    const farthest = Math.hypot(Math.max(x, w - x), Math.max(y, h - y));
    for (const [guide, name, color, angle] of [
      [rings.outer, 'Внешнее', '#89bfdc', -0.76 * Math.PI],
      [rings.inner, 'Внутреннее', '#c5b5e6', 0.17 * Math.PI],
    ]) {
      const radius = guide.radius * cell;
      if (radius < nearest - 2 || radius > farthest + 2) continue;
      const observed = guide.source === 'corridor';
      ctx.save();
      ctx.setLineDash(observed ? [9, 4] : [3, 6]);
      ctx.strokeStyle = color;
      ctx.lineWidth = observed ? 1.5 : 1.2;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
      ctx.stroke();
      ctx.restore();
      const px = x + Math.cos(angle) * radius, py = y + Math.sin(angle) * radius;
      const caption = name + (observed ? ' · по дуге' : ' · оценка');
      if (px >= 0 && px <= w && py >= 18 && py < h && radius >= 35) {
        const width = caption.length * 5.5 + 8, left = Math.max(2, Math.min(w - width - 2, px - width / 2));
        rect(left, py - 15, width, 14, '#151d24eb');
        textAt(caption, left + 4, py - 5, color);
      }
    }
    if (rings.centerSource !== 'exit' && x >= 8 && x <= w - 8 && y >= 18 && y <= h - 8) {
      line(x - 5, y, x + 5, y, '#a4bcca', 1);
      line(x, y - 5, x, y + 5, '#a4bcca', 1);
      textAt('Центр · оценка', x, y - 9, '#b3ccdc', 'center');
    }
  }
  function drawCargo(squad, selected, cell, w, h) {
    const radius = Math.max(2, Math.min(11, cell * 0.4));
    const occupied = squad.map(({ x, y }) => [x - radius, y - radius, x + radius, y + radius]);
    // Reserve the first readable label for the operator's selected mouse.
    squad.sort((a, b) => Number(b.mouse.id === selected) - Number(a.mouse.id === selected));
    for (const { x, y, mouse } of squad) {
      const coins = mouse.pocket?.coins || 0;
      const entries = [];
      if (coins) entries.push(['coins', coins]);
      if (mouse.id === selected && cell >= 24) {
        if (mouse.pocket?.cheese) entries.push(['cheese', mouse.pocket.cheese]);
        const gear = Object.values(mouse.equipment || {}).filter(v => Number(v) > 0).length;
        if (gear) entries.push(['gear', gear]);
      }
      if (!entries.length) continue;
      const width = 4 + entries.reduce((sum, [, n]) => sum + 13 + String(n).length * 6, 0);
      const offset = radius + 2;
      const candidates = [
        [x + offset, y - offset - 14], [x - offset - width, y - offset - 14],
        [x + offset, y + offset], [x - offset - width, y + offset],
      ];
      const placement = cell >= 12 && candidates.find(([l, t]) =>
        l >= 0 && t >= 0 && l + width <= w && t + 14 <= h &&
        occupied.every(([x1, y1, x2, y2]) => l + width <= x1 || l >= x2 || t + 14 <= y1 || t >= y2));
      if (!placement) {
        if (coins) {
          dot(x + radius * 0.65, y - radius, 2.9, '#362a17');
          dot(x + radius * 0.65, y - radius, 2, '#ffcc64');
        }
        continue;
      }
      const [left, top] = placement;
      occupied.push([left, top, left + width, top + 14]);
      line(x, y, left > x ? left : left + width, top + 7, '#c5ba8f', 0.8);
      rect(left, top, width, 14, '#131a1f');
      let xIcon = left + 6;
      const yIcon = top + 7;
      for (const [type, amount] of entries) {
        if (type === 'coins') dot(xIcon, yIcon, 3.2, '#ffca5b');
        if (type === 'cheese') polygon([[xIcon - 4, yIcon + 3], [xIcon, yIcon - 3], [xIcon + 4, yIcon + 3]], '#d8a468');
        if (type === 'gear') rect(xIcon - 3, yIcon - 3, 6, 6, '#99abbc');
        textAt(String(amount), xIcon + 6, top + 10.5, '#f2f1e5', 'left', 10);
        xIcon += 13 + String(amount).length * 6;
      }
    }
  }
  function draw() {
    frame = null;
    const w = canvas.clientWidth,
      h = canvas.clientHeight,
      dpr = Math.min(devicePixelRatio || 1, 2);
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const gradient = ctx.createRadialGradient(w * 0.5, h * 0.48, 20, w * 0.5, h * 0.5, w * 0.64);
    gradient.addColorStop(0, '#242c34');
    gradient.addColorStop(1, '#11161c');
    rect(0, 0, w, h, gradient);
    for (let x = 12; x < w; x += 16) for (let y = 10; y < h; y += 16) rect(x, y, 1, 1, '#45505a60');
    for (let x = 24; x < w - 12; x += 72)
      for (let y = 32; y < h - 12; y += 72) {
        line(x - 2, y, x + 2, y, '#54636b4c');
        line(x, y - 2, x, y + 2, '#54636b4c');
      }
    if (!scene) return;
    const { world, arena, known, full, selected, plan, waypoint } = scene;
    initCamera();
    if (!tiles.size || !camera) {
      textAt('Ожидание обзора арены', w / 2, h / 2, '#a7b0ba', 'center', 13);
      return;
    }
    const cell = camera.cell;
    const half = cell / 2;
    const screen = (x, y) => [w / 2 + (x - camera.x) * cell, h / 2 + (y - camera.y) * cell];
    const drawTile = ([x, y, t]) => {
      const [cx, cy] = screen(x, y);
      if (cx < -half || cx > w + half || cy < -half || cy > h + half) return;
      const color = t === '#' ? '#738291' : t === 'S' ? '#244b48' : t === 'E' ? '#675489' : '#26323b';
      const left = Math.round((cx - half) * dpr) / dpr,
        top = Math.round((cy - half) * dpr) / dpr;
      const right = Math.round((cx + half) * dpr) / dpr,
        bottom = Math.round((cy + half) * dpr) / dpr;
      rect(left, top, right - left, bottom - top, color);
      if (cell >= 10 && t !== '#') {
        line(left, top, right, top, '#b0d7eb22', 0.65);
        line(left, top, left, bottom, '#b0d7eb22', 0.65);
      }
    };
    const leftCell = Math.round(camera.x - w / (cell * 2));
    const topCell = Math.round(camera.y - h / (cell * 2));
    const cols = Math.ceil(w / cell) + 1, rows = Math.ceil(h / cell) + 1;
    if (cols * rows < tiles.size) {
      for (let y = topCell; y < topCell + rows; y++)
        for (let x = leftCell; x < leftCell + cols; x++) {
          const tile = tiles.get(key(x, y));
          if (tile) drawTile(tile);
        }
    } else {
      for (const tile of tiles.values()) drawTile(tile);
    }
    drawRings(known?.rings, screen, cell, w, h);
    const data = full && world ? world : arena;
    const drawPoints = (groups, cb) => {
      for (const entry of groups || []) {
        const pos = entry.position || entry;
        const [x, y] = screen(pos[0], pos[1]);
        if (x >= -20 && x <= w + 20 && y >= -20 && y <= h + 20) cb(x, y, entry);
      }
    };
    drawPoints(known?.spawnSites, (x, y) => {
      ctx.strokeStyle = '#70cba6';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x - 6, y - 6, 12, 12);
      if (cell >= 3) textAt('Старт', x, y + 20, '#a8e8cd', 'center', 10);
    });
    drawPoints(data.cheese, (x, y) =>
      polygon(
        [
          [x - 2, y + 1],
          [x, y - 2],
          [x + 2.5, y + 1],
        ],
        '#d8a468',
      ),
    );
    drawPoints(
      [
        ...(data.boots || []),
        ...(data.armors || []),
        ...(data.caps || []),
        ...(data.belts || []),
        ...(data.bags || []),
      ],
      (x, y) => rect(x - 1, y - 2, 2.5, 2.5, '#99abbc'),
    );
    drawPoints(data.coins, (x, y) => {
      const r = Math.max(1.2, Math.min(4.2, cell * 0.29));
      dot(x, y - 0.7, r + 1, '#372817');
      dot(x, y - 1.4, r, '#e9a83e');
      rect(x - 0.45, y - r - 1, 1, r * 1.4, '#ffdd76');
    });
    drawPoints([...(data.traps || []), ...(full && world ? world.hiddenTraps : [])], (x, y, e) => {
      const s = Math.max(1.5, Math.min(5, cell * 0.37));
      if (e.type === 'ball') {
        dot(x, y - s * 0.5, s, e.active ? '#db8069' : '#929194');
        dot(x - s * 0.3, y - s, 0.7, '#ffe5b0');
      } else {
        line(x - s * 0.6, y - s * 0.6, x + s * 0.6, y + s * 0.6, '#e29672', 1);
        line(x + s * 0.6, y - s * 0.6, x - s * 0.6, y + s * 0.6, '#e29672', 1);
      }
    });
    const exit = full && world ? world.center : known?.exit;
    if (exit) {
      const [x, y] = screen(...exit),
        s = Math.max(3, Math.min(cell * 0.44, 14));
      ctx.save();
      ctx.shadowColor = '#b589ff';
      ctx.shadowBlur = 8;
      polygon(
        [
          [x, y - s],
          [x + s, y],
          [x, y + s],
          [x - s, y],
        ],
        '#6e5797',
        '#d1acff',
      );
      ctx.restore();
      polygon(
        [
          [x, y - s * 0.45],
          [x + s * 0.6, y],
          [x, y + s * 0.4],
          [x - s * 0.6, y],
        ],
        '#c6a7ff',
      );
      if (cell >= 6) label(x, y, 'ВЫХОД', '#d5b9ff');
    }
    for (const m of arena.mice || []) {
      if (m.id !== selected || !isPresent(m)) continue;
      const d = plan?.decisions?.find((d) => d.id === m.id);
      if (d?.path?.length) {
        ctx.save();
        ctx.setLineDash([3, 2]);
        ctx.strokeStyle = '#a0ffe5';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(...screen(...m.position));
        for (const p of d.path) ctx.lineTo(...screen(...p));
        ctx.stroke();
        ctx.restore();
      }
    }
    drawPoints(data.enemy, (x, y, m) => drawMouse(x, y, cell, m, true, selected));
    const visibleMice = [];
    drawPoints(arena.mice?.filter(isPresent), (x, y, mouse) => {
      drawMouse(x, y, cell, mouse, false, selected);
      visibleMice.push({ x, y, mouse });
    });
    drawCargo(visibleMice, selected, cell, w, h);
    for (const [point, name, color] of [[waypoint, 'ОТРЯД', '#ffc65a'], [scene.personalWaypoint, 'ЛИЧНАЯ', '#9de3ff']]) {
      if (!point) continue;
      const [x, y] = screen(...point);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.strokeRect(x - 5, y - 5, 10, 10);
      label(x, y, name, color);
    }
  }
  function render(s) {
    if (s) {
      if (s.arena.roundId !== scene?.arena.roundId) {
        camera = drag = lastTap = null;
        fitRequested = false;
      }
      if (s.known !== scene?.known || s.arena !== scene?.arena ||
          s.world !== scene?.world || s.full !== scene?.full) updateTerrain(s);
      scene = s;
    }
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function offset(e) {
    const r = canvas.getBoundingClientRect();
    return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2];
  }
  function cellAt(dx, dy) {
    return [Math.round(camera.x + dx / camera.cell), Math.round(camera.y + dy / camera.cell)];
  }
  function zoomBy(factor, dx = 0, dy = 0) {
    initCamera();
    if (!camera || !bounds) return;
    const minCell = Math.min(1, fitScale());
    const cell = Math.min(maxCell, Math.max(minCell, camera.cell * factor));
    const shift = 1 / camera.cell - 1 / cell;
    setCamera(camera.x + dx * shift, camera.y + dy * shift, cell);
    render();
  }
  function focus(id) {
    const mouse = scene?.arena.mice?.find(m => m.id === id && isPresent(m));
    if (!mouse) return false;
    fitRequested = false;
    setCamera(...mouse.position, Math.max(focusedCell, camera?.cell || 0));
    render();
    return true;
  }
  function mouseAt(dx, dy) {
    let closest, best = Math.max(5, Math.min(13, camera.cell * 0.45));
    for (const m of scene.arena.mice || []) {
      if (!isPresent(m)) continue;
      const distance = Math.hypot((m.position[0] - camera.x) * camera.cell - dx,
        (m.position[1] - camera.y) * camera.cell - dy);
      if (distance < best || (distance === best && m.id === scene.selected)) {
        best = distance;
        closest = m;
      }
    }
    return closest;
  }
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1;
      const delta = Math.max(-400, Math.min(400, e.deltaY * unit));
      zoomBy(Math.exp(-delta * 0.003), ...offset(e));
    },
    { passive: false },
  );
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag || !camera || !tiles.size) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, cx: camera.x, cy: camera.y, moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!camera || !tiles.size) return;
    if (drag?.id === e.pointerId) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 5) drag.moved = true;
      if (drag.moved) {
        lastTap = null;
        setCamera(drag.cx - dx / camera.cell, drag.cy - dy / camera.cell, camera.cell);
        render();
      }
    }
    onCoordinates(...cellAt(...offset(e)));
  });
  canvas.addEventListener('pointerup', (e) => {
    if (drag?.id !== e.pointerId) return;
    const tap = !drag.moved;
    drag = null;
    if (!tap || !camera || !tiles.size) return;
    const [dx, dy] = offset(e);
    const mouse = !scene.picking && mouseAt(dx, dy);
    if (mouse && lastTap?.id === mouse.id && e.timeStamp - lastTap.time < 450 &&
        Math.hypot(dx - lastTap.dx, dy - lastTap.dy) < 14) {
      lastTap = null;
      focus(mouse.id);
      return;
    }
    lastTap = mouse ? { id: mouse.id, time: e.timeStamp, dx, dy } : null;
    const p = mouse?.position || cellAt(dx, dy);
    onCell(p, tiles.get(key(...p))?.[2]);
  });
  canvas.addEventListener('lostpointercapture', (e) => {
    if (drag?.id === e.pointerId) drag = null;
  });
  new ResizeObserver(() => render()).observe(canvas);
  return {
    render,
    focus,
    fit() {
      fitRequested = true;
      render();
    },
    reset() {
      camera = drag = lastTap = null;
      fitRequested = false;
      render();
    },
    change: (delta) => zoomBy(delta > 0 ? 1.5 : 1 / 1.5),
  };
}
