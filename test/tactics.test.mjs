import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlanner } from '../game/strategy.mjs';

const mouse = (id,x,y,overrides={}) => ({id,position:[x,y],speed:5,facing:'right',hp:100,
  pocket:{coins:0,cheese:0},equipment:{},...overrides});
const cells = [], walls = [];
for (let y=-2; y<=4; y++) for (let x=-1; x<=17; x++) {
  (y === -2 || y === 4 || x === -1 || x === 17 ? walls : cells).push([x,y]);
}
const arena = (mice,extra={}) => ({roundId:'tactics',turnNo:3,cells,walls,mice,...extra});
const decision = (r,id) => r.decisions.find(d => d.id === id);
const command = (r,id) => r.command.mice.find(m => m.id === id);
const end = (r,m) => decision(r,m.id).path.at(-1) || m.position;
const dist = (a,b) => Math.abs(a[0]-b[0]) + Math.abs(a[1]-b[1]);

test('team waypoint gathers all available mice; a personal waypoint overrides it for one mouse', () => {
  const a=mouse('a',1,0), b=mouse('b',1,2), c=mouse('c',10,1);
  const opts={waypoint:[4,1],mouseOrders:{c:{waypoint:[12,1]}}};
  const r=createPlanner().plan(arena([a,b,c]),opts);
  for (const m of [a,b,c]) assert.equal(decision(r,m.id).role,'rally');
  assert.deepEqual(end(r,a),[4,1]);
  assert.equal(dist(end(r,b),[4,1]),1);
  assert.deepEqual(end(r,c),[12,1]);
});

test('a personal marker on a known cell takes the shortest safe path even when a long detour is needed', () => {
  const own=mouse('scout',0,0), marker=[4,0], cells=[];
  for (let y=0;y<=24;y++) cells.push([0,y],[4,y]);
  for (let x=1;x<4;x++) cells.push([x,0],[x,24]);
  const p=createPlanner(), opts={mouseOrders:{scout:{waypoint:marker}}};
  p.plan(arena([own],{cells,walls:[],turnNo:1,trapEvents:[{type:'hatch',position:[1,0]}]}),opts);
  const r=p.plan(arena([own],{cells,walls:[],turnNo:7}),opts);
  assert.deepEqual(decision(r,'scout').target,marker);
  assert.deepEqual(command(r,'scout').path,[[0,1],[0,2],[0,3],[0,4],[0,5]]);
});

test('a team marker in fog uses a local frontier, then replans around a revealed wall', () => {
  const own=mouse('scout',0,0), marker=[4,0], p=createPlanner(), opts={waypoint:marker};
  const start=arena([own],{cells:[[0,0],[1,0],marker],walls:[[0,-1],[0,1],[-1,0],[1,-1]],turnNo:1});
  assert.deepEqual(command(p.plan(start,opts),'scout').path,[[1,0]]);
  const next=arena([{...own,position:[1,0]}],{turnNo:2,
    cells:[[1,1],[2,1],[3,1],[4,1],marker],walls:[[2,0]]});
  const r=p.plan(next,opts);
  assert.deepEqual(command(r,'scout').path,[[1,1],[2,1],[3,1],[4,1],[4,0]]);
  assert.deepEqual(decision(r,'scout').target,marker);
});

test('a blind marker probe only moves one tile, backs off after failure, and can retry', () => {
  const own=mouse('scout',0,0), p=createPlanner(), opts={waypoint:[3000,-1500]};
  const a=arena([own],{turnNo:1,cells:[[0,0]],walls:[[-1,0],[0,1],[0,-1]]});
  assert.deepEqual(command(p.plan(a,opts),'scout').path,[[1,0]]);
  const stalled=p.plan({...a,turnNo:2,moves:[{mouseId:'scout',action:'move',steps:0,reason:'collision'}]},opts);
  assert.deepEqual(command(stalled,'scout'),{id:'scout'});
  assert.match(decision(stalled,'scout').reason,/закрыт/);
  assert.deepEqual(command(p.plan({...a,turnNo:6},opts),'scout').path,[[1,0]]);
});

test('a marker on a known wall stops at the closest accessible side and explains why', () => {
  const own=mouse('scout',0,0), marker=[3,0];
  const r=createPlanner().plan(arena([own],{cells:[[0,0],[1,0],[2,0]],walls:[marker]}),{waypoint:marker});
  assert.deepEqual(command(r,'scout').path,[[1,0],[2,0]]);
  assert.match(decision(r,'scout').reason,/стена/);
});

