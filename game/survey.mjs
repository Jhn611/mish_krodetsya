const key=p=>p.join(',');
const taxi=(a,b)=>Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1]);
const radius=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const degree=n=>n.near.reduce((count,id)=>count+Number(id>=0),0);

// Peel fully observed leaf corridors, stopping at each opening into fog. The
// mask is invalidated whenever new floor or walls change the observed graph.
function closedBranches(nodes) {
  const remaining=Uint8Array.from(nodes,degree), closed=new Uint8Array(nodes.length), queue=[];
  for (const n of nodes) if (!n.unknown && remaining[n.i]<=1) {closed[n.i]=1;queue.push(n.i);}
  for (let j=0;j<queue.length;j++) for (const id of nodes[queue[j]].near) {
    if (id<0 || closed[id]) continue;
    if (--remaining[id]<=1 && !nodes[id].unknown) {closed[id]=1;queue.push(id);}
  }
  return closed;
}

// Reserve the actual corridor, all the way to the first junction in either
// direction. Nearby cells behind a wall do not inherit this reservation.
function reserveSegment(nodes,start) {
  const costs=new Map([[start,9]]);
  if (degree(nodes[start])<=2) {
    const queue=[start];
    for (let j=0;j<queue.length;j++) for (const id of nodes[queue[j]].near) {
      if (id<0 || costs.has(id) || degree(nodes[id])>2) continue;
      costs.set(id,8);queue.push(id);
    }
  }
  const queue=[start], seen=new Set(queue), depth=[0];
  for (let j=0;j<queue.length;j++) {
    if (depth[j]>=6) continue;
    for (const id of nodes[queue[j]].near) if (id>=0 && !seen.has(id)) {
      seen.add(id);queue.push(id);depth.push(depth[j]+1);
      costs.set(id,Math.max(costs.get(id)||0,6-depth[j]));
    }
  }
  return costs;
}

export class Survey {
  assignments=new Map();
  trapHits=new Map();
  passages=new Map();
  deferred=new Map();
  begin(atlas,mice,squad,rings) {
    this.atlas=atlas;
    if (this.floors!==atlas.nodes.length || this.wallCount!==atlas.walls.length) {
      this.closed=closedBranches(atlas.nodes);
      this.floors=atlas.nodes.length;this.wallCount=atlas.walls.length;
    }
    const present=new Set(mice.map(m=>m.id));
    this.reserved=new Map();
    for (const [id,d] of this.deferred) if (d.until<atlas.observedTurn) this.deferred.delete(id);
    for (const [owner,task] of this.assignments) {
      const n=atlas.nodes[task.id];
      if (!present.has(owner) || !n || (!n.unknown && n.stops) || atlas.observedTurn-task.turn>2) {
        this.assignments.delete(owner);
      } else if (atlas.observedTurn-task.progressTurn>=5) {
        this.deferred.set(task.id,{cells:reserveSegment(atlas.nodes,n.i),until:atlas.observedTurn+8});
        this.assignments.delete(owner);
      } else this.reserved.set(owner,reserveSegment(atlas.nodes,n.i));
    }
    for (const [k,v] of this.trapHits) if (atlas.observedTurn-v.turn>40) this.trapHits.delete(k);
    if (!rings || (this.center && taxi(this.center,rings.center)>5)) this.passages.clear();
    this.center=rings?.center;
    if (rings) for (const m of squad) {
      const r=radius(m.position,rings.center), previous=this.passages.get(m.id);
      if (r<=rings.inner.radius+(m.speed||5) && (!previous || r<=previous.radius ||
          atlas.observedTurn-previous.turn>30)) {
        this.passages.set(m.id,{pos:m.position,radius:r,turn:atlas.observedTurn});
      }
    }
    for (const [k,v] of this.passages) if (atlas.observedTurn-v.turn>70) this.passages.delete(k);
  }
  recordTrapHits(arena) {
    for (const m of arena.moves || []) {
      const event=(arena.trapEvents || []).find(e=>e.mouseId===m.mouseId && ['hatch','ball'].includes(e.type));
      // The jury can report a nonfatal hit only in moves, without a trap type.
      // Its location matters to the whole squad before the first fatal return.
      if (m.reason!=='trap' && !event) continue;
      // Identified nonfatal hits already use the hatch timer or the moving
      // ball prediction. A second ban would outlast that specific evidence.
      if (event && m.alive!==false) continue;
      const pos=event?.position || m.position;
      if (!Array.isArray(pos) || !Number.isSafeInteger(pos[0]) || !Number.isSafeInteger(pos[1])) continue;
      const k=key(pos), previous=this.trapHits.get(k);
      this.trapHits.set(k,{pos,turn:arena.turnNo,type:event?.type,
        count:1+(previous && arena.turnNo-previous.turn<=40 ? previous.count : 0)});
    }
  }
  forbidRecentHits(forbidden,atlas) {
    for (const [k,v] of this.trapHits) {
      const age=atlas.observedTurn-v.turn;
      if (v.type==='hatch' && age<5) continue; // its observed trigger buys five full safe turns
      const avoidFor=v.type==='ball' ? 3 : Math.min(22,7+4*v.count);
      if (age>=avoidFor) continue;
      const n=atlas.points.get(k);
      if (n) forbidden.add(n.i);
    }
  }
  cost(mouse,node) {
    let cost=0;
    for (const [owner,group] of this.reserved) if (owner!==mouse.id) cost+=group.get(node.i)||0;
    for (const region of this.deferred.values()) cost+=region.cells.get(node.i)||0;
    if (this.assignments.get(mouse.id)?.id===node.i) cost-=2;
    for (const v of this.trapHits.values()) {
      const d=taxi(v.pos,node.pos);
      if (d<=4) cost+=(5-d)*Math.min(2,v.count)*(1-(this.atlas.observedTurn-v.turn)/41);
    }
    return cost;
  }
  assign(mouse,id,steps) {
    const last=this.assignments.get(mouse.id), turn=this.atlas.observedTurn;
    const improved=!last || last.id!==id || steps<last.steps;
    this.assignments.set(mouse.id,{id,turn,progressTurn:improved ? turn : last.progressTurn,steps:improved ? steps : last.steps});
    this.reserved.set(mouse.id,reserveSegment(this.atlas.nodes,id));
  }
}

