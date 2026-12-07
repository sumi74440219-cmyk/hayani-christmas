// The town's economy: stock and storage, population, jobs, happiness, food and taxes.
// Reads the entities in the World; no Phaser.

import { gap } from './entities.js';

export class Town {
  /**
   * @param {object} data   loadGameData() result
   * @param {object} start  starting stock from the level, e.g. { wood: 60, gold: 40 }
   */
  constructor(data, start) {
    this.data = data;
    this.stock = {};
    for (const r of Object.keys(data.resources)) this.stock[r] = start[r] || 0;
    this.cap = {};
    this.pop = 0;          // people (fractional inside, shown rounded down)
    this.peak = 0;         // highest whole population reached (unlocks use it, so they never lock again)
    this.housing = 0;
    this.happiness = data.config.happiness.base;
    this.jobs = 0; this.employed = 0;
    this.starving = false;
  }

  // ---------- stock ----------
  /**
   * Storage = config.baseStorage + every finished building with `storage` (town hall, stores). Stock above the
   * limit (a generous start, a store that was removed) is kept; nothing more comes in until it's below again.
   */
  recalcCaps(world) {
    const R = this.data.resources;
    for (const r of Object.keys(R)) this.cap[r] = R[r].capped ? (this.data.config.baseStorage[r] || 0) : Infinity;
    for (const e of world.ents.values()) if (e.done && e.def.storage) for (const [r, n] of Object.entries(e.def.storage)) this.cap[r] += n;
  }
  room(res) { return this.cap[res] - this.stock[res]; }
  /** Add up to n (storage permitting). Returns what was really added. */
  add(res, n) { const k = Math.max(0, Math.min(n, this.room(res))); this.stock[res] += k; return k; }
  afford(cost) { return Object.entries(cost).every(([r, n]) => this.stock[r] >= n); }
  /** First resource that is short for `cost`, or null. */
  short(cost) { const e = Object.entries(cost).find(([r, n]) => this.stock[r] < n); return e ? e[0] : null; }
  pay(cost) { for (const [r, n] of Object.entries(cost)) this.stock[r] -= n; }

  // ---------- people ----------
  /**
   * Once per second: hand out jobs (oldest workplace first) and work out every house's happiness.
   */
  slow(world) {
    const ents = [...world.ents.values()];
    // jobs
    let free = Math.floor(this.pop + 1e-6);
    this.jobs = 0; this.employed = 0;
    for (const e of ents) {
      if (!e.def.workers) continue;
      this.jobs += e.def.workers;
      e.staff = e.done && e.connected ? Math.min(e.def.workers, free) : 0;
      free -= e.staff; this.employed += e.staff;
    }
    // happiness
    const H = this.data.config.happiness;
    const pleasers = ents.filter(e => e.done && (e.kind === 'amenity' || e.kind === 'decor') && (!e.def.workers || e.staff > 0));
    const nuisances = ents.filter(e => e.done && e.def.nuisance);
    let sum = 0, n = 0, wsum = 0, w = 0;
    for (const h of ents) {
      if (h.kind !== 'house' || !h.done) continue;
      const why = [['Base', H.base]], types = new Set();
      let decor = 0;
      for (const a of pleasers) {
        if (gap(h, a) > a.def.radius) continue;
        if (a.kind === 'decor') decor += a.def.happiness;
        else if (!types.has(a.type)) { types.add(a.type); why.push([a.def.name, a.def.happiness]); }
      }
      if (decor) why.push(['Decorations', Math.min(decor, H.decorCap)]);
      for (const q of nuisances) if (gap(h, q) <= q.def.nuisanceRadius && !types.has(q.type)) { types.add(q.type); why.push([q.def.name + ' noise', q.def.nuisance]); }
      if (world.rim(h).some(([x, y]) => world.isPaved(x, y))) why.push(['Paved road', H.pavedRoad]);
      if (this.starving) why.push(['Hungry', H.hungry]);
      h.why = why;
      h.happy = Math.max(0, Math.min(100, why.reduce((s, [, v]) => s + v, 0)));
      sum += h.happy; n++; wsum += h.happy * h.residents; w += h.residents;
    }
    this.happiness = w > 0.5 ? wsum / w : n ? sum / n : H.base;
  }

  /** Every tick: people move in or out, eat, and pay taxes. */
  update(world, dt) {
    const P = this.data.config.population, hall = world.hall(), hallDone = !!(hall && hall.done);
    let pop = 0, housing = 0, tax = 0;
    for (const h of world.ents.values()) {
      if (h.kind !== 'house' || !h.done) continue;
      housing += h.def.housing;
      const live = hallDone && h.connected;
      if (live && h.happy >= P.moveInHappiness && this.stock.food > 0 && h.residents < h.def.housing) {
        h.residents = Math.min(h.def.housing, h.residents + P.moveInPerMin / 60 * dt * h.happy / 50);
      } else if (!live || h.happy < P.leaveBelow) {
        h.residents = Math.max(0, h.residents - P.leavePerMin / 60 * dt);
      }
      pop += h.residents;
      tax += h.residents * h.happy / 100;
    }
    this.pop = pop; this.housing = housing;
    this.peak = Math.max(this.peak, Math.floor(pop + 1e-6));
    // food
    const eat = pop * P.foodPerPersonPerMin / 60 * dt;
    this.stock.food = Math.max(0, this.stock.food - eat);
    this.starving = pop > 0.5 && this.stock.food <= 0;
    // taxes go to the town hall
    if (hallDone) this.add('gold', tax * P.taxPerPersonPerMin / 60 * dt);
  }

  /** Whole people, as shown in the UI and checked by goals. */
  get people() { return Math.floor(this.pop + 1e-6); }
}