test('a known marker can lie outside the normal autonomous search window', () => {
  const own=mouse('scout',0,0);
  const corridor=Array.from({length:6200},(_,x)=>[x,0]);
  const marker=corridor.at(-1);
  const r=createPlanner().plan(arena([own],{cells:corridor,walls:[]}),{waypoint:marker});
  assert.deepEqual(decision(r,'scout').target,marker);
  assert.deepEqual(command(r,'scout').path,corridor.slice(1,6));
});

test('round 18515 turn 130: the 15-cell observed corridor wins over the evacuation profile and escort', () => {
  const scout=mouse('0d7c0661-4f75-4a4f-972f-88890d084ced',104,225), marker=[104,240];
  const line=Array.from({length:16},(_,j)=>[104,225+j]);
  const p=createPlanner(), options={mode:'evacuate',escort:true,mouseOrders:{[scout.id]:{waypoint:marker}}};
  const observe=(turn,at)=>({roundId:'18515-c97240',turnNo:turn,mice:[{...scout,position:at}],cells:line});
  for (const [turn,i] of [[130,0],[131,5],[132,10]]) {
    const r=p.plan(observe(turn,line[i]),options);
    assert.equal(decision(r,scout.id).role,'rally');
    assert.deepEqual(command(r,scout.id).path,line.slice(i+1,i+6));
    assert.deepEqual(decision(r,scout.id).waypoint,{scope:'mouse',position:marker,status:'approaching'});
  }
  const arrived=p.plan(observe(133,marker),options);
  assert.equal(decision(arrived,scout.id).waypoint.status,'reached');
  assert.match(decision(arrived,scout.id).reason,/Отметка достигнута/);
  const departed=p.plan(observe(134,line[7]),options);
  assert.notEqual(decision(departed,scout.id).role,'rally');
  const rerouted=p.plan(observe(135,line[7]),{...options,mouseOrders:{[scout.id]:{waypoint:line[0]}}});
  assert.equal(decision(rerouted,scout.id).waypoint.status,'approaching');
});

test('a reserved team marker waits for the square to be vacated; arrival and manual hold are separate states', () => {
  const scout=mouse('scout',3,0), guard=mouse('guard',4,0), options={mode:'evacuate',waypoint:[4,0],mouseOrders:{guard:{manual:true}}};
  const p=createPlanner();
  const first=p.plan(arena([scout,guard]),options);
  assert.equal(decision(first,'scout').waypoint.status,'waiting');
  assert.deepEqual(command(first,'scout'),{id:'scout'});
  assert.equal(decision(first,'guard').waypoint.status,'reached');
  const next=p.plan(arena([scout,{...guard,position:[5,0]}],{turnNo:4}),options);
  assert.deepEqual(command(next,'scout').path,[[4,0]]);
  const held=p.plan(arena([scout],{turnNo:5}),{...options,mouseOrders:{scout:{manual:true}}});
  assert.equal(decision(held,'scout').waypoint.status,'paused');
});

test('explicit coin, combat and gather orders remain meaningful with a background evacuation profile',()=>{
  const base=mouse('m',4,1), obs=arena([base],{coins:[[5,1,1]],exits:[[0,1]]});
  assert.deepEqual(command(createPlanner().plan(obs,{mode:'evacuate',command:'coins'}),'m').path,[[5,1]]);
  const foe=mouse('enemy',5,1,{hp:15,seenBy:['m']});
  assert.equal(command(createPlanner().plan({...obs,enemy:[foe]},{mode:'evacuate',command:'fight'}),'m').target,'enemy');
  assert.equal(decision(createPlanner().plan(obs,{mode:'evacuate',command:'gather'}),'m').role,'gather');
});

test('manual step reserves a destination before the team, then holds until automatic control resumes', () => {
  const p=createPlanner(), a=mouse('a',1,1), b=mouse('b',4,1);
  const opts={waypoint:[2,1],mouseOrders:{a:{manual:true}}};
  const first=p.plan(arena([b,a]),{...opts,manualSteps:{a:[1,0]}});
  assert.deepEqual(command(first,'a'),{id:'a',path:[[2,1]]});
  assert.notDeepEqual(end(first,b),[2,1]);
  const next=arena([{...a,position:[2,1]},b],{turnNo:4});
  const held=p.plan(next,opts);
  assert.deepEqual(command(held,'a'),{id:'a'});
  assert.equal(decision(held,'a').role,'manual');
  const resumed=p.plan(next,{waypoint:[2,0]});
  assert.deepEqual(command(resumed,'a').path,[[2,0]]);
});

