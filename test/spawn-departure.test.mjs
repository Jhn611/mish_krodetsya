import assert from 'node:assert/strict';
import test from 'node:test';
import {createPlanner} from '../game/strategy.mjs';
import {resolveEndpoints} from '../game/rules.mjs';

// Relative layout recorded in round 18514-3dbb93: five starting positions
// describe only part of a 3x3 room. Its only passage is in the southern wall.
const starts=[[1,1],[0,1],[2,2],[1,2],[0,2]];
const trapped=[[1,0],[2,1],[2,0],[0,0],[1,2]];
const posKey=p=>p.join(',');
const directions=[[0,-1],[1,0],[0,1],[-1,0]];
const facings=['up','right','down','left'];
const room=p=>p[0]>=0 && p[0]<=2 && p[1]>=0 && p[1]<=2;
const floor=Array.from({length:9},(_,i)=>[i%3,Math.floor(i/3)]);
const corridor=Array.from({length:12},(_,i)=>[1,3+i]);
const cells=[...floor,...corridor], open=new Set(cells.map(posKey));
const walls=[...new Set(cells.flatMap(([x,y])=>directions.map(([dx,dy])=>posKey([x+dx,y+dy]))).filter(k=>!open.has(k)))].map(k=>k.split(',').map(Number));
const own=(id,position,speed=5)=>({id,position,speed,hp:100,facing:'up',immunityTurns:0,pocket:{coins:0,cheese:0},equipment:{}});
const arena=(turnNo,mice,more={})=>({roundId:'start-room',turnNo,mice,cells,walls,...more});

function tryDeparture(speed,options) {
  const p=createPlanner();
  const mice=starts.map((pos,i)=>own('m'+i,pos,speed));
  p.plan(arena(5,mice,{cells:floor}),options);
  for (let i=0;i<mice.length;i++) mice[i].position=trapped[i];
  const left=new Set();
  let moves=[], turns=0;
  for (;turns<14 && left.size<mice.length;turns++) {
    const r=p.plan(arena(8+turns,mice,{moves}),options);
    const routes=new Map();
    for (const m of mice) {
      m.at=posKey(m.position);
      const path=r.command.mice.find(c=>c.id===m.id).path || [];
      assert.ok(path.length<=m.speed);
      let prev=m.position;
      for (const q of path) {
        assert.ok(open.has(posKey(q)) && directions.some(([dx,dy])=>prev[0]+dx===q[0] && prev[1]+dy===q[1]));
        assert.ok(room(prev) || !room(q),'a departing route cannot re-enter the spawn');
        prev=q;
      }
      routes.set(m,path.map(posKey));
    }
    resolveEndpoints(mice,routes);
    moves=[];
    for (const m of mice) {
      const cmd=r.command.mice.find(c=>c.id===m.id), route=routes.get(m);
      const prev=m.position, end=route.length ? route.at(-1).split(',').map(Number) : prev;
      if (room(prev) && !room(end)) { m.immunityTurns=5; left.add(m.id); }
      else m.immunityTurns=Math.max(0,m.immunityTurns-1);
      m.position=end;
      if (route.length) {
        const from=route.length>1 ? route.at(-2).split(',').map(Number) : prev;
        m.facing=facings[directions.findIndex(([dx,dy])=>from[0]+dx===end[0] && from[1]+dy===end[1])];
      } else if (cmd.facing) m.facing=cmd.facing;
      moves.push({mouseId:m.id,action:cmd.path ? 'move' : cmd.facing ? 'turn' : 'wait',alive:true,
        position:end,steps:route.length,reason:route.length<(cmd.path?.length || 0) ? 'collision' : ''});
    }
    assert.equal(new Set(mice.map(m=>posKey(m.position))).size,mice.length);
  }
  return {left:left.size,turns};
}

test('incompletely surveyed spawn lets all five mice leave through the same narrow door', () => {
  for (const options of [{mode:'evacuate'},{command:'coins',escort:true,formation:true}]) {
    const result=tryDeparture(5,options);
    assert.equal(result.left,5);
    assert.ok(result.turns<=4);
  }
});

test('a slow squad can cross its own room in multiple turns without re-entering it from outside', () => {
  const result=tryDeparture(1,{mode:'cautious',formation:true});
  assert.equal(result.left,5);
  assert.ok(result.turns<=11);
});

test('manual hold and manual steps override automatic spawn departure', () => {
  const p=createPlanner(), a=arena(5,starts.map((pos,i)=>own('m'+i,pos)));
  const opts={mouseOrders:{m0:{manual:true}}};
  assert.deepEqual(p.plan(a,opts).command.mice.find(m=>m.id==='m0'),{id:'m0'});
  const step=p.plan(a,{...opts,manualSteps:{m0:[1,0]}});
  assert.deepEqual(step.command.mice.find(m=>m.id==='m0'),{id:'m0',path:[[2,1]]});
  assert.equal(step.decisions.find(d=>d.id==='m0').role,'manual');
});

test('spawn damage recovers a resident after reconnecting with only the original spawn cells on record', () => {
  const p=createPlanner({roundId:'start-room',turnNo:11,known:{cells,walls,spawnCells:starts,spawnSites:[[1,1]]}});
  const stuck={...own('m0',[1,0]),facing:'left',hp:80};
  p.plan(arena(12,[stuck]),{command:'gather'});
  const r=p.plan(arena(13,[{...stuck,hp:70}]),{command:'gather'});
  assert.equal(r.decisions[0].role,'depart');
  assert.ok(r.command.mice[0].path.some(pos=>!room(pos)));
});
