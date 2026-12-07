// One play-through of one scenario: the rules layer between the player (UI or a test script) and the simulation.
// Costs, building and removing, roads, clearing trees and rocks, undo, goals, stars, and a JSON snapshot for saving.
// No Phaser or DOM in here, so tests/run-levels.mjs can drive it headless.

import { World } from '../sim/World.js';
import { Simulation } from '../sim/Simulation.js';

export class Session {
  /**
   * @param {object} data        loadGameData() result
   * @param {number} levelIndex  0-based index into data.levels
   */
  constructor(data, levelIndex) {
    this.data = data;
    this.levelIndex = levelIndex;
    this.level = data.levels[levelIndex];
    this.world = new World(data, this.level);
    this.sim = new Simulation(this.world, this.level.start, (t, p) => this.emit(t, p));
    this.town = this.sim.town;
    this.won = false;
    this.stars = 0;
    this.undoStack = [];
    this._group = null;
    this._listeners = [];
    this._acc = 0;
    this._goalClock = 0;
    const N = data.config.nature;
    (this.level.nature || []).forEach((r, y) => [...r].forEach((ch, x) => { if (N[ch]) this.world.add(N[ch], x, y, { fromLevel: true }); }));
    for (const o of this.level.objects) {      // pre-placed buildings are finished and can't be removed; nodes and scenery can
      const def = data.buildings[o.type], nature = def.kind === 'node' || def.kind === 'scenery';
      this.world.add(o.type, o.x, o.y, { fromLevel: true, locked: !nature && !o.removable, ...(def.buildTime ? { done: o.done !== false } : {}) });
    }
    this.sim.refresh();
  }

  // ---------- events ----------
  /** Listen to 'build', 'remove', 'road', 'stage', 'finish', 'gather', 'harvest', 'chop', 'deplete', 'regrow', 'win', 'error'. */
  on(fn) { this._listeners.push(fn); return () => (this._listeners = this._listeners.filter(f => f !== fn)); }
  emit(type, payload = {}) {
    if (type === 'build' || type === 'remove' || type === 'road') this.sim.refresh();
    for (const f of this._listeners) f(type, payload);
  }

  get time() { return this.sim.time; }
  get stock() { return this.town.stock; }

  // ---------- time ----------
  /** Advance by real seconds at a speed multiplier (0 = paused). Runs whole ticks only. */
  update(realDt, speed) {
    if (this.won || speed <= 0) return;
    this._acc += Math.min(realDt, 0.25) * speed;
    let n = 0;
    while (this._acc >= this.sim.dt && n < 64) { this.step(); this._acc -= this.sim.dt; n++; }
  }
  /** Run n ticks straight away (tests, fast forward). */
  ticks(n) { for (let i = 0; i < n && !this.won; i++) this.step(); }
  step() {
    this.sim.step();
    if ((this._goalClock += this.sim.dt) >= 1) { this._goalClock = 0; this._checkWin(); }
  }

  // ---------- goals ----------
  /** [{ ...goal, have, need, done, label }] */
  goalProgress() {
    const t = this.town, w = this.world, R = this.data.resources, B = this.data.buildings;
    return this.level.goals.map(g => {
      let have, need, label;
      if (g.type === 'population') { have = t.people; need = g.count; label = `${need} people`; }
      else if (g.type === 'happiness') { have = t.people > 0 ? Math.floor(t.happiness) : 0; need = g.value; label = `${need}% happy`; }
      else if (g.type === 'resource') { have = Math.floor(t.stock[g.res]); need = g.count; label = `${need} ${R[g.res].name.toLowerCase()}`; }
      else { have = w.count(g.building, true); need = g.count; label = `${need} × ${B[g.building].name.toLowerCase()}`; }
      return { ...g, have: Math.min(have, need), need, done: have >= need, label };
    });
  }
  _checkWin() {
    if (this.won || this.level.sandbox || !this.goalProgress().every(g => g.done)) return;
    const [s3, s2] = this.level.stars;
    this.won = true;
    this.stars = this.time <= s3 ? 3 : this.time <= s2 ? 2 : 1;
    this.emit('win', { stars: this.stars, time: this.time });
  }

