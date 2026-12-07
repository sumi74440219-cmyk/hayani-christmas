// The map: ground (with roads and fields painted on it), and every entity standing on it.
// Pure data + rules, no Phaser: the same class runs in the browser and in the Node tests.

import { initEntity } from './entities.js';

const N4 = [[0, -1], [1, 0], [0, 1], [-1, 0]];       // n, e, s, w neighbours (grid y-1, x+1, y+1, x-1)

export class World {
  /**
   * @param {object} data   result of loadGameData()
   * @param {object} level  one level JSON
   */
  constructor(data, level) {
    this.data = data;
    this.level = level;
    [this.W, this.H] = level.size;
    this.ents = new Map();          // id -> entity
    this.grid = new Int32Array(this.W * this.H);   // entity id per cell, 0 = empty
    this.nextId = 1;
    this.dirty = true;              // roads / fences / storage need a refresh before the next tick
    this.version = 0;               // bumps on every add/remove (renderer listens)
    this.groundVersion = 0;         // bumps when the ground changes (roads, fields)
    this.baseGround = level.ground.map(r => [...r]);   // what the level started with (roads are removed back to this)
    this.ground = level.ground.map(r => [...r]);       // current letters
    this.connected = new Uint8Array(this.W * this.H);  // road cells linked to the town hall
    this._terrain();
  }

