import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlanner } from '../game/strategy.mjs';

function mouse(id, position, overrides = {}) {
  return {id, position, facing:'right', speed:5, hp:100, pocket:{coins:0,cheese:0}, equipment:{}, ...overrides};
}
const corridor = Array.from({length:14}, (_, x) => [x+700,817]);
const seen = (turnNo, mice, extra = {}) => ({roundId:'wire',turnNo,mice,cells:corridor,...extra});

test('partial wire observation retains terrain, then forgets it when the round changes', () => {
  const planner = createPlanner();
  const own = mouse('m',corridor[0]);
  planner.plan(seen(8,[own],{walls:[[700,816]],coins:[[702,817,2]]}));
  const next = planner.plan({roundId:'wire',turnNo:9,mice:[own]});
  assert.deepEqual(next.command.mice[0].path,corridor.slice(1,3));
  assert.deepEqual(next.known.walls,[[700,816]]);
  assert.deepEqual(next.known.exit,null);
  const empty = planner.plan({roundId:'next',turnNo:1});
  assert.deepEqual(empty,{command:{roundId:'next',turnNo:1,mice:[]},decisions:[],known:{cells:[],walls:[],exit:null}});
});

test('a waypoint assigns one scout while a known exit directs the carrier home', () => {
  const p = createPlanner(), scout = mouse('scout',corridor[1]), carrier = mouse('carrier',corridor[9],{pocket:{coins:5}});
  const arena = seen(7,[scout,carrier]);
  const r=p.plan(arena,{waypoint:corridor[3],exit:corridor[13]});
  assert.deepEqual(r.decisions.filter(d=>d.role==='rally').map(d=>d.id),['scout']);
  assert.deepEqual(r.decisions.find(d=>d.id==='scout').target,corridor[3]);
  assert.equal(r.decisions.find(d=>d.id==='carrier').role,'evacuate');
  assert.deepEqual(r.command.mice.find(d=>d.id==='carrier').path,corridor.slice(10,14));
  assert.deepEqual(r.known.exit,corridor[13]);
  assert.deepEqual(p.plan(arena,{waypoint:corridor[3]}).known.exit,null);
});

test('dash appends the personally visible enemy cell, which does not consume range', () => {
  const own=mouse('ours',corridor[0],{pocket:{cheese:1}});
  const rival=mouse('other',corridor[11],{hp:15,facing:'left',seenBy:['ours']});
  const p=createPlanner(), arena=seen(4,[own],{enemy:[rival]});
  const r=p.plan(arena);
  assert.deepEqual(r.command.mice[0],{id:'ours',target:'other',path:corridor.slice(1,12),boost:true});
  assert.deepEqual(r.decisions[0].path,corridor.slice(1,11));
  for (const hidden of [
    {...rival,seenBy:['friend']}, {...rival,immunityTurns:1}, {...rival,equipment:{armor:1}},
    {...rival,position:corridor[13]}
  ]) {
    assert.equal(p.plan({...arena,enemy:[hidden]}).command.mice[0].target,undefined);
  }
});

test('loss does not reveal an exit, a surviving mouse removed after a move does', () => {
  const p=createPlanner(), first=mouse('first',corridor[0]), second=mouse('second',corridor[6]);
  p.plan(seen(9,[first,second],{coins:[[702,817,3],[708,817,3]]}));
  const dead={mouseId:'first',action:'move',position:corridor[2],alive:false,completed:false,reason:'dead',steps:2};
  assert.equal(p.plan(seen(10,[second],{moves:[dead]})).known.exit,null);
  const evac={mouseId:'second',action:'move',position:corridor[8],alive:true,completed:true,reason:'',steps:2};
  assert.deepEqual(p.plan(seen(11,[],{moves:[evac]})).known.exit,corridor[8]);
});

test('a truncated move is replanned from the returned position', () => {
  const p=createPlanner(), own=mouse('m',corridor[0],{pocket:{coins:5}});
  const a=p.plan(seen(5,[own]),{exit:corridor[10]});
  assert.deepEqual(a.command.mice[0].path,corridor.slice(1,6));
  const b=p.plan(seen(6,[{...own,position:corridor[2]}],{moves:[{mouseId:'m',action:'move',steps:2,reason:'collision'}]}),
    {exit:corridor[10]});
  assert.deepEqual(b.command.mice[0].path,corridor.slice(3,8));
});

test('a stranded laden survivor is recalled only after the projected gain covers its cargo', () => {
  const planner=createPlanner(), own=mouse('carrier',corridor[0],{pocket:{coins:5}});
  const options={turnLimit:300,exit:corridor[13]};
  let firstRecall;
  for (let turn=1; turn<=100; turn++) {
    const observation=seen(turn,[own]);
    if (planner.plan(observation,options).command.recall) {
      firstRecall=turn;
      assert.equal(planner.plan(observation,{...options,turnLimit:turn+20}).command.recall,undefined);
      assert.equal(planner.plan(observation,{...options,mode:'evacuate'}).command.recall,undefined);
      break;
    }
  }
  assert.ok(firstRecall > 76 && firstRecall < 100);
});

test('the only frontier lies behind a trap and the exit tile has not appeared in cells yet', () => {
  const floor=corridor.slice(0,10), gate=corridor[4];
  const walls=[...floor.flatMap(([x,y])=>[[x,y-1],[x,y+1]]),[floor[0][0]-1,floor[0][1]]];
  function attempt(type,hp) {
    const p=createPlanner(), own=mouse('laden',corridor[2],{pocket:{coins:5},hp});
    const arena={mice:[own],cells:floor,walls,roundId:'wire'};
    const options={exit:corridor[12]};
    p.plan({...arena,turnNo:5,trapEvents:[{type,position:gate,mouseId:'laden'}]},options);
    return p.plan({...arena,turnNo:10},options).command.mice[0];
  }
  const crosses = cmd => cmd.path?.some(p=>p[0]===gate[0] && p[1]===gate[1]) ?? false;
  assert.equal(crosses(attempt('hatch',100)),true);
  assert.equal(crosses(attempt('hatch',50)),false);
  assert.equal(crosses(attempt('teleport',25)),true);
});
