import { patterns } from './art.mjs';

const FLOOR = '#394149',
  key = (x, y) => x + ',' + y;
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
  function drawMouse(x, y, a, enemy, id, selected) {
    const c = enemy ? '#f07d83' : '#67e1ca',
      pix = Math.max(0.47, Math.min(1.7, a * 0.115));
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = '#080d13';
    ctx.beginPath();
    ctx.ellipse(0, 1, 8 * pix, 3 * pix, 0, 0, Math.PI * 2);
    ctx.fill();
    if (id === selected) {
      ctx.beginPath();
      ctx.ellipse(0, -1, Math.max(8, a * 1.15), Math.max(5, a * 0.66), 0, 0, 2 * Math.PI);
      ctx.strokeStyle = c;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    for (let row = 0; row < patterns.mouse.length; row++) {
      const bits = patterns.mouse[row];
      for (let i = 0; i < bits.length; i++) {
        if (bits[i] === '.') continue;
        rect(
          (i - 8) * pix,
          (row - 7) * pix,
          pix + 0.13,
          pix + 0.13,
          bits[i] === 'B' ? '#102326' : row < 3 ? (enemy ? '#ffb8b4' : '#b4ffeb') : c,
        );
      }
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
    const tileList = [...tiles.values()].sort((p, q) => p[0] + p[1] - q[0] - q[1]);
    if (!tileList.length) {
      textAt('Ожидание обзора арены', w / 2, h / 2, '#a7b0ba', 'center', 13);
      return;
    }
    let minU = Infinity,
      maxU = -Infinity,
      minV = Infinity,
      maxV = -Infinity;
    // Keep local observer and exploration views aligned. Raw API positions may be far from (0,0).
    const extent = world ? world.width * 0.66 : null;
    if (world) {
      minU = -extent;
      maxU = extent;
      minV = world.center[0] + world.center[1] - extent;
      maxV = world.center[0] + world.center[1] + extent;
    } else
      for (const [x, y] of tileList) {
        minU = Math.min(minU, x - y);
        maxU = Math.max(maxU, x - y);
        minV = Math.min(minV, x + y);
        maxV = Math.max(maxV, x + y);
      }
    const a =
        Math.min(
          (w - 36) / Math.max(maxU - minU + 3, 10),
          ((h - 37) * 1.86) / Math.max(maxV - minV + 3, 10),
        ) * zoom,
      b = a / 1.86;
    const ox = w / 2 - ((maxU + minU) / 2) * a + pan[0],
      oy = h / 2 - ((maxV + minV) / 2) * b + pan[1] + 4;
    const screen = (x, y) => [ox + (x - y) * a, oy + (x + y) * b];
    transform = { a, b, ox, oy };
    const z = a * 0.68;
    // The map has one projected diamond per game cell, with exposed wall faces.
    for (const [x, y, t] of tileList) {
      const [cx, cy] = screen(x, y);
      if (cx < -a || cx > w + a || cy < -b - z || cy > h + b + z) continue;
      const wall = t === '#',
        lift = wall ? z : 0,
        top = cy - lift;
      const noise = Math.abs(Math.imul(x + 17, 173) ^ Math.imul(y + 131, 229)) % 6;
      if (wall) {
        polygon(
          [
            [cx - a, top],
            [cx, top + b],
            [cx, cy + b],
            [cx - a, cy],
          ],
          '#30363b',
        );
        polygon(
          [
            [cx, top + b],
            [cx + a, top],
            [cx + a, cy],
            [cx, cy + b],
          ],
          '#222b33',
        );
        const stone = ['#6b7377', '#747b7d', '#737b80', '#68737a', '#798082', '#6f787e'][noise];
        polygon(
          [
            [cx, top - b],
            [cx + a, top],
            [cx, top + b],
            [cx - a, top],
          ],
          stone,
          '#989e9e68',
        );
        if (a > 4 && noise === 1)
          line(cx - a * 0.48, top - b * 0.27, cx + a * 0.15, top - b * 0.64, '#a1a6a877', 0.7);
      } else {
        const color =
          t === 'S'
            ? '#39524e'
            : t === 'E'
              ? '#705998'
              : [FLOOR, '#3d464d', '#41484e', '#394149', '#42494f', '#3d454c'][noise];
        polygon(
          [
            [cx, cy - b],
            [cx + a, cy],
            [cx, cy + b],
            [cx - a, cy],
          ],
          color,
          '#242e3466',
        );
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
      const r = Math.max(1.4, Math.min(4.2, a * 0.32));
      dot(x, y - 0.7, r + 1, '#372817');
      dot(x, y - 1.4, r, '#e9a83e');
      rect(x - 0.45, y - r - 1, 1, r * 1.4, '#ffdd76');
    });
    drawPoints([...(data.traps || []), ...(full && world ? world.hiddenTraps : [])], (x, y, e) => {
      const s = Math.max(2, Math.min(5, a * 0.48));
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
        s = Math.max(6, Math.min(a * 1.25, 19));
      ctx.save();
      ctx.shadowColor = '#b589ff';
      ctx.shadowBlur = 8;
      polygon(
        [
          [x, y - s * 0.65],
          [x + s, y],
          [x, y + s * 0.65],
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
    drawPoints(data.enemy, (x, y, m) => drawMouse(x, y, a, true, m.id, selected));
    drawPoints(arena.mice, (x, y, m) => drawMouse(x, y, a, false, m.id, selected));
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
      { ox, oy, a, b } = transform,
      u = (e.clientX - r.left - ox) / a,
      v = (e.clientY - r.top - oy) / b;
    return [Math.round((v + u) / 2), Math.round((v - u) / 2)];
  }
  function setZoom(n) {
    zoom = Math.max(0.65, Math.min(5, n));
    if (zoom === 1) pan = [0, 0];
    onZoom(zoom);
    render();
  }
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      setZoom(zoom * (e.deltaY > 0 ? 1 / 1.25 : 1.25));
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
  return { render, fit: () => setZoom(1), change: (delta) => setZoom(zoom * (delta > 0 ? 1.35 : 1 / 1.35)) };
}
