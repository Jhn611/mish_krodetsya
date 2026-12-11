import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlanner} from '../game/strategy.mjs';
import {Survey} from '../game/survey.mjs';

const dirs=[[1,0],[-1,0],[0,1],[0,-1]];
const mouse=(id,position,extra={})=>({id,position,hp:100,speed:5,facing:'right',equipment:{},pocket:{coins:0},...extra});
const border=(cells,openings=[])=>{
  const known=new Set([...cells,...openings].map(String));
  return [...new Set(cells.flatMap(([x,y])=>dirs.map(([dx,dy])=>String([x+dx,y+dy]))).filter(p=>!known.has(p)))].map(k=>k.split(',').map(Number));
};

test('scouts sharing a junction reserve distinct real corridors even when their frontiers are close across a wall', () => {
  const cells=[[-2,0],[-1,0],[0,1],...Array.from({length:7},(_,x)=>[[x,0],[x,2]]).flat()];
  const walls=border(cells,[[5,-1],[7,0],[5,3],[7,2]]);
  const mice=[mouse('a',[-1,0]),mouse('b',[-2,0])];
  const p=createPlanner(), opts={mode:'evacuate',exit:[20,0]};
  const first=p.plan({roundId:'branches',turnNo:10,mice,cells,walls},opts);
  const targets=new Map(first.decisions.map(d=>[d.id,d.target]));
  assert.equal(targets.get('a')[1],0);
  assert.equal(targets.get('b')[1],2);
  const next=p.plan({roundId:'branches',turnNo:11,mice:[...mice].reverse(),cells,walls},opts);
  for (const d of next.decisions) assert.equal(d.target[1],targets.get(d.id)[1]);
});

test('scouts on a known ring take a nearby inward branch over a long tangential branch', () => {
  // Reproduce the directions and approximate branch lengths visible on turn 633.
  // Both ends lead into fog. The longer leg improves x+y but increases the radius.
  const start=[798,469], tangent=[804,418], inward=[788,473];
  const cells=[...Array.from({length:17},(_,i)=>[788+i,469]),
    ...Array.from({length:51},(_,i)=>[804,468-i]),
    ...Array.from({length:4},(_,i)=>[788,470+i])];
  const walls=border(cells,[[804,417],[787,473]]);
  const known={cells,walls,spawnSites:[[810,412],[410,812],[10,412]]};
  const arena={roundId:'circular',turnNo:633,mice:[mouse('scout',start)],cells,walls};
  for (const options of [{mode:'evacuate'},{mode:'balanced',command:'escape'}]) {
    const plan=createPlanner({roundId:arena.roundId,turnNo:632,known}).plan(arena,options);
    assert.deepEqual(plan.known.rings.center,[410,412]);
    assert.notDeepEqual(plan.decisions[0].target,tangent);
    assert.deepEqual(plan.decisions[0].target,inward);
    assert.deepEqual(plan.command.mice[0].path[0],[797,469]);
  }
});

test('on the outer ring a short reachable inward branch earns a detour past a nearer side opening', () => {
  const start=[798,469], branch=[791,474];
  // A scout can look sideways after one step or reach a fresh inward opening
  // in fourteen steps. Its walk distance remains part of the ranking.
  const cells=[start,[798,470],[798,471],[798,472],[798,473],[798,474],[798,475],
    ...Array.from({length:7},(_,i)=>[797-i,475]),branch];
  const walls=border(cells,[[797,470],[790,474]]);
  const known={cells,walls,spawnSites:[[810,412],[410,812],[10,412]]};
  const arena={roundId:'side-opening',turnNo:633,mice:[mouse('scout',start)],cells,walls};
  const plan=createPlanner({roundId:arena.roundId,turnNo:632,known}).plan(arena,{command:'escape'});
  assert.deepEqual(plan.decisions[0].target,branch);
});

test('observed dead-end corridors are pruned back to a branch with fog, which stays eligible', () => {
  const nodes=[[1],[0,2,3],[1],[1,4],[3]].map((near,i)=>({i,pos:[i,0],near,unknown:i===0 || i===2 ? 1 : 0,stops:0}));
  const survey=new Survey();
  survey.begin({nodes,walls:[],observedTurn:1},[],[],null);
  assert.deepEqual(Array.from(survey.closed),[0,0,0,1,1]);
});

test('an approach with no distance progress is temporarily released for another branch', () => {
  const nodes=[[1],[0,2],[1]].map((near,i)=>({i,pos:[i,0],near,unknown:1,stops:0}));
  const survey=new Survey(), atlas={nodes,walls:[],observedTurn:0}, scout=mouse('a',[0,0]);
  for (let turn=1;turn<=5;turn++) {
    atlas.observedTurn=turn;
    survey.begin(atlas,[scout],[scout],null);
    survey.assign(scout,2,2);
  }
  atlas.observedTurn=6;
  survey.begin(atlas,[scout],[scout],null);
  assert.ok(survey.cost(scout,nodes[2])>0);
  atlas.observedTurn=16;
  survey.begin(atlas,[scout],[scout],null);
  assert.equal(survey.cost(scout,nodes[2]),0);
});

