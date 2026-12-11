const offsets=[[0,-1],[1,0],[0,1],[-1,0]];
const facings=['up','right','down','left'];
const key=p=>p.join(',');
const distance=(p,q)=>Math.abs(p[0]-q[0])+Math.abs(p[1]-q[1]);

// Starting positions are only a sample of the room. The one-square margin
// permits crossing its unclassified floor. It is never published as spawn
// terrain or used to forbid entry to other mice.
export class SpawnRoom {
  known=new Set();
  exits=new Set();
  bounds=[Infinity,Infinity,-Infinity,-Infinity];
  constructor(center,tiles) {
    this.center=center;
    for (const p of tiles) this.include(p);
  }
  include(p) {
    this.known.add(key(p));
    this.bounds[0]=Math.min(this.bounds[0],p[0]);
    this.bounds[1]=Math.min(this.bounds[1],p[1]);
    this.bounds[2]=Math.max(this.bounds[2],p[0]);
    this.bounds[3]=Math.max(this.bounds[3],p[1]);
  }
  connectSpawnTiles(atlas) {
    // A previous expedition may have found this door from the forbidden side.
    // Follow only touching, observed spawn tiles from this room's residents.
    // Set iteration also visits tiles added along a multi-cell doorway.
    for (const cell of this.known) {
      const node=atlas.points.get(cell);
      if (!node) continue;
      for (const id of node.near) {
        if (id<0) continue;
        const pos=atlas.nodes[id].pos, next=key(pos);
        if (atlas.spawns.has(next) && !this.known.has(next) && !this.exits.has(next)) this.include(pos);
      }
    }
  }
  near(p) {
    const [x1,y1,x2,y2]=this.bounds;
    return p[0]>=x1-1 && p[0]<=x2+1 && p[1]>=y1-1 && p[1]<=y2+1;
  }
  outsideDistance(p) {
    const [x1,y1,x2,y2]=this.bounds;
    return Math.max(x1-p[0],p[0]-x2,0)+Math.max(y1-p[1],p[1]-y2,0);
  }
}

export function clearSpawnDoor(c,mouse,start,room) {
  if (!room || c.waypoint) return null;
  const present=room.outsideDistance(mouse.position), clearance=c.squadSize+1;
  if (present>=clearance) return null;
  let best=null, bestCost=Infinity;
  for (let j=1;j<c.search.length;j++) {
    const id=c.search.queue[j], n=c.atlas.nodes[id], walk=c.search.dist[id];
    if (walk>clearance+(mouse.speed || 5)) break;
    const outside=room.outsideDistance(n.pos);
    if (outside<=present || c.atlas.spawnIds.has(id) || c.blocked.has(key(n.pos)) ||
        (c.exit && !c.homeAllowed && !distance(n.pos,c.exit))) continue;
    const cost=Math.max(0,clearance-outside)*2+walk;
    if (cost<bestCost) {
      bestCost=cost;
      best={id,role:'depart',reason:'Освободить проход для мышей на старте'};
    }
  }
  return best;
}

export function spawnDeparture(c,mouse,start,room) {
  const {atlas,search,blocked}=c, speed=mouse.speed || 5;
  if (!room || (c.waypoint && room.near(c.waypoint))) return null;
  let best=null, bestCost=Infinity, scan=null, scanCost=Infinity;
  for (let j=0;j<search.length;j++) {
    const id=search.queue[j], node=atlas.nodes[id], k=key(node.pos), walk=search.dist[id];
    if (best && walk>speed+bestCost+1) break;
    if (blocked.has(k) || (c.exit && !c.homeAllowed && !distance(c.exit,node.pos))) continue;
    const confirmed=room.exits.has(k);
    if (walk && (confirmed || !room.near(node.pos)) && !atlas.spawnIds.has(id)) {
      // Step beyond a narrow doorway when possible, leaving separate landing
      // cells for the mice behind us. Prefer the shortest useful first leg.
      const cost=Math.abs(walk-speed) + (confirmed ? -1 : 0);
      if (cost<bestCost) {
        bestCost=cost;
        best={id,role:'depart',reason:confirmed ? 'Выйти со старта через проверенный проход' : 'Покинуть стартовую зону до потери HP'};
      }
      continue;
    }
    if (best || !node.unknown) continue;
    for (let d=0;d<4;d++) {
      if (node.near[d]>=0) continue;
      const p=[node.pos[0]+offsets[d][0],node.pos[1]+offsets[d][1]], next=key(p);
      if (!p.every(Number.isSafeInteger) || atlas.wallSet.has(next) || blocked.has(next) || atlas.failedProbes.get(next)>=atlas.observedTurn) continue;
      const cost=walk + (distance(p,room.center)>distance(node.pos,room.center) ? 0 : 2) + Math.min(5,node.stops)*0.2;
      if (cost>=scanCost) continue;
      scanCost=cost;
      scan={id,role:'depart',reason:'Осмотреть границу стартовой зоны'};
      if (id===start.i) {
        if (node.looked & (1<<d)) {
          scan.probe=p;
          scan.reason='Проверить выход со старта одним шагом';
        } else scan.facing=facings[d];
      }
    }
  }
  return best || scan;
}
