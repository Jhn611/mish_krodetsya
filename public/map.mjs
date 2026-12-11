const key = (x, y) => x + ',' + y;
const facingAngle = { up: -Math.PI / 2, down: Math.PI / 2, left: Math.PI, right: 0 };
export function createMap(canvas, onCell, onCoordinates, onZoom) {
  const ctx = canvas.getContext('2d');
  let scene,
    frame,
    transform,
    zoom = 1,
    pan = [0, 0],
    drag = null;
  const tiles = new Map();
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
    tiles.clear();
    if (full && world) {
      for (let y = 0; y < world.height; y++)
        for (let x = 0; x < world.width; x++) {
          const t = world.terrain[y][x];
          if (t !== ' ') tiles.set(key(x, y), [x, y, t]);
        }
    } else {
      for (const [x, y] of known?.cells || arena.cells || []) tiles.set(key(x, y), [x, y, '.']);
      for (const [x, y] of known?.walls || arena.walls || []) tiles.set(key(x, y), [x, y, '#']);
      for (const m of arena.mice || []) tiles.set(key(...m.position), [...m.position, '.']);
    }
    if (!tiles.size) {
      transform = null;
      textAt('Ожидание обзора арены', w / 2, h / 2, '#a7b0ba', 'center', 13);
      return;
    }
    // Local views keep the same frame when switching fog of war. API coordinates may be offset.
    let minX = 0,
      minY = 0,
      maxX = world?.width - 1,
      maxY = world?.height - 1;
    if (!world) {
      minX = minY = Infinity;
      maxX = maxY = -Infinity;
      for (const [x, y] of tiles.values()) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    const cell =
      Math.min((w - 36) / Math.max(10, maxX - minX + 1), (h - 32) / Math.max(10, maxY - minY + 1)) * zoom;
    const half = cell / 2;
    const ox = w / 2 - ((minX + maxX) / 2) * cell + pan[0];
    const oy = h / 2 - ((minY + maxY) / 2) * cell + pan[1];
    const screen = (x, y) => [ox + x * cell, oy + y * cell];
    transform = { cell, ox, oy };
    for (const [x, y, t] of tiles.values()) {
      const [cx, cy] = screen(x, y);
      if (cx < -half || cx > w + half || cy < -half || cy > h + half) continue;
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
    }
    const data = full && world ? world : arena;
    const drawPoints = (groups, cb) => {
      for (const entry of groups || []) {
        const pos = entry.position || entry;
        const [x, y] = screen(pos[0], pos[1]);
        if (x >= -20 && x <= w + 20 && y >= -20 && y <= h + 20) cb(x, y, entry);
      }
    };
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
      label(x, y, 'ВЫХОД', '#d5b9ff');
    }
    for (const m of arena.mice || []) {
      if (m.id !== selected) continue;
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
    drawPoints(arena.mice, (x, y, m) => drawMouse(x, y, cell, m, false, selected));
    const pick = arena.mice?.find((m) => m.id === selected) || arena.mice?.[0];
    if (pick) {
      const [x, y] = screen(...pick.position);
      label(x, y, 'ОТРЯД', '#93f4d9', x > w * 0.55);
    }
    if (waypoint) {
      const [x, y] = screen(...waypoint);
      ctx.strokeStyle = '#ffc65a';
      ctx.lineWidth = 2;
      ctx.strokeRect(x - 5, y - 5, 10, 10);
      label(x, y, 'ЦЕЛЬ', '#ffc65a');
    }
  }
  function render(s) {
    if (s) scene = s;
    if (!frame) frame = requestAnimationFrame(draw);
  }
  function point(e) {
    if (!transform) return null;
    const r = canvas.getBoundingClientRect(),
      { ox, oy, cell } = transform;
    return [
      Math.floor((e.clientX - r.left - ox) / cell + 0.5),
      Math.floor((e.clientY - r.top - oy) / cell + 0.5),
    ];
  }
  function setZoom(n, focusX = 0, focusY = 0) {
    const next = Math.max(0.65, Math.min(8, n));
    const ratio = next / zoom;
    pan = [focusX + (pan[0] - focusX) * ratio, focusY + (pan[1] - focusY) * ratio];
    zoom = next;
    onZoom(zoom);
    render();
  }
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const bounds = canvas.getBoundingClientRect();
      setZoom(
        zoom * (e.deltaY > 0 ? 1 / 1.25 : 1.25),
        e.clientX - bounds.left - bounds.width / 2,
        e.clientY - bounds.top - bounds.height / 2,
      );
    },
    { passive: false },
  );
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, px: pan[0], py: pan[1], moved: false };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = point(e);
    if (p) onCoordinates(...p);
    if (!drag) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (drag.moved) {
      pan = [drag.px + dx, drag.py + dy];
      render();
    }
  });
  canvas.addEventListener('pointerup', (e) => {
    const p = point(e);
    if (drag && !drag.moved && p) onCell(p, tiles.get(key(...p))?.[2]);
    drag = null;
  });
  canvas.addEventListener('pointercancel', () => {
    drag = null;
  });
  new ResizeObserver(() => render()).observe(canvas);
  return {
    render,
    fit() {
      pan = [0, 0];
      setZoom(1);
    },
    change: (delta) => setZoom(zoom * (delta > 0 ? 1.35 : 1 / 1.35)),
  };
}