test('a fatal trap result alone makes other scouts take a safe detour for a limited time', () => {
  const cells=Array.from({length:6},(_,x)=>[[x,0],[x,1]]).flat(), walls=border(cells), hazard=[2,0], exit=[5,0];
  const a={roundId:'loss',turnNo:4,mice:[mouse('m',[0,0])],cells,walls,
    moves:[{mouseId:'fallen',alive:false,action:'move',reason:'trap',position:hazard}]};
  const p=createPlanner(),opts={mode:'evacuate',exit};
  const route=p.plan(a,opts).command.mice[0].path;
  assert.ok(route?.length);
  assert.ok(!route.some(q=>String(q)===String(hazard)));
  const rearmed=p.plan({...a,turnNo:10,moves:[]},opts);
  assert.ok(!rearmed.command.mice[0].path.some(q=>String(q)===String(hazard)));
  const later=p.plan({...a,turnNo:20,moves:[]},opts);
  assert.deepEqual(later.command.mice[0].path,[[1,0],[2,0],[3,0],[4,0],[5,0]]);
});

test('an escape scout can take protective gear within one move, while an already reachable nearby exit stays first', () => {
  const cells=Array.from({length:8},(_,x)=>[x,0]), walls=border(cells,[[8,0]]);
  const a={roundId:'gear',turnNo:4,cells,walls,mice:[mouse('scout',[0,0])],caps:[[3,0]]};
  const pick=createPlanner().plan(a,{mode:'evacuate',exit:[20,0]});
  assert.equal(pick.decisions[0].role,'collect');
  assert.deepEqual(pick.command.mice[0].path.at(-1),[3,0]);
  const home=createPlanner().plan(a,{mode:'evacuate',exit:[4,0]});
  assert.deepEqual(home.command.mice[0].path.at(-1),[4,0]);
});

test('a surviving trap hit without a trap event warns other scouts and the wounded mouse on its return', () => {
  const cells=Array.from({length:6},(_,x)=>[[x,0],[x,1]]).flat();
  const walls=border(cells), hit=[2,0], exit=[5,0];
  const planner=createPlanner(), options={command:'escape',exit};
  const observation={roundId:'wounded',cells,walls,trapEvents:[]};
  planner.plan({...observation,turnNo:341,mice:[mouse('scout',hit,{hp:50})],
    moves:[{action:'move',mouseId:'scout',alive:true,reason:'trap',position:hit}]},options);
  for (const [turnNo,id] of [[342,'peer'],[345,'scout']]) {
    const plan=planner.plan({...observation,turnNo,mice:[mouse(id,[0,0],{hp:50})]},options);
    const path=plan.command.mice[0].path;
    assert.ok(path?.length && !path.some(p=>String(p)===String(hit)),JSON.stringify(path));
  }
});

test('a connected passage reached by a teammate guides a distant mouse even after the scout leaves', () => {
  const cells=Array.from({length:26},(_,i)=>[100+i,80]);
  const known={cells,walls:[],spawnSites:[[130,80],[80,130],[30,80]]};
  const leader=mouse('leader',[103,80]), distant=mouse('distant',[125,80]);
  const route=(survey,terrain=cells)=>survey.plan({roundId:'r',turnNo:2,mice:[distant,leader],cells:terrain},{command:'escape'});
  const p=createPlanner({roundId:'r',turnNo:1,known});
  const d=route(p).decisions.find(d=>d.id==='distant');
  assert.equal(d.role,'regroup');
  assert.deepEqual(d.path[0],[124,80]);
  const next=p.plan({roundId:'r',turnNo:3,mice:[distant],cells},{command:'escape'});
  assert.equal(next.decisions[0].role,'regroup');
  const divided=cells.filter(([x])=>x!==117);
  const disconnected=createPlanner({roundId:'r',turnNo:1,known:{...known,cells:divided,walls:[[117,80]]}});
  assert.notEqual(route(disconnected,divided).decisions.find(d=>d.id==='distant').role,'regroup');
});

test('followers take a winding surveyed route to the next ring only while it fits in the remaining turns', () => {
  // The guide has advanced 70 cells radially, but the only surveyed path is
  // 170 steps. The first 50 steps run sideways around the outside of a wall.
  const cells=[...Array.from({length:51},(_,i)=>[550,400+i]),
    ...Array.from({length:70},(_,i)=>[549-i,450]),
    ...Array.from({length:50},(_,i)=>[480,449-i])];
  const walls=border(cells,[[551,400]]);
  const known={cells,walls,spawnSites:[[560,400],[400,560],[240,400]]};
  const arena={roundId:'detour',turnNo:10,cells,walls,mice:[mouse('guide',[480,400]),mouse('follower',[550,400])]};
  const follow=turnLimit=>createPlanner({roundId:'detour',turnNo:9,known})
    .plan(arena,{command:'escape',turnLimit}).decisions.find(d=>d.id==='follower');
  const enoughTime=follow(43);
  assert.equal(enoughTime.role,'regroup');
  assert.deepEqual(enoughTime.path[0],[550,401]);
  assert.notEqual(follow(42).role,'regroup');
});
