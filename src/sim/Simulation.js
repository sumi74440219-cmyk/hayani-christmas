// Fixed-step simulation of one town. Order per tick:
//   refresh (roads, fences, storage) if the map changed -> construction -> jobs + happiness (once a second)
//   -> gatherers, farms, markets -> trees regrowing -> people (move in/out, eat, taxes)

import { Town } from './town.js';
import { stageOf, updateGatherer, updateFarm, updateAmenity, updateNode } from './entities.js';

export class Simulation {
  /**
   * @param {World} world
   * @param {object} start   starting stock
   * @param {(type: string, payload: object) => void} emit
   */
  constructor(world, start, emit) {
    this.world = world;
    this.town = new Town(world.data, start);
    this.emit = emit;
    this.dt = 1 / world.data.config.tickRate;
    this.time = 0;
    this._slow = 1;                 // seconds since the last jobs/happiness pass (1 = run it on the first tick)
  }

  /** Rebuild everything derived from the map (after a build, remove, road or restore). */
  refresh() {
    this.world.refresh();
    this.town.recalcCaps(this.world);
    this.town.slow(this.world);
  }

  step() {
    const w = this.world, t = this.town, dt = this.dt;
    if (w.dirty) this.refresh();
    this.time += dt;
    this._build(dt);
    if ((this._slow += dt) >= 1) { this._slow = 0; t.slow(w); }
    for (const e of [...w.ents.values()]) {
      if (!e.done) continue;
      if (e.kind === 'gatherer') updateGatherer(e, this, dt);
      else if (e.kind === 'farm') updateFarm(e, this, dt);
      else if (e.kind === 'amenity') updateAmenity(e, this, dt);
      else if (e.kind === 'node') updateNode(e, this, dt);
    }
    t.update(w, dt);
  }

  /**
   * Construction: the town hall's builders (config.builders) work on the oldest sites that a road links to the
   * hall. The hall builds itself; everything else waits until the hall is finished.
   */
  _build(dt) {
    const w = this.world, hall = w.hall(), hallDone = !!(hall && hall.done);
    let free = this.world.data.config.builders;
    for (const e of w.ents.values()) {
      if (e.done) continue;
      e.building = false;
      if (!e.connected || (e.kind !== 'hall' && !hallDone)) continue;
      if (free <= 0) continue;
      free--; e.building = true;
      e.progress = Math.min(1, e.progress + dt / e.def.buildTime);
      const was = e.stage;
      if (e.progress >= 1) {
        e.done = true; e.building = false; e.stage = 3;
        this.town.recalcCaps(w);
        this.emit('finish', { ent: e });
      } else if ((e.stage = stageOf(e)) !== was) this.emit('stage', { ent: e });
    }
  }

  /** Builder count working right now (for the UI). */
  get activeSites() { let n = 0; for (const e of this.world.ents.values()) if (e.building) n++; return n; }
}
