import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { updateRoster } from './roster.mjs';
import { estimateRings, observeSpawn } from '../game/rings.mjs';

// Rebuild the spectator view from the local journal. Reading it never starts a game.
export async function lastArena(directory = new URL('../logs/', import.meta.url)) {
  const files = (await readdir(directory).catch(() => [])).filter(f => /^live-[\w.-]+\.jsonl$/.test(f)).sort().reverse();
  for (const file of files) {
    let state = null, round = null, roster = [], options = {}, exit = null, spawnSites = [];
    const cells = new Map(), walls = new Map();
    const input = createReadStream(new URL(file, directory), { encoding: 'utf8' });
    try {
      for await (const line of createInterface({ input, crlfDelay: Infinity })) {
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        if (row.type === 'options' || row.type === 'session.start') options = row.options || {};
        if (row.type === 'arena') {
          if (round !== row.roundId) {
            cells.clear(); walls.clear(); roster = []; round = row.roundId; exit = null; spawnSites = [];
          }
          for (const point of row.cells || []) cells.set(point.join(','), point);
          for (const point of row.walls || []) walls.set(point.join(','), point);
          const active = new Set((row.mice || []).map(m => m.id));
          if (!roster.some(m => m.status === 'active' && active.has(m.id))) observeSpawn(spawnSites, row);
          roster = updateRoster(roster, row);
          for (const move of row.moves || []) {
            if (move.alive === true && !active.has(move.mouseId) && ['move','dash'].includes(move.action) &&
                !['dead','invalid','recalled'].includes(move.reason) && Array.isArray(move.position) && move.position.every(Number.isSafeInteger))
              exit = move.position;
          }
          const { type, seq, source, time, environment, ...arena } = row;
          state = { arena, environment, roster, options, logFile: 'logs/' + file, plan: {} };
        } else if (state && row.type === 'move.send' && row.roundId === round && row.turnNo === state.arena.turnNo) {
          state.plan = { command: row.command, decisions: row.decisions };
        } else if (state && row.type === 'session.end') {
          for (const name of ['requests', 'movesSent', 'missedDeadlines']) state[name] = row[name] || 0;
        }
      }
    } finally { input.destroy(); }
    if (state) {
      state.options = options;
      state.plan.known = { cells: [...cells.values()], walls: [...walls.values()], exit: options.exit || exit, spawnSites };
      state.plan.known.rings = estimateRings(state.plan.known);
      return state;
    }
  }
  return null;
}