  // ---------- building ----------
  canUse(type) { return this.level.tools.includes(type); }
  /** Why a tool can't be used right now (locked by population, limit reached), or null. */
  lockReason(type) {
    const def = this.data.buildings[type];
    if (def.unlock && this.town.peak < def.unlock.population) return `Unlocks at ${def.unlock.population} people`;
    if (def.max && this.world.count(type) >= def.max) return `Only ${def.max} allowed`;
    if (def.kind !== 'road' && def.kind !== 'hall' && !this.world.hall()) return 'Place the town hall first';
    return null;
  }

  /**
   * Build `type` with its north cell at (x, y). Roads paint the ground instead of adding an entity.
   * Returns { ok: true, ent } or { ok: false, reason }.
   */
  build(type, x, y) {
    const def = this.data.buildings[type], w = this.world;
    if (!def || !this.canUse(type)) return this._fail('Not available in this scenario');
    const lock = this.lockReason(type);
    if (lock) return this._fail(lock);
    if (def.kind === 'road' && w.inMap(x, y) && w.groundAt(x, y) === def.ground) return { ok: true, same: true };
    const reason = w.check(type, x, y);
    if (reason) return this._fail(reason);
    const short = this.town.short(def.cost);
    if (short) return this._fail(`Not enough ${this.data.resources[short].name.toLowerCase()}`);
    this.town.pay(def.cost);
    if (def.kind === 'road') {
      const was = w.groundAt(x, y);
      w.setGround(x, y, def.ground);
      this._record({ op: 'road', x, y, was, now: def.ground, delta: neg(def.cost) });
      this.emit('road', { x, y });
      return { ok: true };
    }
    const ent = w.add(type, x, y);
    this._record({ op: 'add', snap: snapOf(ent), delta: neg(def.cost) });
    this.emit('build', { ent });
    return { ok: true, ent };
  }

  /**
   * Remove whatever stands on (x, y):
   *  - a building: refund (all of it while still under construction, else config.refundRate)
   *  - a tree / rock: cleared for good, gives its `clear` amount
   *  - scenery: just goes
   *  - a road: back to the level's ground, refund like a building
   */
  remove(x, y) {
    const w = this.world, ent = w.entAt(x, y);
    if (!ent) {
      if (!w.isRoad(x, y) || w.baseGround[y][x] === w.groundAt(x, y)) return { ok: false };
      const now = w.groundAt(x, y), def = Object.values(this.data.buildings).find(b => b.kind === 'road' && b.ground === now);
      const delta = def ? scale(def.cost, this.data.config.refundRate) : {};
      w.setGround(x, y, w.baseGround[y][x]);
      this._give(delta);
      this._record({ op: 'road', x, y, was: now, now: w.groundAt(x, y), delta });
      this.emit('road', { x, y });
      return { ok: true };
    }
    if (ent.locked) return this._fail('This can’t be removed');
    let delta = {};
    if (ent.kind === 'node') delta = { ...(ent.def.clear || {}) };
    else if (ent.kind !== 'scenery') delta = scale(ent.def.cost, ent.done ? this.data.config.refundRate : 1);
    const snap = snapOf(ent);
    w.remove(ent);
    delta = this._give(delta);
    this._record({ op: 'remove', snap, delta });
    this.emit('remove', { ent });
    return { ok: true, ent, gained: delta };
  }

  /** Add a delta to the stock (storage permitting); returns what was really added. */
  _give(delta) {
    const out = {};
    for (const [r, n] of Object.entries(delta)) { const k = this.town.add(r, n); if (k) out[r] = k; }
    return out;
  }

