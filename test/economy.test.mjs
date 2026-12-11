import test from 'node:test';
import assert from 'node:assert/strict';
import { BagObservations, rateLoot } from '../game/economy.mjs';
import { createPlanner } from '../game/strategy.mjs';

const mouse=(x,coins=0,more={})=>({id:'ours',position:[x,0],hp:100,facing:'right',speed:5,pocket:{coins,cheese:0},equipment:{},...more});
const cells=Array.from({length:24},(_,x)=>[x,0]);
const at=(turnNo,mice,rest={})=>({roundId:'economy-test',turnNo,mice,cells,...rest});
const bag=x=>({position:[x,0],coins:0,cheese:0,boots:0,belt:0,armor:0,cap:0});
const moved={mouseId:'ours',action:'move',steps:1,alive:true};

test('hidden bags learn from stops: zero, two and one coins, irrespective of the DTO counters',()=>{
  const history=new BagObservations();
  history.observe(at(1,[mouse(0)],{bags:[bag(1),bag(2),bag(3)]}));
  for (const [x,count] of [[1,0],[2,2],[3,3]]) {
    const snapshot=at(x+1,[mouse(x,count)],{bags:[bag(1),bag(2),bag(3)],moves:[moved]});
    history.observe(snapshot); history.observe(snapshot);
  }
  assert.deepEqual([history.visits,history.collected,history.estimatedCoins()],[3,3,0.8]);
  assert.ok(history.checked.has('3,0'));
  history.observe(at(5,[mouse(3,3)],{bags:[]}));
  assert.equal(history.checked.size,0);
  history.observe({...at(1,[mouse(0)]),roundId:'new'});
  assert.equal(history.visits,0);
});

test('missed turns, cancelled moves, mixed piles and full pockets cannot measure hidden bag yield',()=>{
  for (const [next,initialCoins,extra,moves] of [[3,0,{},[moved]],[2,0,{},[]],[2,0,{coins:[[1,0]]},[moved]],[2,5,{},[moved]]]) {
    const history=new BagObservations();
    history.observe(at(1,[mouse(0,initialCoins)],{bags:[bag(1)],...extra}));
    history.observe(at(next,[mouse(1,initialCoins)],{moves}));
    assert.equal(history.visits,0);
  }
});

test('a bag can still contain coins after filling the first carrier’s remaining slot',()=>{
  const history=new BagObservations();
  history.observe(at(1,[mouse(0,4)],{bags:[bag(1)]}));
  history.observe(at(2,[mouse(1,5)],{bags:[bag(1)],moves:[moved]}));
  assert.equal(history.collected,1);
  assert.equal(history.checked.has('1,0'),false);
});

test('a nearby hidden bag can justify the stop compared with a remote single coin',()=>{
  const options={command:'coins'};
  const obs=at(1,[mouse(0)],{coins:[[19,0]],bags:[bag(1)]});
  const r=createPlanner().plan(obs,options);
  assert.deepEqual(r.command.mice[0].path,[[1,0]]);
  assert.match(r.decisions[0].reason,/мешка/);
  const better=createPlanner().plan({...obs,coins:[[3,0,3]]},options);
  assert.deepEqual(better.decisions[0].target,[3,0]);
});

test('capacity, route, danger, support and equipment have different economic effects',()=>{
  const atlas={observedTurn:4,economy:new BagObservations()};
  const c={atlas,exit:[15,0],field:[10],stepsLeft:100,homeDistance:15,enemyApproach:new Set(),mode:'balanced'};
  const n=(goods)=>({i:0,pos:[5,0],goods:{turn:4,...goods}});
  const a=mouse(0,4), full=mouse(0,5);
  assert.equal(rateLoot(c,full,n({coins:2}),5),null);
  assert.equal(rateLoot(c,a,n({coins:1}),5).value,rateLoot(c,a,n({coins:4}),5).value);
  const ready=rateLoot(c,a,n({coins:1}),5).value;
  assert.ok(rateLoot({...c,mode:'cautious',enemyApproach:new Set(['5,0'])},a,n({coins:1}),5).value<ready);
  assert.equal(rateLoot({...c,stepsLeft:2},a,n({coins:1}),5),null);
  assert.equal(rateLoot(c,mouse(0),n({cheese:1}),5,'courier'),null);
  assert.equal(rateLoot(c,mouse(0,0,{hp:35}),n({cheese:1}),5,'courier').type,'cheese');
  assert.equal(rateLoot(c,mouse(0,0,{equipment:{boots:1}}),n({boots:1}),5),null);
  assert.ok(rateLoot({...c,field:[45]},mouse(0),n({boots:1}),5).value>0);
});

test('a remote guard keeps hunting when the single coin is several turns away',()=>{
  const carrier=mouse(16,1,{id:'carrier'});
  const r=createPlanner().plan(at(1,[mouse(0),carrier],{coins:[[1,0,1]]}),{escort:true,exit:[21,0]});
  assert.equal(r.decisions.find(d=>d.id==='ours').role,'collect');
  assert.equal(r.decisions.find(d=>d.id==='carrier').role,'evacuate');
});
