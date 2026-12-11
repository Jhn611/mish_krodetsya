import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createSimulation} from '../game/simulator.mjs';

// Usage: node scripts/benchmark-evacuation.mjs [startSeed] [count] [turns] [plannerFile]
const [first=11,count=8,turns=100,plannerFile]=process.argv.slice(2);
if (![first,count,turns].every(v=>Number.isSafeInteger(Number(v))) || count<1 || turns<1) {
  throw new Error('Expected an integer starting seed, positive map count and turn count.');
}
const {createPlanner}=await import(plannerFile ? pathToFileURL(path.resolve(plannerFile)) : '../game/strategy.mjs');
const rows=[];
for (let seed=Number(first);seed<Number(first)+Number(count);seed++) {
  const sim=createSimulation({seed,maxTurns:Number(turns)}), planner=createPlanner();
  const center=sim.inspect().center;
  const firstSquad=new Set(sim.arena().mice.map(m=>m.id));
  const reached=new Set();
  let firstRing=null, firstExit=null;
  while (!sim.done) {
    const arena=sim.arena();
    // Only the observer sees the reference centre and the local generator's
    // 12-cell inner ring. Its rasterization rounds each coordinate by <= 0.5.
    const {command}=planner.plan(arena,{mode:'evacuate',turnLimit:Number(turns)});
    const after=sim.step(command);
    for (const mouse of [...(after.mice || []),...(after.moves || []).filter(m=>m.alive)]) {
      if (Math.hypot(mouse.position[0]-center[0],mouse.position[1]-center[1])<=12+Math.SQRT1_2) {
        reached.add(mouse.mouseId ?? mouse.id);
        firstRing??=arena.turnNo;
      }
    }
    const ids=new Set((after.mice || []).map(m=>m.id));
    if ((after.moves || []).some(m=>m.alive && !ids.has(m.mouseId))) firstExit??=arena.turnNo;
  }
  const {evacuated,lost,banked}=sim.inspect().stats;
  rows.push({seed,ring:reached.size,firstSquadRing:[...firstSquad].filter(id=>reached.has(id)).length,
    firstRing,firstExit,evacuated,lost,banked});
}
const sum=k=>rows.reduce((s,r)=>s+r[k],0);
const mean=k=>{const found=rows.filter(r=>r[k]!==null);return found.length ? +(found.reduce((s,r)=>s+r[k],0)/found.length).toFixed(2) : null;};
console.log(JSON.stringify({turns:Number(turns),rows,totals:{maps:rows.length,ring:sum('ring'),firstSquadRing:sum('firstSquadRing'),
  firstRingMean:mean('firstRing'),firstExitMean:mean('firstExit'),mapsWithExit:rows.filter(r=>r.firstExit!==null).length,
  evacuated:sum('evacuated'),lost:sum('lost'),banked:sum('banked')}}));