test('manual movement respects walls, spawn entry, occupied endpoints and safe-integer coordinates', () => {
  const p=createPlanner(), a=mouse('a',0,0), b=mouse('b',1,0);
  const snapshot=arena([a,b],{spawns:[[0,1]]});
  for (const step of [[-1,0],[0,1],[1,0],[1,1],[8,0],['0',1]]) {
    assert.deepEqual(command(p.plan(snapshot,{manualSteps:{a:step}}),'a'),{id:'a'});
  }
  const edge={roundId:'edge',turnNo:1,mice:[mouse('a',Number.MAX_SAFE_INTEGER,0)]};
  assert.deepEqual(command(createPlanner().plan(edge,{manualSteps:{a:[1,0]}}),'a'),{id:'a'});
  const unseen={roundId:'unseen',turnNo:1,mice:[mouse('a',-900,700)]};
  assert.deepEqual(command(createPlanner().plan(unseen,{manualSteps:{a:[0,-1]}}),'a').path,[[-900,699]]);
});

test('personal evacuation applies to one mouse, team collection continues', () => {
  const a=mouse('a',1,1), b=mouse('b',1,2), exit=[5,1];
  const r=createPlanner().plan(arena([a,b],{coins:[[2,2,3]]}),{exit,mouseOrders:{a:{mode:'evacuate'}}});
  assert.equal(decision(r,'a').role,'evacuate');
  assert.deepEqual(end(r,a),exit);
  assert.equal(decision(r,'b').role,'collect');
  assert.deepEqual(end(r,b),[2,2]);
});

test('escort collectors choose visible coins before gear and bags, checked separately when coins are absent', () => {
  const m=mouse('hunter',2,1), p=createPlanner();
  const loot={boots:[[3,1]],bags:[[2,2]],coins:[[6,1,1]]};
  const first=p.plan(arena([m],loot),{escort:true,exit:[12,1]});
  assert.equal(decision(first,m.id).role,'collect');
  assert.deepEqual(end(first,m),[6,1]);
  const bag=p.plan(arena([m],{...loot,turnNo:4,coins:[]}),{escort:true,exit:[12,1]});
  assert.deepEqual(end(bag,m),[2,2]);
  const search=createPlanner().plan(arena([m],{turnNo:5,boots:[[3,1]],walls:walls.filter(([x,y])=>x!==6 || y!==-2)}),{escort:true,exit:[12,1]});
  assert.equal(decision(search,m.id).role,'explore');
  assert.deepEqual(decision(search,m.id).target,[6,-1]);
});

test('guards cover the approaching carrier, leave the exit clear and resume collection after delivery', () => {
  const p=createPlanner(), exit=[12,1], opts={escort:true,exit};
  const carrier=mouse('carrier',6,1,{pocket:{coins:1}}), a=mouse('a',6,0), b=mouse('b',7,2);
  const first=p.plan(arena([a,b,carrier]),opts);
  assert.equal(decision(first,'carrier').role,'evacuate');
  for (const g of [a,b]) {
    assert.equal(decision(first,g.id).role,'escort');
    assert.ok(dist(end(first,g),end(first,carrier))<=2);
  }
  const members=[carrier,a,b].map(m => ({...m,position:end(first,m)}));
  const delivery=p.plan(arena(members,{turnNo:4}),opts);
  assert.deepEqual(end(delivery,members[0]),exit);
  for (const g of members.slice(1)) assert.notDeepEqual(end(delivery,g),exit);
  const empty=members.slice(1).map(m => ({...m,position:end(delivery,m)}));
  const next=p.plan(arena(empty,{turnNo:5,coins:[[7,0,1],[8,2,1]]}),opts);
  for (const g of empty) {
    assert.equal(decision(next,g.id).role,'collect');
    assert.notDeepEqual(end(next,g),exit);
  }
  const endgame=p.plan(arena(empty,{turnNo:6}),{...opts,turnLimit:6});
  for (const g of empty) assert.notDeepEqual(end(endgame,g),exit);
});

test('formation follows the planned leader endpoint and can be cancelled', () => {
  const a=mouse('a',5,1), b=mouse('b',1,0), obs=arena([a,b],{coins:[[9,1,2],[0,0,1]]});
  const grouped=createPlanner().plan(obs,{formation:true});
  assert.deepEqual(end(grouped,a),[9,1]);
  assert.equal(decision(grouped,'b').role,'formation');
  assert.ok(dist(end(grouped,b),end(grouped,a)) < dist(b.position,end(grouped,a)));
  const separate=createPlanner().plan(obs,{formation:false});
  assert.deepEqual(end(separate,b),[0,0]);
});