  // ---------- undo ----------
  /** Group several edits (one road drag) into one undo step. */
  beginGroup() { if (!this._group) this._group = { ops: [], depth: 0 }; this._group.depth++; }
  endGroup() {
    if (!this._group || --this._group.depth > 0) return;
    const g = this._group; this._group = null;
    if (g.ops.length) this._push(g.ops);
  }
  _record(op) { if (this._group) this._group.ops.push(op); else this._push([op]); }
  _push(ops) {
    this.undoStack.push(ops);
    if (this.undoStack.length > this.data.config.undoLimit) this.undoStack.shift();
  }
  /**
   * Undo the last action. A building that was finished in the meantime is only refunded like Remove would
   * (so undo can't be used to get a free house). Refused when the stock can't pay back what the action gave.
   */
  undo() {
    const ops = this.undoStack[this.undoStack.length - 1];
    if (!ops) return false;
    const w = this.world, back = {};
    for (const op of ops) {
      let d = op.delta;
      if (op.op === 'add') { const e = w.entAt(op.snap.x, op.snap.y); if (e && e.type === op.snap.type && e.done && e.def.buildTime) d = scale(neg(e.def.cost), this.data.config.refundRate); }
      for (const [r, n] of Object.entries(d)) back[r] = (back[r] || 0) - n;
    }
    for (const [r, n] of Object.entries(back)) if (n < 0 && this.town.stock[r] + n < -1e-9) return this._fail(`Can’t undo: not enough ${this.data.resources[r].name.toLowerCase()}`), false;
    this.undoStack.pop();
    for (const op of ops.slice().reverse()) {
      if (op.op === 'road') w.setGround(op.x, op.y, op.was);
      else if (op.op === 'add') { const e = w.entAt(op.snap.x, op.snap.y); if (e && e.type === op.snap.type) w.remove(e); }
      else if (!w.check(op.snap.type, op.snap.x, op.snap.y)) restore(w, op.snap);
    }
    for (const [r, n] of Object.entries(back)) this.town.stock[r] = Math.max(0, this.town.stock[r] + n);
    this.emit('build', {});
    return true;
  }

  // ---------- save ----------
  /** Everything needed to rebuild this town later (workers on their way are not kept). */
  snapshot() {
    const t = this.town;
    return {
      level: this.level.id, time: this.time, stock: { ...t.stock }, peak: t.peak, starving: t.starving,
      ground: this.world.ground.map(r => r.join('')),
      ents: [...this.world.ents.values()].map(snapOf),
    };
  }
  /** Rebuild a town from snapshot() output (called on a fresh Session of the same level). */
  restore(snap) {
    const w = this.world;
    for (const e of [...w.ents.values()]) w.remove(e);
    w.ground = snap.ground.map(r => [...r]); w._terrain();
    for (const s of snap.ents) restore(w, s);
    Object.assign(this.town.stock, snap.stock);
    this.town.peak = snap.peak || 0; this.town.starving = !!snap.starving;
    this.sim.time = snap.time;
    this.sim.refresh();
    this.town.update(w, 0);
    this.emit('build', {});
  }

  _fail(reason) { this.emit('error', { reason }); return { ok: false, reason }; }
}

/** Plain-object copy of what defines an entity (for undo and saves). */
function snapOf(e) {
  const s = { type: e.type, x: e.x, y: e.y, kind: e.kind };
  for (const k of ['done', 'progress', 'residents', 'grow', 'amount', 'regrowT', 'locked', 'fromLevel', 'groundWas']) if (e[k] !== undefined && e[k] !== false) s[k] = e[k];
  if (e.done) delete s.progress;
  return s;
}
function restore(w, s) {
  const extra = { ...s };
  for (const k of ['type', 'x', 'y', 'kind']) delete extra[k];
  if (!extra.done) extra.done = false;
  return w.add(s.type, s.x, s.y, extra);
}
const neg = c => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, -v]));
const scale = (c, f) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Math.floor(v * f)]).filter(([, v]) => v));