  // ---------- ground ----------
  /** Recompute corner terrain, the kit tile of each cell and the buildable flags (cheap: maps are small). */
  _terrain() {
    const T = this.data.config.terrain, W = this.W, H = this.H;
    const cellT = (x, y) => T[this.ground[y][x]];
    // Terrain lives on cell corners (grid points). A corner takes the highest-priority terrain of the
    // up-to-4 cells around it, so a road spreads half a cell into the grass around it.
    const corner = [];
    for (let j = 0; j <= H; j++) {
      corner.push([]);
      for (let i = 0; i <= W; i++) {
        let best = null;
        for (const [cx, cy] of [[i - 1, j - 1], [i, j - 1], [i - 1, j], [i, j]]) {
          if (cx < 0 || cy < 0 || cx >= W || cy >= H) continue;
          const t = cellT(cx, cy);
          if (!best || t.priority > best.priority) best = t;
        }
        corner[j].push(best);
      }
    }
    this.corner = corner;
    const has = new Set(Object.keys(this.data.art.tiles));
    this.tile = []; this.buildable = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      this.tile.push([]);
      for (let x = 0; x < W; x++) {
        const c = { n: corner[y][x], e: corner[y][x + 1], s: corner[y + 1][x + 1], w: corner[y + 1][x] };
        this.tile[y].push(pickTile(c, has, cellT(x, y).name));
        this.buildable[y * W + x] = Object.values(c).every(t => t.buildable) ? 1 : 0;
      }
    }
    this.groundVersion++;
  }

  /** Paint one cell's ground letter (a road, a field). */
  setGround(x, y, ch) {
    if (this.ground[y][x] === ch) return;
    this.ground[y][x] = ch;
    this._terrain();
    this.dirty = true;
  }
  groundAt(x, y) { return this.inMap(x, y) ? this.ground[y][x] : null; }
  isRoad(x, y) { return this.inMap(x, y) && !!this.data.config.terrain[this.ground[y][x]].road; }
  isPaved(x, y) { return this.isRoad(x, y) && this.data.config.terrain[this.ground[y][x]].name === 'cobble'; }

  // ---------- queries ----------
  inMap(x, y) { return x >= 0 && y >= 0 && x < this.W && y < this.H; }
  entAt(x, y) { return this.inMap(x, y) ? this.ents.get(this.grid[y * this.W + x]) || null : null; }
  isBuildable(x, y) { return this.inMap(x, y) && this.buildable[y * this.W + x] === 1; }
  hall() { for (const e of this.ents.values()) if (e.kind === 'hall') return e; return null; }
  count(type, doneOnly = false) { let n = 0; for (const e of this.ents.values()) if (e.type === type && (!doneOnly || e.done)) n++; return n; }

  /**
   * Can `type` stand at (x, y)? Returns null when it can, else a short reason for the UI.
   */
  check(type, x, y) {
    const def = this.data.buildings[type];
    if (!def) return 'Unknown building';
    const [w, h] = def.size;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const cx = x + i, cy = y + j;
      if (!this.inMap(cx, cy)) return 'Outside the map';
      const e = this.entAt(cx, cy);
      if (def.kind === 'road') {
        if (e) return e.kind === 'node' || e.kind === 'scenery' ? 'Clear it first (Remove tool)' : 'Something is in the way';
        if (!this.data.config.terrain[this.ground[cy][cx]].roadable) return 'Can’t build a road here';
        continue;
      }
      if (!this.isBuildable(cx, cy)) return 'Can’t build on water';
      if (this.isRoad(cx, cy)) return 'That’s a road';
      if (e) return e.kind === 'node' || e.kind === 'scenery' ? 'Clear it first (Remove tool)' : 'Something is in the way';
    }
    return null;
  }

  // ---------- edits (no rule checks: Session does those) ----------
  add(type, x, y, extra = {}) {
    const def = this.data.buildings[type];
    const [w, h] = def.size;
    const ent = { id: this.nextId++, type, def, kind: def.kind, x, y, w, h, ...extra };
    initEntity(ent, this);
    this.ents.set(ent.id, ent);
    this._stamp(ent, ent.id);
    if (def.ground) {               // a farm paints its field under itself
      ent.groundWas = ent.groundWas || this.cells(ent).map(([cx, cy]) => this.ground[cy][cx]);
      for (const [cx, cy] of this.cells(ent)) this.ground[cy][cx] = def.ground;
      this._terrain();
    }
    this.dirty = true; this.version++;
    return ent;
  }
  remove(ent) {
    if (!this.ents.has(ent.id)) return;
    this._stamp(ent, 0);
    this.ents.delete(ent.id);
    if (ent.def.ground && ent.groundWas) {
      this.cells(ent).forEach(([cx, cy], i) => (this.ground[cy][cx] = ent.groundWas[i]));
      this._terrain();
    }
    this.dirty = true; this.version++;
  }
  _stamp(ent, v) {
    for (let j = 0; j < ent.h; j++) for (let i = 0; i < ent.w; i++) this.grid[(ent.y + j) * this.W + ent.x + i] = v;
  }
  /** Cells of an entity's footprint. */
  cells(ent) { const out = []; for (let j = 0; j < ent.h; j++) for (let i = 0; i < ent.w; i++) out.push([ent.x + i, ent.y + j]); return out; }
  /** Cells just outside a footprint's 4 edges (no diagonals). */
  rim(ent) {
    const out = [];
    for (let i = 0; i < ent.w; i++) out.push([ent.x + i, ent.y - 1], [ent.x + i, ent.y + ent.h]);
    for (let j = 0; j < ent.h; j++) out.push([ent.x - 1, ent.y + j], [ent.x + ent.w, ent.y + j]);
    return out.filter(([x, y]) => this.inMap(x, y));
  }

  // ---------- network ----------
  /**
   * Flood the road network from the town hall. Marks road cells in `connected`, sets ent.connected on every
   * building that touches a linked road (or doesn't need one), and picks fence pieces. Called after edits.
   */
  refresh() {
    const W = this.W, hall = this.hall();
    this.connected.fill(0);
    if (hall) {
      const queue = this.rim(hall).filter(([x, y]) => this.isRoad(x, y));
      for (const [x, y] of queue) this.connected[y * W + x] = 1;
      while (queue.length) {
        const [x, y] = queue.pop();
        for (const [dx, dy] of N4) {
          const nx = x + dx, ny = y + dy;
          if (this.isRoad(nx, ny) && !this.connected[ny * W + nx]) { this.connected[ny * W + nx] = 1; queue.push([nx, ny]); }
        }
      }
    }
    for (const e of this.ents.values()) {
      if (e.kind === 'hall') e.connected = true;
      else if (!e.def.road) e.connected = !!hall;
      else e.connected = !!hall && this.rim(e).some(([x, y]) => this.connected[y * W + x]);
      if (e.kind === 'fence') e.piece = this.fencePiece(e);
    }
    this.dirty = false;
  }

  /** Kit fence piece for a fence entity from its 4 neighbours (contents.json -> fence_join). */
  fencePiece(e) {
    const link = ['n', 'e', 's', 'w'].filter((_, k) => { const o = this.entAt(e.x + N4[k][0], e.y + N4[k][1]); return o && o.kind === 'fence'; }).join('');
    if (e.def.gate) return link === 'ns' || link === 'n' || link === 's' ? 'gate_y' : 'gate_x';
    return this.data.art.fences[link];
  }
}

/**
 * Kit tile for a cell from its 4 corner terrains: the pure tile, or a two-terrain Wang transition
 * `at_<base>_<over>_<corners>`. Three terrains in one cell have no tile in the kit, so the lowest terrain is
 * kept as base and every other corner is drawn as the highest one (a road meeting a field still looks right).
 */
function pickTile(c, has, fallback) {
  const ks = ['n', 'e', 's', 'w'];
  const mats = [...new Set(ks.map(k => c[k]))].sort((a, b) => a.priority - b.priority);
  if (mats.length === 1) return mats[0].name;
  const base = mats[0], over = mats[mats.length - 1];
  for (const [b, o] of [[base, over], [over, base]]) {
    const cs = ks.filter(k => (c[k] === base ? base : over) === o).join('');
    if (has.has(`at_${b.name}_${o.name}_${cs}`)) return `at_${b.name}_${o.name}_${cs}`;
  }
  // No transition for this pair (e.g. dirt next to cobble): show the stronger terrain.
  return has.has(over.name) ? over.name : fallback;
}
