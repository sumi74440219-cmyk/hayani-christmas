// Behaviour per entity kind. An entity is a plain object { id, type, def, kind, x, y, w, h, ... } made by
// World.add(); initEntity() gives it the fields its kind needs. The update functions are called by
// Simulation.step() with the fixed tick dt.
//
//   hall, house, storage   built in 3 stages, then just exist (the Town reads them)
//   gatherer               workers walk to nodes (trees, rocks) in range, work, carry the goods home
//   farm                   the crop grows while farmers work; a harvest adds food
//   amenity, decor         make nearby houses happier (markets also earn gold while staffed)
//   node                   a tree or rock with an amount left; used-up trees regrow from their stump
//   scenery, fence, road   just there

/** Build stage from build progress 0..1: 1 = foundation, 2 = half built, 3 = finished. */
export const stageOf = (ent) => (ent.done ? 3 : ent.progress < 0.5 ? 1 : 2);

const total = obj => Object.values(obj || {}).reduce((a, b) => a + b, 0);

export function initEntity(ent, world) {
  const def = ent.def;
  if (ent.done === undefined) ent.done = def.buildTime <= 0;
  if (ent.progress === undefined) ent.progress = ent.done ? 1 : 0;
  ent.stage = stageOf(ent);
  ent.staff = 0;
  ent.connected = false;
  switch (def.kind) {
    case 'house': ent.residents = ent.residents || 0; ent.happy = world.data.config.happiness.base; ent.why = []; break;
    case 'gatherer': ent.crew = []; break;
    case 'farm': ent.grow = ent.grow || 0; ent.crew = []; break;
    case 'node': if (ent.amount === undefined) ent.amount = total(def.yield); ent.claimed = 0; ent.regrowT = ent.regrowT || 0; break;
  }
}

/** Distance in cells between two footprints, counted like a king moves (1 = next to each other). */
export function gap(a, b) {
  const dx = Math.max(0, a.x - (b.x + b.w - 1), b.x - (a.x + a.w - 1));
  const dy = Math.max(0, a.y - (b.y + b.h - 1), b.y - (a.y + a.h - 1));
  return Math.max(dx, dy);
}

/** Where workers leave and enter a building: the middle of its south-west edge (the front on screen). */
export const door = e => [e.x + e.w / 2, e.y + e.h];

// ---------- gatherers ----------
/**
 * Woodcutters and quarries. Each staffed worker loops: pick the nearest node in range that still has
 * something left (reserving what it will carry) -> walk -> work -> walk home -> add to the stock.
 */
export function updateGatherer(ent, sim, dt) {
  const def = ent.def, town = sim.town, world = sim.world, speed = world.data.config.walkSpeed;
  syncCrew(ent);
  for (const w of ent.crew) {
    if (w.state === 'idle' || w.state === 'full' || w.state === 'none') {
      if (town.room(def.gather) <= 0) { w.state = 'full'; continue; }
      const node = findNode(ent, world);
      if (!node) { w.state = 'none'; continue; }
      const take = Math.min(def.carry, node.amount - node.claimed);
      node.claimed += take;
      const from = door(ent), to = standPoint(node, from);
      Object.assign(w, { state: 'out', node, take, from, to, t: 0, len: Math.hypot(to[0] - from[0], to[1] - from[1]) });
    } else if (w.state === 'out') {
      w.t += dt * speed;
      if (w.t >= w.len) { w.state = 'work'; w.t = 0; }
    } else if (w.state === 'work') {
      w.t += dt;
      if (w.t >= def.workTime) {
        const node = w.node, alive = world.ents.has(node.id);
        w.carry = alive ? Math.min(w.take, node.amount) : 0;
        if (alive) {
          node.amount -= w.carry; node.claimed = Math.max(0, node.claimed - w.take);
          sim.emit('chop', { ent, node });
          if (node.amount <= 0) depleteNode(node, sim);
        }
        w.node = null; w.state = 'back'; w.t = 0;
      }
    } else if (w.state === 'back') {
      w.t += dt * speed;
      if (w.t >= w.len) {
        const n = town.add(def.gather, w.carry);
        if (n > 0) sim.emit('gather', { ent, res: def.gather, n });
        w.carry = 0; w.state = 'idle';
      }
    }
  }
}

/** Grow or shrink the crew to the number of staffed workers, giving back reserved node amounts. */
function syncCrew(ent) {
  while (ent.crew.length < ent.staff) ent.crew.push({ state: 'idle', t: 0, carry: 0 });
  while (ent.crew.length > ent.staff) {
    const w = ent.crew.pop();
    if (w.node && (w.state === 'out' || w.state === 'work')) w.node.claimed = Math.max(0, w.node.claimed - w.take);
  }
}

function findNode(ent, world) {
  const res = ent.def.gather, [dx, dy] = door(ent);
  let best = null, bestD = Infinity;
  for (const n of world.ents.values()) {
    if (n.kind !== 'node' || !n.def.yield || !n.def.yield[res] || n.amount - n.claimed <= 0) continue;
    if (gap(ent, n) > ent.def.radius) continue;
    const d = Math.hypot(n.x + 0.5 - dx, n.y + 0.5 - dy);
    if (d < bestD) { best = n; bestD = d; }
  }
  return best;
}

/** A spot just in front of a node, on the side facing the worker's building. */
function standPoint(node, from) {
  const cx = node.x + 0.5, cy = node.y + 0.5, d = Math.hypot(from[0] - cx, from[1] - cy) || 1;
  return [cx + (from[0] - cx) / d * 0.45, cy + (from[1] - cy) / d * 0.45];
}

/** A node ran out: trees turn into a stump that regrows, everything else disappears. */
export function depleteNode(node, sim) {
  node.amount = 0;
  if (node.def.regrow) { node.regrowT = 0; sim.world.version++; }
  else { sim.world.remove(node); }
  sim.emit('deplete', { ent: node });
}

export function updateNode(node, sim, dt) {
  if (node.amount > 0 || !node.def.regrow) return;
  node.regrowT += dt;
  if (node.regrowT >= node.def.regrow) {
    node.amount = total(node.def.yield); node.regrowT = 0; node.claimed = 0;
    sim.world.version++;
    sim.emit('regrow', { ent: node });
  }
}

// ---------- farms ----------
/**
 * The crop grows by dt / growTime at full staff (slower with fewer farmers). When ripe it is harvested as soon as
 * the granary has room. Farm workers only exist for the renderer (they walk along the rows).
 */
export function updateFarm(ent, sim, dt) {
  const def = ent.def;
  while (ent.crew.length < ent.staff) ent.crew.push({ t: Math.random() * 10 });
  ent.crew.length = ent.staff;
  if (!ent.staff) return;
  for (const w of ent.crew) w.t += dt;
  if (ent.grow < 1) ent.grow = Math.min(1, ent.grow + dt / def.growTime * ent.staff / def.workers);
  if (ent.grow >= 1 && sim.town.room('food') > 0) {
    const n = sim.town.add('food', def.yield);
    ent.grow = 0;
    sim.emit('harvest', { ent, res: 'food', n });
  }
}

// ---------- markets ----------
export function updateAmenity(ent, sim, dt) {
  if (ent.def.goldPerMin && ent.staff) sim.town.add('gold', ent.def.goldPerMin / 60 * dt * ent.staff / ent.def.workers);
}
