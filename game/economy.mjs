const pointKey = p => Array.isArray(p) && Number.isSafeInteger(p[0]) && Number.isSafeInteger(p[1]) ? `${p[0]},${p[1]}` : null;
const distance = (a,b) => Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1]);
const coins = m => m.pocket?.coins || 0;
const cheese = m => m.pocket?.cheese || 0;
const coinCapacity = m => m.equipment?.belt ? 7 : 5;
const types = ['coins','bags','cheese','boots','belts','armors','caps'];

// A bag's DTO can contain zeroes even when picking it up yields coins. Learn
// only from consecutive observations of a successful arrival, without loose
// loot at that square or a capacity limit that could hide the entire pickup.
export class BagObservations {
  visits = 0;
  collected = 0;
  checked = new Map();
  previous = null;

  observe(arena) {
    const last=this.previous;
    if (last && last.round===arena.roundId && last.turn===arena.turnNo) return;
    if (last && (last.round!==arena.roundId || last.turn>arena.turnNo)) {
      this.visits=0; this.collected=0; this.checked.clear();
    }
    const bags=new Set((arena.bags || []).map(b=>pointKey(b?.position || b)).filter(Boolean));
    const mice=new Map((arena.mice || []).map(m=>[m.id,m]));
    if (last && last.round===arena.roundId && last.turn+1===arena.turnNo) {
      for (const move of arena.moves || []) {
        const before=last.mice.get(move.mouseId), now=mice.get(move.mouseId);
        if (!before || !now || move.action!=='move' || !move.steps || move.alive===false || coins(before)>=coinCapacity(before)) continue;
        const k=pointKey(now.position);
        if (k===pointKey(before.position) || !last.bags.has(k) || this.checked.has(k)) continue;
        // Don't turn two sightings of the same residual bag into two samples.
        if (bags.has(k) && coins(now)<coinCapacity(now)) this.checked.set(k,arena.turnNo);
        if (last.loose.has(k)) continue;
        this.visits++;
        this.collected+=Math.max(0,coins(now)-coins(before));
      }
    }
    if (this.checked.size) for (const p of arena.cells || []) {
      const k=pointKey(p);
      if (!bags.has(k)) this.checked.delete(k);
    }
    for (const result of arena.moves || []) if (result.alive===false && result.position) this.checked.delete(pointKey(result.position));
    const loose=new Set((arena.coins || []).map(pointKey));
    this.previous={round:arena.roundId,turn:arena.turnNo,bags,loose,mice};
  }

  estimatedCoins() {
    // A half coin is a search preference for an untried bag. Two prior
    // observations keep a single lucky pickup from diverting the entire team.
    return (1+this.collected)/(2+this.visits);
  }
}

const reasons = {coins:'Забрать монеты для доставки',bags:'Проверить скрытый груз мешка',
  cheese:'Запастись сыром для лечения',boots:'Сократить будущий путь сапогами',belts:'Увеличить вместимость кармана',
  armors:'Защититься от удара соперника',caps:'Прикрыться от ловушки'};

export function rateLoot(c,mouse,node,length,policy='balanced') {
  const {atlas,exit,field,stepsLeft,homeDistance}=c;
  const goods=node.goods;
  if (!goods) return null;
  const cargo=coins(mouse), room=coinCapacity(mouse)-cargo;
  const age=Math.max(0,atlas.observedTurn-goods.turn-1);
  if (policy==='greedy') return goods.coins && room>0 ? {value:15/((1+length)*(1+0.12*age)),reason:reasons.coins,type:'coins'} : null;
  const speed=mouse.speed || 5, out=Math.max(1,Math.ceil(length/speed));
  const direct=exit ? distance(node.pos,exit) : 0;
  if (out > stepsLeft || (exit && out+Math.ceil(direct/7)>stepsLeft)) return null;
  const onward=exit ? (field[node.i]>=0 ? field[node.i] : direct*1.5) : 0;
  const detour=exit ? Math.max(0,length+onward-homeDistance)/speed : 0;
  const returnTurns=Math.ceil(onward/speed);
  const threatened=!mouse.immunityTurns && !mouse.equipment?.armor && c.enemyApproach.has(pointKey(node.pos));
  const cost=(1+0.63*out+length*0.04+detour*(cargo ? 0.8 : 0.35)+returnTurns*0.08+
    (threatened ? (c.mode==='cautious' ? 6 : cargo ? 2 : 1) : 0))*(1+0.12*age);
  let best=null;
  for (const type of types) {
    if (!goods[type]) continue;
    let gain=0;
    if (type==='coins') gain=15*Math.min(room,goods.coins);
    else if (type==='bags') {
      if (!atlas.economy.checked.has(pointKey(node.pos))) gain=15*Math.min(room,atlas.economy.estimatedCoins());
    } else if (type==='cheese' && !cheese(mouse)) {
      // Support weights below are planner preferences. HP and gear have no
      // redemption value of their own. Only critical support interrupts a courier.
      const hp=mouse.hp ?? 100;
      if (hp<=50) gain=25+Math.min(12,3*cargo);
      else if (policy!=='courier') gain=hp<=75 ? 13 : 6;
    } else if (policy!=='courier') {
      if (type==='boots' && !mouse.equipment?.boots) {
        const horizon=exit ? onward : Math.min(stepsLeft,10)*speed;
        const saved=Math.max(0,Math.ceil(horizon/speed)-Math.ceil(horizon/(speed+2)));
        gain=5+Math.min(20,4*saved);
      }
      if (type==='belts' && !mouse.equipment?.belt) gain=cargo>=3 ? 16 : 6;
      if (type==='armors' && !mouse.equipment?.armor) gain=threatened ? 15+2*cargo : 5;
      if (type==='caps' && !mouse.equipment?.cap) gain=atlas.trapNodes?.size ? 13+2*cargo : 6;
    }
    if (gain>0 && (!best || gain/cost>best.value)) best={type,value:gain/cost,reason:reasons[type]};
  }
  return best;
}
