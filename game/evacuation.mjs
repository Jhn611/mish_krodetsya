import {searchAim,establishedPassage,protectivePickup} from './survey.mjs';

const directions = [[0,-1],[1,0],[0,1],[-1,0]];
const headings = ['up','right','down','left'];
const distance = (a,b) => Math.abs(a[0]-b[0]) + Math.abs(a[1]-b[1]);
const radius = (p,center) => Math.hypot(p[0]-center[0],p[1]-center[1]);

// Spawn zones lie on the rim. Fit a circle only when the observed starts span
// different sides; nearby or nearly collinear samples give unstable centres.
export function spawnCenter(sites) {
  if (sites.length < 3) return null;
  const mean = [0,0];
  for (const p of sites) { mean[0] += p[0]/sites.length; mean[1] += p[1]/sites.length; }
  let xx=0, xy=0, yy=0, xb=0, yb=0;
  for (const p of sites) {
    const x=p[0]-mean[0], y=p[1]-mean[1], b=(x*x+y*y)/2;
    xx+=x*x; xy+=x*y; yy+=y*y; xb+=x*b; yb+=y*b;
  }
  const det=xx*yy-xy*xy;
  if (det <= 0.035*(xx+yy)**2) return null;
  const center=[mean[0]+(xb*yy-yb*xy)/det, mean[1]+(yb*xx-xb*xy)/det];
  const radii=sites.map(p=>Math.hypot(p[0]-center[0],p[1]-center[1]));
  if (Math.max(...radii)-Math.min(...radii) > Math.max(4,Math.min(...radii)*0.12)) return null;
  return center.map(Math.round);
}

// Evaluate only reachable, observed floor. A frontier can require a turn in
// place. Revisiting that heading cannot reveal anything until the map changes.
export function opening(atlas,n,goal,range=distance) {
  if (!n.unknown) return null;
  let best=null;
  for (let i=0;i<4;i++) {
    if (n.near[i]>=0 || (n.looked & (1<<i))) continue;
    const p=[n.pos[0]+directions[i][0], n.pos[1]+directions[i][1]];
    if (atlas.wallSet.has(p.join(',')) || atlas.spawns.has(p.join(','))) continue;
    const remaining=range(p,goal);
    if (!best || remaining < best.remaining) best={facing:headings[i],remaining};
  }
  return best;
}

export function evacuationGoal(c,m,start) {
  const {atlas,search,exit,field,midpoint,stepsLeft,claimed,pois} = c;
  const aim=c.survey ? searchAim(c,m) : exit || midpoint;
  if (!aim) return null;
  const speed=m.speed || 5, direct=exit && atlas.points.get(exit.join(','));
  const reached=direct && search.has(direct.i);
  const capped=search.length===search.queue.length && search.queue.length<atlas.nodes.length;
  const knownLength=reached ? search.dist[direct.i] : c.detourLength ?? (capped && field[start.i]>=0 ? field[start.i] : Infinity);
  const history=atlas.histories.get(m.id);
  const cautious=c.mode==='cautious';
  const shortcutBudget=cautious ? 1 : 3;
  const directGoal=reached && {id:direct.i,role:'evacuate',reason:'Дойти по кратчайшему разведанному безопасному пути'};
  const knownRoute=Number.isFinite(knownLength);
  const urgent=knownRoute && (knownLength <= speed*3 || history.shortcutTurns >= shortcutBudget ||
      stepsLeft <= Math.ceil(knownLength/speed)+c.squadSize+shortcutBudget);
  if (directGoal && urgent) return directGoal;
  if (c.survey && !knownRoute) {
    const supply=protectivePickup(c,m,start,aim);
    if (supply) return supply;
    const passage=establishedPassage(c,m);
    if (passage) return passage;
  }
  // Along a circle the Manhattan distance can fall for dozens of steps while
  // the mouse moves farther from the centre. Only the approach uses maze steps.
  // If the two rings fit within the existing three-move shortcut budget,
  // local frontier search can cover that gap without a ring-scale heading.
  const searchRings=c.survey && c.rings && !exit && c.rings.outer.radius-c.rings.inner.radius>speed*3;
  const range=searchRings ? radius : distance;
  const initial=range(start.pos,aim);
  let best=null, viaField=null;
  for (let j=0;j<search.length;j++) {
    const id=search.queue[j], n=atlas.nodes[id], length=search.dist[id];
    if (atlas.spawnIds.has(id)) continue;
    if (capped && exit && !reached && field[id]>=0 && field[id]<field[start.i]) {
      const cost=length+field[id];
      if (!viaField || cost<viaField.cost || (cost===viaField.cost && field[id]<viaField.remaining)) {
        viaField={id,cost,remaining:field[id],role:'evacuate',reason:'Приблизиться по разведанному маршруту к выходу'};
      }
    }
    if (urgent || claimed.has(id) || (n.i !== start.i && c.blocked?.has(n.pos.join(',')))) continue;
    const remaining=range(n.pos,aim);
    const probe=!exit && !n.stops && remaining <= Math.max(speed*2,Math.floor(initial/8)) &&
      (!c.survey?.closed[id] || remaining<=speed);
    const open=opening(atlas,n,aim,range);
    if (!open && !probe) continue;
    const progress=initial-remaining;
    if (knownRoute && (!open || length > speed*3 || progress < 0 || open.remaining>=remaining ||
        length+1+open.remaining*1.5+speed*(cautious ? 5 : 3) >= knownLength)) continue;
    // The field estimates distance along corridors. In fog, inspect a nearby
    // junction first: a cheap Manhattan gain far along the ring is misleading.
    // A judge/captain-confirmed destination deserves a stronger heading than a
    // centre inferred from partial geometry. Still charge the entire approach.
    const weight=exit && !knownRoute ? 2.7 : 1.35;
    let cost=length + (open && !probe ? open.remaining+1 : remaining)*weight;
    // Give a short inward branch a chance against side openings on the ring.
    // Cap the extra benefit at two moves so a distant lead cannot dominate.
    if (searchRings) cost-=weight*Math.min(speed*2,Math.max(0,progress));
    cost += Math.min(n.stops,4)*speed*0.6;
    if (!probe && open.remaining>remaining) cost+=speed;
    if (probe && remaining <= speed) cost-=speed*2;
    if (c.survey) cost+=c.survey.cost(m,n);
    else for (const p of pois) if (distance(n.pos,p)<=speed) cost+=speed;
    if (!best || cost<best.cost) {
      best={id,cost,role:'explore',reason:knownRoute ? 'Проверить близкий срез длинного обхода к выходу' :
        probe ? 'Проверить клетку около предполагаемого центра' : 'Проверить ближайший перспективный проход к выходу',
        facing:!length && open ? open.facing : undefined,shortcut:knownRoute,survey:!!c.survey};
    }
  }
  return best || directGoal || viaField;
}
