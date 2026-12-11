import { createSimulation } from '../game/simulator.mjs';
import { createPlanner } from '../game/strategy.mjs';

self.onmessage = ({ data }) => {
  const { seed, count, turns, mode, centerKnown } = data;
  try {
    for (let i = 0; i < count; i++) {
      const pair = { seed: seed + i, history: {} };
      for (const profile of [mode, 'greedy']) {
        const sim = createSimulation({ seed: seed + i, maxTurns: turns }),
          planner = createPlanner();
        const options = { mode: profile, turnLimit: turns, exit: centerKnown ? sim.inspect().center : null };
        const history = [[0, 0]],
          interval = Math.max(1, Math.ceil(turns / 60));
        for (let t = 0; t < turns; t++) {
          sim.step(planner.plan(sim.arena(), options).command);
          if ((t + 1) % interval === 0 || t + 1 === turns) history.push([t + 1, sim.inspect().stats.score]);
          if (t % 10 === 0)
            self.postMessage({ type: 'progress', seed: seed + i, profile, turn: t + 1, i, count });
        }
        pair[profile] = sim.inspect().stats;
        pair.history[profile] = history;
      }
      self.postMessage({ type: 'pair', pair });
    }
    self.postMessage({ type: 'done' });
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message });
  }
};
