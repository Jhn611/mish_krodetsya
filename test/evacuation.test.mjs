import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlanner} from '../game/strategy.mjs';
import {spawnCenter} from '../game/evacuation.mjs';

const start=[750,-26], exit=[758,-26];
const mouse={id:'carrier',position:start,hp:100,speed:5,facing:'left',pocket:{coins:2}};
const deltas=[[0,-1],[1,0],[0,1],[-1,0]];

function ringArena(turnNo, shortcut=true) {
  // A 44-step U-shaped passage with a visible one-cell branch beside the mouse.
  const cells=[];
  for (let y=0;y<=18;y++) cells.push([750,-26+y],[758,-26+y]);
  for (let x=751;x<758;x++) cells.push([x,-8]);
  cells.push([751,-26]);
  const floor=new Set(cells.map(String)), walls=new Map();
  for (const [x,y] of cells) for (const [dx,dy] of deltas) {
    const p=[x+dx,y+dy];
    if (!floor.has(String(p)) && !(shortcut && String(p)==='752,-26')) walls.set(String(p),p);
  }
  return {roundId:'ring',turnNo,cells,walls:[...walls.values()],mice:[mouse]};
}

test('evacuation tests a near inward branch before following a much longer known ring', () => {
  const p=createPlanner();
  const options={mode:'evacuate',exit,turnLimit:120};
  const plan=p.plan(ringArena(5),options);
  assert.deepEqual(plan.command.mice[0].path,[[751,-26]]);
  assert.equal(plan.decisions[0].role,'explore');
  // Three speculative turns exhaust the allowance even if the mouse is blocked.
  for (let t=6;t<8;t++) p.plan(ringArena(t),options);
  assert.equal(p.plan(ringArena(8),options).decisions[0].role,'evacuate');
});

test('the known route wins near deadline or when the local branch is a wall', () => {
  for (const [turn,branch] of [[112,true],[5,false]]) {
    const plan=createPlanner().plan(ringArena(turn,branch),{mode:'evacuate',exit,turnLimit:120});
    assert.equal(plan.decisions[0].role,'evacuate');
    assert.deepEqual(plan.command.mice[0].path[0],[750,-25]);
  }
});

test('a mouse can turn at its current frontier to discover an unknown approach', () => {
  const arena=ringArena(7);
  arena.mice=[{...mouse,position:[751,-26],facing:'left'}];
  arena.cells=arena.cells.filter(p=>p[0]!==758);
  const plan=createPlanner().plan(arena,{mode:'evacuate',exit});
  assert.deepEqual(plan.command.mice[0],{id:'carrier',facing:'right'});
});

test('a cautious carrier with two coins waits for an active hatch when it is the only route', () => {
  const p=createPlanner();
  const cells=Array.from({length:6},(_,i)=>[i,0]);
  const arena={roundId:'gate',cells,mice:[{...mouse,position:[0,0]}],
    walls:[...cells.flatMap(([x])=>[[x,1],[x,-1]]),[-1,0],[6,0]]};
  const opts={mode:'cautious',exit:[5,0]};
  p.plan({...arena,turnNo:1,trapEvents:[{type:'hatch',position:[1,0]}]},opts);
  assert.deepEqual(p.plan({...arena,turnNo:2},opts).command.mice[0].path,cells.slice(1));
  assert.equal(p.plan({...arena,turnNo:7},opts).command.mice[0].path,undefined);
});

test('three separated peripheral starts estimate the centre without knowing the origin or size', () => {
  assert.deepEqual(spawnCenter([[1000,-600],[1100,-500],[1000,-400]]),[1000,-500]);
  assert.equal(spawnCenter([[1000,-600],[1100,-500]]),null);
  assert.equal(spawnCenter([[0,0],[30,1],[60,0]]),null);
});

test('a typed nonfatal hatch hit follows its normal risk policy on the only path to a known exit', () => {
  const p=createPlanner(), cells=Array.from({length:6},(_,x)=>[x,0]);
  const own={...mouse,id:'returning',position:cells[0],hp:100};
  const arena={roundId:'typed-hatch',cells,mice:[own],
    walls:[...cells.flatMap(([x])=>[[x,1],[x,-1]]),[-1,0],[6,0]]};
  const options={mode:'evacuate',exit:cells[5]};
  const hit={mouseId:'scout',position:cells[2]};
  p.plan({...arena,turnNo:10,trapEvents:[{...hit,type:'hatch'}],
    moves:[{...hit,reason:'trap',alive:true,action:'move'}]},options);
  const healthy=p.plan({...arena,turnNo:17},options);
  assert.deepEqual(healthy.command.mice[0].path,cells.slice(1));
  const wounded=p.plan({...arena,turnNo:18,mice:[{...own,hp:50}]},options);
  assert.ok(!wounded.command.mice[0].path?.some(pos=>String(pos)===String(hit.position)));
});

test('a returning mouse picks a pile only when it can arrive on the same turn', () => {
  const cells=Array.from({length:10},(_,i)=>[i,0]);
  const own={...mouse,position:cells[0],pocket:{coins:2}};
  const arena={roundId:'pickup',turnNo:3,cells,mice:[own],coins:[[2,0,3],[4,0,2]]};
  const p=createPlanner();
  for (const mode of ['evacuate','cautious']) {
    const result=p.plan(arena,{mode,exit:cells[9]});
    assert.deepEqual(result.command.mice[0].path,cells.slice(1,5));
    assert.equal(result.decisions[0].role,'evacuate');
  }
  const lateOnly=createPlanner().plan({...arena,coins:[[2,0,3]]},{mode:'evacuate',exit:cells[9]});
  assert.deepEqual(lateOnly.command.mice[0].path,cells.slice(1,6));
  const full=createPlanner().plan({...arena,mice:[{...own,pocket:{coins:5}}]},{exit:cells[9]});
  assert.deepEqual(full.command.mice[0].path,cells.slice(1,6));
});

test('cautious collection prefers a safer pile outside a ready enemy approach', () => {
  const cells=Array.from({length:9},(_,i)=>[i,0]);
  cells.push([2,1],[2,2]);
  const enemy={id:'rival',position:[8,0],hp:100,facing:'left',dashCooldown:0};
  const own={...mouse,position:[2,0],pocket:{coins:0}};
  const arena={roundId:'threat',turnNo:1,cells,mice:[own],enemy:[enemy],coins:[[4,0,2],[2,2,1]]};
  const pick=(mode,obs=arena)=>createPlanner().plan(obs,{mode}).decisions[0].target;
  assert.deepEqual(pick('balanced'),[4,0]);
  assert.deepEqual(pick('cautious'),[2,2]);
  assert.deepEqual(pick('cautious',{...arena,enemy:[{...enemy,dashCooldown:3}]}),[4,0]);
});

test('the jury result identifies an evacuation by dash or move after a missed turn or reconnect', () => {
  for (const action of ['move','dash']) {
    const planner=createPlanner();
    const first={roundId:'network-gap',turnNo:15,mice:[mouse],cells:[start]};
    planner.plan(first);
    const result={mouseId:mouse.id,alive:true,action,position:exit,steps:1,completed:true};
    const next={roundId:first.roundId,turnNo:18,mice:[],moves:[result]};
    for (const p of [planner,createPlanner()]) {
      const r=p.plan(next);
      assert.deepEqual(r.known.exit,exit);
      assert.ok(r.known.cells.some(cell=>String(cell)===String(exit)));
    }
    assert.equal(createPlanner().plan({...next,mice:[mouse]}).known.exit,null);
    assert.equal(createPlanner().plan({...next,moves:[{...result,alive:false}]}).known.exit,null);
  }
});
