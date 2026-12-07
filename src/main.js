// Entry point. Loads the data, starts Phaser, and holds the app state the UI and the scene share:
// the current Session, the selected tool, game speed, and the save.
/* global Phaser */

import { loadGameData } from './core/data.js';
import { Session } from './game/Session.js';
import { loadSave, writeSave, recordWin, isUnlocked } from './game/save.js';
import { WorldScene } from './render/WorldScene.js';
import { UI } from './ui/ui.js';

const Q = new URLSearchParams(location.search);

const app = {
  data: null, save: loadSave(), session: null, scene: null, ui: null, thumbs: {},
  TW: 128, speed: 1, lastSpeed: 1, tool: null, selected: null, modalOpen: false,
  playing: false, _saveClock: 0,

  // ---------- tools ----------
  setTool(t) {
    if (t && t !== 'remove' && !this.session.canUse(t)) return;
    if (t && t !== 'remove') { const why = this.session.lockReason(t); if (why) { this.ui.toast(why); return; } }
    this.tool = this.tool === t ? null : t;
    if (this.tool) this.select(null);
    this.ui.toolChanged();
    this.scene.inputCtl.refresh(this.scene.inputCtl.hover);
  },
  build(type, x, y) { return this.session.build(type, x, y); },
  remove(x, y) {
    const e = this.session.world.entAt(x, y);
    const r = this.session.remove(x, y);
    if (r.ok && e === this.selected) this.select(null);
    return r;
  },
  undo() { this.session.undo(); this.select(null); },
  select(ent) {
    this.selected = ent && ent.kind !== 'scenery' ? ent : null;
    this.ui.showPanel(this.selected);
    this.scene && this.scene.inputCtl.refresh(this.scene.inputCtl.hover);
  },

  // ---------- speed ----------
  setSpeed(s) { if (s > 0) this.lastSpeed = s; this.speed = s; this.ui.speedChanged(); },
  togglePause() { this.setSpeed(this.speed > 0 ? 0 : this.lastSpeed); },
  cycleSpeed() { const sp = this.data.config.speeds.filter(s => s > 0); this.setSpeed(sp[(sp.indexOf(this.speed) + 1) % sp.length]); },

  // ---------- scenarios ----------
  /** Start (or continue) scenario n. */
  startLevel(n, resume = false) {
    const s = new Session(this.data, n);
    if (resume && this.save.resume && this.save.resume.level === s.level.id) s.restore(this.save.resume);
    this.session = s; this.tool = null; this.selected = null; this.playing = true;
    s.on((type, p) => this.onSession(type, p));
    this.scene.view.setSession(s); this.scene.view.fit();
    this.ui.enterLevel(s);
    this.setSpeed(resume ? 1 : 0);
    if (!resume) this.ui.brief(s.level, () => this.setSpeed(1));
  },
  /** Show a scenario's map behind the menu (no simulation). */
  preview(n) {
    this.playing = false;
    this.session = new Session(this.data, n);
    this.scene.view.setSession(this.session); this.scene.view.fit(40, 40);
    this.speed = 0;
  },
  onSession(type, p) {
    if (type === 'win') {
      recordWin(this.save, this.session.level.id, p.stars, p.time);
      this.ui.win(this.session, p);
    } else if (type === 'error') this.ui.toast(p.reason);
    else if (type === 'finish' && p.ent.def.buildTime >= 10) this.ui.note(`${p.ent.def.name} finished`);
    this.ui.dirty = true;
  },
  saveResume() {
    if (this.playing && this.session && !this.session.won) { this.save.resume = this.session.snapshot(); writeSave(this.save); }
  },
  toMenu() { this.saveResume(); this.ui.showMenu(); },

  // ---------- frame ----------
  tick(dt) {
    if (!this.session || !this.playing) return;
    if (!this.modalOpen) this.session.update(dt, this.speed);
    this.ui.frame(dt);
    if ((this._saveClock += dt) > 5) { this._saveClock = 0; this.saveResume(); }
  },
  onSceneReady(scene) {
    this.scene = scene;
    this.ui.ready();
    if (Q.has('level')) this.startLevel(Math.max(0, Math.min(this.data.levels.length - 1, +Q.get('level') - 1)), false);
    else this.ui.showMenu();
  },
  /** CSS pixel position of grid point (gx, gy): used by automated UI tests. */
  toScreen(gx, gy) {
    const cam = this.scene.cameras.main, TW = this.TW;
    const wx = (gx - gy) * TW / 2, wy = (gx + gy) * TW / 4;
    return [(wx - cam.worldView.x) * cam.zoom, (wy - cam.worldView.y) * cam.zoom];
  },
  isUnlocked(n) { return isUnlocked(this.save, this.data.levels, n) || Q.has('all') || !!this.data.levels[n].sandbox; },
};

async function boot() {
  app.ui = new UI(app);
  app.data = await loadGameData(p => fetch(p).then(r => { if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); }));
  if (app.data.errors.length) console.warn('Data problems:\n' + app.data.errors.join('\n'));
  const hd = Q.has('hd') ? Q.get('hd') === '1' : !!app.save.settings.hd;
  app.TW = hd ? 256 : app.data.config.tileSize;
  document.title = app.data.config.title;
  new Phaser.Game({
    type: Phaser.AUTO,
    parent: 'game',
    backgroundColor: '#a9bfd2',
    scale: { mode: Phaser.Scale.RESIZE, width: innerWidth, height: innerHeight },
    render: { antialias: true, roundPixels: false },
    loader: { imageLoadType: 'HTMLImageElement' },      // works under strict CSPs that block blob: images
    input: { activePointers: 3 },
    scene: [new WorldScene(app)],
  });
  addEventListener('pagehide', () => app.saveResume());
  window.GAME = app;                                      // handy in the console and for automated tests
}
boot().catch(e => { console.error(e); app.ui && app.ui.fatal(String(e)); });