export function protectivePickup(c,m,start,aim) {
  if (c.stepsLeft<=3) return null;
  const wantsCap=!m.equipment?.cap;
  const wantsCheese=!m.pocket?.cheese && m.hp<=75;
  if (!wantsCap && !wantsCheese) return null;
  const speed=m.speed || 5;
  let best=null,bestCost=Infinity;
  for (let j=1;j<c.search.length;j++) {
    const id=c.search.queue[j], node=c.atlas.nodes[id], walk=c.search.dist[id];
    if (walk>speed) break;
    if (!node.goods || c.claimed.has(id) || c.blocked.has(key(node.pos)) ||
        c.atlas.observedTurn-node.goods.turn>2) continue;
    const heal=wantsCheese && node.goods.cheese;
    if (!heal && !(wantsCap && node.goods.caps)) continue;
    const detour=walk+taxi(node.pos,aim)-taxi(start.pos,aim);
    if (detour>speed && !(heal && m.hp<=50)) continue;
    const cost=walk+detour-(heal && m.hp<=50 ? speed : 0);
    if (cost<bestCost) {
      bestCost=cost;
      best={id,role:'collect',reason:heal ? 'Взять доступный сыр для раненого разведчика' : 'Подобрать кепку по пути к неразведанному проходу'};
    }
  }
  return best;
}

// Early in a round a single spawn cannot determine the centre. A teammate's
// confirmed route out of that peripheral room gives a tentative inward
// bearing. The bearing only guides exploration, it never establishes a tile.
export function searchAim(c,m) {
  if (c.exit || c.rings) return c.exit || c.rings.center;
  const room=c.atlas.histories.get(m.id)?.departedRoom;
  if (!room?.exits.size) return c.midpoint;
  let x=0,y=0;
  for (const k of room.exits) {
    const p=c.atlas.points.get(k)?.pos;
    if (!p) continue;
    const dx=p[0]-room.center[0], dy=p[1]-room.center[1], len=Math.hypot(dx,dy);
    if (len) {x+=dx/len;y+=dy/len;}
  }
  const norm=Math.hypot(x,y);
  if (norm<room.exits.size*0.6) return c.midpoint;
  const depth=taxi(c.midpoint,room.center);
  const ahead=Math.max((m.speed||5)*3,depth*1.15);
  return [Math.round(room.center[0]+ahead*x/norm),Math.round(room.center[1]+ahead*y/norm)];
}

export function establishedPassage(c,m) {
  const {rings,search}=c;
  if (!rings) return null;
  const current=radius(m.position,rings.center), speed=m.speed || 5;
  // An entrance on a wide ring can require a long walk around the arc.
  const detourFactor=rings.outer.radius-rings.inner.radius>speed*3 ? 3.5 : 2;
  let best=null, bestCost=Infinity;
  for (const passage of c.survey.passages.values()) {
    const inner=radius(passage.pos,rings.center), gain=current-inner;
    if (inner>rings.inner.radius+speed || gain<Math.max(speed*2,rings.inner.radius*0.2)) continue;
    const n=c.atlas.points.get(key(passage.pos));
    if (!n || !search.has(n.i)) continue;
    const distance=search.dist[n.i];
    if (distance<=speed || distance>gain*detourFactor+speed*2 ||
        Math.ceil(distance/speed)>c.stepsLeft || distance>=bestCost) continue;
    bestCost=distance;
    best={id:n.i,role:'regroup',reason:'Пройти к внутреннему кольцу по открытому товарищем коридору'};
  }
  return best;
}