test('guard only dashes at a personally seen threat near the carrier and prioritizes healing', () => {
  const carrier=mouse('carrier',5,1,{pocket:{coins:1}}), guard=mouse('guard',5,2);
  const near=mouse('threat',8,2,{hp:20,seenBy:['guard']}), far=mouse('distant',1,-1,{hp:5,seenBy:['guard']});
  const opts={escort:true,exit:[11,1]};
  const decide=(own,enemy) => command(createPlanner().plan(arena([carrier,own],{enemy}),opts),'guard');
  assert.equal(decide(guard,[near]).target,'threat');
  assert.equal(decide(guard,[{...near,seenBy:['carrier']}]).target,undefined);
  assert.equal(decide(guard,[far]).target,undefined);
  assert.equal(decide({...guard,hp:30,pocket:{cheese:1}},[near]).heal,1);
});

test('escort assignments prefer a short connected corridor to a mouse across a wall', () => {
  const divider=[-1,0,1,2].map(y=>[5,y]);
  const obs=arena([mouse('carrier',6,1,{pocket:{coins:1}}),mouse('across',4,1),mouse('near',9,1),mouse('second',10,1)],{
    cells:cells.filter(([x,y])=>x!==5 || y===3),walls:[...walls,...divider],coins:[[2,1,1]]});
  const r=createPlanner().plan(obs,{exit:[15,1],escort:true});
  assert.equal(decision(r,'across').role,'collect');
  assert.deepEqual(r.decisions.filter(m=>m.role==='escort').map(m=>m.id).sort(),['near','second']);
});

test('a personal command can override or cancel an inherited command', () => {
  const a=mouse('a',2,1), b=mouse('b',8,1), c=mouse('c',12,0), d=mouse('d',15,0);
  const obs=arena([a,b,c,d],{coins:[[12,1,1],[15,1,1]]});
  const r=createPlanner().plan(obs,{command:'gather',mouseOrders:{c:{command:'coins'},d:{command:'auto'}}});
  assert.deepEqual(end(r,a),a.position);
  assert.equal(decision(r,'b').role,'gather');
  assert.equal(dist(end(r,b),a.position),1);
  assert.deepEqual(end(r,c),[12,1]);
  assert.equal(decision(r,'d').role,'collect');
});

test('split assigns different unexplored frontiers even when formation is enabled', () => {
  const line=Array.from({length:13},(_,i)=>[i,0]);
  const a=mouse('a',5,0), b=mouse('b',6,0);
  const obs=arena([a,b],{cells:line,walls:line.flatMap(([x])=>[[x,-1],[x,1]])});
  const r=createPlanner().plan(obs,{command:'split',formation:true});
  assert.deepEqual(r.decisions.map(d=>d.role),['split','split']);
  assert.equal(dist(decision(r,'a').target,decision(r,'b').target),12);
});

test('explore checks the open frontier while coins picks up a pile there and returns on the following turn', () => {
  const a=mouse('a',4,0), exit=[2,0], p=createPlanner();
  const obs=arena([a],{walls:walls.filter(([x,y])=>x!==8 || y!==-2),coins:[[4,1,1]]});
  assert.deepEqual(decision(p.plan(obs,{command:'explore',exit}),'a').target,[8,-1]);
  const collect=p.plan(obs,{command:'coins',exit});
  assert.deepEqual(end(collect,a),[4,1]);
  const loaded=mouse('a',4,1,{pocket:{coins:1}});
  const deliver=p.plan(arena([loaded],{turnNo:4,coins:[[5,1,5]]}),{command:'coins',exit});
  assert.deepEqual(end(deliver,loaded),exit);
  const leave=p.plan(arena([a],{turnNo:5,coins:[[4,1,2]]}),{command:'escape',exit});
  assert.deepEqual(end(leave,a),exit);
});

test('coin search turns at spawn when no corridor outside is visible yet', () => {
  const m=mouse('m',700,-30,{facing:'up'});
  const obs=arena([m],{cells:[m.position],spawns:[m.position],walls:[[700,-31],[699,-30],[701,-30]]});
  for (const options of [{command:'coins'},{escort:true}]) {
    assert.deepEqual(command(createPlanner().plan(obs,options),m.id),{id:'m',facing:'down'});
  }
});

test('fight takes a favourable non-lethal shot or turns to prepare the next personal dash', () => {
  const own=mouse('fighter',4,1), rival=mouse('rival',5,1,{hp:90,seenBy:['fighter'],facing:'right'});
  const options={mode:'cautious',command:'fight'};
  const r=createPlanner().plan(arena([own],{enemy:[rival]}),options);
  assert.equal(command(r,'fighter').target,'rival');
  const cooldown={...own,facing:'left',dashCooldown:2};
  const preparing=createPlanner().plan(arena([cooldown],{enemy:[rival]}),options);
  assert.equal(command(preparing,'fighter').facing,'right');
  assert.equal(command(preparing,'fighter').target,undefined);
});
