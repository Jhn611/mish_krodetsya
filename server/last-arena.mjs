import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { updateRoster } from './roster.mjs';
import { estimateRings, observeSpawn } from '../game/rings.mjs';

const point = p => Array.isArray(p) && p.length === 2 && p.every(Number.isSafeInteger);
function addPoints(map, points = []) {
  for (const p of points) if (point(p)) map.set(p.join(','), p);
}

// Rebuild the spectator view from the local journal. Reading it never starts a game.
export async function lastArena(directory = new URL('../logs/', import.meta.url)) {
  const files = (await readdir(directory).catch(() => [])).filter(f => /^live-[\w.-]+\.jsonl$/.test(f)).sort().reverse();
  for (const file of files) {
    let state = null, round = null, roster = [], options = {}, exit = null, spawnSites = [], inherited = null;
    const cells = new Map(), walls = new Map(), spawnCells = new Map();
    const input = createReadStream(new URL(file, directory), { encoding: 'utf8' });
    try {
      for await (const line of createInterface({ input, crlfDelay: Infinity })) {
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        if (row.type === 'options' || row.type === 'session.start') options = row.options || {};
        if (row.type === 'map.restore') inherited = row;
        if (row.type === 'arena') {
          if (round !== row.roundId || row.turnNo < state?.arena.turnNo) {
            cells.clear(); walls.clear(); spawnCells.clear(); roster = []; round = row.roundId; exit = null; spawnSites = [];
          }
          if (inherited) {
            if (inherited.environment === row.environment && inherited.roundId === round &&
                Number.isSafeInteger(inherited.fromTurn) && row.turnNo >= inherited.fromTurn && inherited.known) {
              const k = inherited.known;
              addPoints(cells, k.cells);
              addPoints(walls, k.walls);
              addPoints(spawnCells, k.spawnCells);
              spawnSites = (k.spawnSites || []).filter(point);
              if (point(k.confirmedExit)) exit = k.confirmedExit;
            }
            inherited = null;
          }
          addPoints(cells, row.cells);
          addPoints(walls, row.walls);
          addPoints(spawnCells, row.spawns);
          addPoints(cells, (row.mice || []).map(m => m.position));
          const active = new Set((row.mice || []).map(m => m.id));
          if (!roster.some(m => m.status === 'active' && active.has(m.id)) && observeSpawn(spawnSites, row))
            addPoints(spawnCells, row.mice.map(m => m.position));
          roster = updateRoster(roster, row);
          const preceding = state?.arena.roundId === round && state.arena.turnNo + 1 === row.turnNo ? state : null;
          const previous = preceding?.plan.command?.mice || [];
          const previousMice = (preceding?.arena.mice || []).map(({ id, position, hp }) => ({ id, position, hp }));
          for (const move of row.moves || []) {
            if (move.alive === true && !active.has(move.mouseId) && ['move','dash'].includes(move.action) &&
                !['dead','invalid','recalled'].includes(move.reason) && point(move.position))
              exit = move.position;
            const stopped = previous.find(m => m.id === move.mouseId)?.path?.[move.steps];
            if (point(stopped)) {
              if (move.reason === 'spawn') addPoints(spawnCells, [stopped]);
              if (['wall','border'].includes(move.reason) && !cells.has(stopped.join(','))) addPoints(walls, [stopped]);
            }
          }
          exit = row.exits?.find(point) || exit;
          if (exit) addPoints(cells, [exit]);
          const { type, seq, source, time, environment, ...arena } = row;
          state = { arena, environment, roster, options, previousMice, logFile: 'logs/' + file, plan: {} };
        } else if (state && ['move.send','move.idle'].includes(row.type) && row.roundId === round && row.turnNo === state.arena.turnNo) {
          state.plan = { command: row.command, decisions: row.decisions };
        } else if (state && row.type === 'session.end') {
          for (const name of ['requests', 'movesSent', 'missedDeadlines']) state[name] = row[name] || 0;
        }
      }
    } finally { input.destroy(); }
    if (state) {
      state.options = options;
      const known = { cells: [...cells.values()], walls: [...walls.values()], exit: options.exit || exit };
      if (spawnSites.length) known.spawnSites = spawnSites;
      if (spawnCells.size) known.spawnCells = [...spawnCells.values()];
      if (exit) known.confirmedExit = exit;
      const rings = estimateRings(known);
      if (rings) known.rings = rings;
      state.plan.known = known;
      return state;
    }
  }
  return null;
}
