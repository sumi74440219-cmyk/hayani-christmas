// Draws a Session with Phaser game objects and keeps them in step with the simulation every frame.
// Layers (depth): ground 0, objects 1000+ (each sprite layer sorted by the centre of its own footprint, workers
// mixed in by their position), overlays 50000+.
/* global Phaser */

import { makeIso } from '../core/iso.js';
import { door } from '../sim/entities.js';

const D_OBJ = 1000, D_OVER = 50000;
const FILL = r => (r < 0.34 ? 0 : r < 0.67 ? 1 : 2);

export class MapView {
  constructor(scene, app) {
    this.scene = scene; this.app = app;
    this.iso = makeIso(app.TW);
    this.ground = [];                 // ground tile images [y][x]
    this.sprites = new Map();         // entity id -> { ent, sig, imgs[], smoke, warn }
    this.tokens = [];                 // pooled worker markers
    this.carry = [];                  // pooled carried-goods icons
    this.version = -1; this.groundVersion = -1;
    this.top = {};                    // texture key -> [x, y] topmost opaque pixel
    this._dust = 0;
    this.gfxOver = scene.add.graphics().setDepth(D_OVER);
    this.ghosts = [];                 // pooled ghost layer images
    this.session = null;
  }

  /** Show a new session (scenario). Clears everything from the previous one. */
  setSession(session) {
    for (const row of this.ground) for (const im of row) im.destroy();
    for (const s of this.sprites.values()) this._destroy(s);
    this.ground = []; this.sprites.clear(); this.version = -1; this.groundVersion = -1;
    if (this._off) this._off();
    for(const r of this.residents||[]) {r.img.destroy();r.label.destroy();} this.residents=[];
    this.session = session;
    if (!session) return;
    const w = session.world, { P, TW } = this.iso, sc = this.scene;
    for (let y = 0; y < w.H; y++) {
      const row = [];
      for (let x = 0; x < w.W; x++) { const [px, py] = P(x, y); row.push(sc.add.image(px - TW / 2, py, '__DEFAULT').setOrigin(0, 0).setDepth(0)); }
      this.ground.push(row);
    }
    this._off = session.on((type, p) => this._onEvent(type, p));
  }

  /** Centre and zoom the camera so the whole map fits the screen (leaving room for the HUD). */
  fit(padTop = 70, padBottom = 110) {
    if (!this.session) return;
    const w = this.session.world, cam = this.scene.cameras.main, { P, TW } = this.iso;
    const mapW = (w.W + w.H) * TW / 2, mapH = (w.W + w.H) * TW / 4 + TW;
    const sw = cam.width, sh = cam.height - padTop - padBottom;
    const portrait = sh > sw * 1.2;              // phones held upright: let the map run a little past the sides
    cam.setZoom(Math.max(0.15, Math.min(1.4, Math.min(sw / mapW * (portrait ? 1.6 : 1.05), sh / mapH) * 0.97)));
    const [cx, cy] = P(w.W / 2, w.H / 2);
    cam.centerOn(cx, cy - TW * 0.3 + (padBottom - padTop) / 2 / cam.zoom);
  }

  // ---------- placement helpers ----------
  /** Position an image so its anchor sits on the south corner of a w×h footprint with north cell (x, y). */
  _placeSprite(img, spriteName, x, y) {
    const sp = this.app.data.art.sprites[spriteName], sz = sp.sizes[this.app.TW];
    const [sx, sy] = this.iso.P(x + sp.footprint[0], y + sp.footprint[1]);
    return img.setOrigin(sz.anchor[0] / sz.size[0], sz.anchor[1] / sz.size[1]).setPosition(sx, sy);
  }
  /** Depth of something whose footprint centre is at grid (cx, cy). */
  depthAt(cx, cy) { return D_OBJ + (cx + cy) * 10 + (cx - cy) * 0.001; }

  /** Topmost opaque point of a texture, in image px (cached). Smoke and badges start here. */
  topPoint(texKey) {
    if (this.top[texKey]) return this.top[texKey];
    const src = this.scene.textures.get(texKey).getSourceImage();
    const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0);
    const a = g.getImageData(0, 0, c.width, c.height).data;
    for (let y = 0; y < c.height; y++) {
      let sx = 0, n = 0;
      for (let x = 0; x < c.width; x++) if (a[(y * c.width + x) * 4 + 3] > 200) { sx += x; n++; }
      if (n > 2) return (this.top[texKey] = [sx / n, y]);
    }
    return (this.top[texKey] = [c.width / 2, 0]);
  }
  topWorld(img) {
    const [tx, ty] = this.topPoint(img.texture.key);
    return [img.x - img.displayOriginX + tx, img.y - img.displayOriginY + ty];
  }

  // ---------- entity looks ----------
  /** The sprite layers an entity shows right now: [{ s, at }]. */
  layersOf(ent) {
    const def = ent.def, t = this.session.town;
    if (ent.kind === 'road') return [];
    if (ent.kind === 'fence') return [{ s: ent.piece, at: [0, 0] }];
    if (ent.kind === 'node') return [{ s: ent.amount > 0 ? def.sprite : 'stump', at: [0, 0] }];
    return def.stages[ent.stage - 1].map(L => {
      if (L.grow) return { s: L.grow[Math.min(2, Math.floor(ent.grow * 3))], at: L.at };
      if (L.fill) return { s: L.s[FILL(t.stock[L.fill] / t.cap[L.fill])], at: L.at };
      return L;
    });
  }

  _create(ent) {
    const s = { ent, sig: '', imgs: [] };
    this._dress(s);
    return s;
  }
  /** (Re)build the layer images when the look changed (stage, crop, fill level, stump, fence piece). */
  _dress(s) {
    const layers = this.layersOf(s.ent), sig = layers.map(L => L.s + L.at).join('|');
    if (sig === s.sig) return;
    s.sig = sig;
    for (const im of s.imgs) im.destroy();
    s.imgs = layers.map((L, i) => {
      const fp = this.app.data.art.sprites[L.s].footprint;
      const img = this._placeSprite(this.scene.add.image(0, 0, 's:' + L.s), L.s, s.ent.x + L.at[0], s.ent.y + L.at[1]);
      return img.setDepth(this.depthAt(s.ent.x + L.at[0] + fp[0] / 2, s.ent.y + L.at[1] + fp[1] / 2) + i * 0.01);
    });
    // smoke from a chimney (the kit gives fx_points.smoke on the cottage roof)
    if (s.smoke) { s.smoke.destroy(); s.smoke = null; }
    layers.forEach((L, i) => {
      const pt = this.app.data.art.sprites[L.s].sizes[this.app.TW].fx_points;
      if (pt && pt.smoke && s.ent.kind === 'house') {
        const img = s.imgs[i], m = this.app.data.art.fx.smoke[this.app.TW];
        s.smoke = this.scene.add.sprite(img.x + pt.smoke[0], img.y + pt.smoke[1], 'fx:smoke').setDepth(img.depth + 0.5)
          .setOrigin(m.anchor[0] / m.frame_size[0], m.anchor[1] / m.frame_size[1]).setScale(0.8).play({ key: 'fx:smoke', startFrame: s.ent.id % 12 });
      }
    });
  }
  _destroy(s) { for (const im of s.imgs) im.destroy(); if (s.smoke) s.smoke.destroy(); if (s.warn) s.warn.destroy(); }

  _rebuild() {
    const w = this.session.world;
    for (const [id, s] of this.sprites) if (!w.ents.has(id)) { this._destroy(s); this.sprites.delete(id); }
    for (const ent of w.ents.values()) if (!this.sprites.has(ent.id)) this.sprites.set(ent.id, this._create(ent));
    this.version = w.version;
  }

  // ---------- per frame ----------
  sync(dt) {
    const ses = this.session; if (!ses) return;
    const w = ses.world;
    if (this.groundVersion !== w.groundVersion) {
      for (let y = 0; y < w.H; y++) for (let x = 0; x < w.W; x++) {
        const key = 't:' + w.tile[y][x];
        if (this.ground[y][x].texture.key !== key) this.ground[y][x].setTexture(key);
      }
      this.groundVersion = w.groundVersion;
    }
    if (this.version !== w.version) this._rebuild();
    const running = this.app.speed > 0 && !ses.won && this.app.playing;
    for (const s of this.sprites.values()) {
      this._dress(s);
      const e = s.ent;
      if (s.smoke) s.smoke.setVisible(e.residents > 0.5).anims.timeScale = Math.max(1, this.app.speed);
      const lost = !e.connected && e.def.road && e.kind !== 'node' && e.kind !== 'scenery';
      if (lost && !s.warn && s.imgs.length) {
        const [tx, ty] = this.topWorld(s.imgs[s.imgs.length - 1]);
        s.warn = this.scene.add.image(tx, ty - this.app.TW * 0.12, 'warn').setDepth(D_OVER - 20);
        this.scene.tweens.add({ targets: s.warn, y: s.warn.y - this.app.TW * 0.06, yoyo: true, repeat: -1, duration: 600 });
      } else if (!lost && s.warn) { s.warn.destroy(); s.warn = null; }
    }
    if (running && (this._dust += dt * this.app.speed) > 1.4) {     // builders kick up dust on active sites
      this._dust = 0;
      for (const s of this.sprites.values()) if (s.ent.building) this.burst('dust', s.ent.x + Math.random() * s.ent.w, s.ent.y + Math.random() * s.ent.h, 0.45);
    }
    this._syncTokens(running);
    const names=['하얀이','풋살남','앞니','후계자','숨이','부레옥잠','이리경','슈슈'];
    if(!this.residents.length) for(let i=0;i<8;i++){const img=this.scene.add.image(0,0,'resident:'+i).setOrigin(.5,1).setDisplaySize(this.app.TW*.48,this.app.TW*.48);const label=this.scene.add.text(0,0,names[i],{fontSize:Math.round(this.app.TW*.12)+'px',fontFamily:'sans-serif',color:'#fff',stroke:'#26324a',strokeThickness:4}).setOrigin(.5,1);this.residents.push({img,label});}
    this.residents.forEach((r,i)=>{let q=(ses.time*.28+i*1.42)%20;let x=3.5+(q>10?20-q:q),y=8.25+(i%2)*.35;let [px,py]=this.iso.P(x,y);r.img.setPosition(px,py).setDepth(this.depthAt(x,y)+4);r.label.setPosition(px,py-this.app.TW*.47).setDepth(this.depthAt(x,y)+5);});
    const hour=(8+ses.time/10)%24;const night=this.app.nightMode==='night'?1:this.app.nightMode==='day'?0:Math.max(0,Math.min(1,(Math.abs(hour-12)-5)/3));document.documentElement.style.setProperty('--night',String(night*.68));
    const clock=document.querySelector('#daynight');if(clock)clock.textContent=(night>.5?'🌙 ':'☀️ ')+String(Math.floor(hour)).padStart(2,'0')+':'+String(Math.floor(hour%1*60)).padStart(2,'0');
  }

  /**
   * Worker markers: builders on construction sites, gatherers walking to trees and rocks (carrying the goods
   * home), farmers walking the rows, traders at their stall.
   */
  _syncTokens(running) {
    const w = this.session.world, t = this.scene.time.now / 1000, TW = this.app.TW;
    let n = 0, c = 0;
    const put = (id, gx, gy, hop = 0, carry = null) => {
      let img = this.tokens[n];
      if (!img) img = this.tokens[n] = this.scene.add.image(0, 0, 'tok:builder').setOrigin(0.5, 0.9);
      const key = 'tok:' + (this.scene.textures.exists('tok:' + id) ? id : 'hauler');
      if (img.texture.key !== key) img.setTexture(key);
      const [px, py] = this.iso.P(gx, gy);
      img.setPosition(px, py - hop * TW * 0.08).setDepth(this.depthAt(gx, gy) + 3).setVisible(true);
      n++;
      if (carry) {
        let ic = this.carry[c];
        if (!ic) ic = this.carry[c] = this.scene.add.image(0, 0, '__DEFAULT');
        const icon = this.app.data.resources[carry].icon;
        if (ic.texture.key !== 'i:' + icon) ic.setTexture('i:' + icon);
        ic.setDisplaySize(TW * 0.16, TW * 0.16).setPosition(px, py - TW * 0.27 - hop * TW * 0.08).setDepth(img.depth + 0.1).setVisible(true);
        c++;
      }
    };
    const bob = k => (running ? Math.abs(Math.sin(t * 7 + k)) : 0);
    for (const e of w.ents.values()) {
      if (e.building) put('builder', e.x + e.w * 0.85, e.y + e.h * 0.85, bob(e.id) * 1.5);
      if (!e.done) continue;
      if (e.kind === 'gatherer') {
        const [dx, dy] = door(e);
        e.crew.forEach((k, i) => {
          if (k.state === 'out' || k.state === 'back') {
            const f = Math.min(1, k.t / (k.len || 1)), a = k.state === 'out' ? k.from : k.to, b = k.state === 'out' ? k.to : k.from;
            put(e.type, a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, bob(i), k.state === 'back' && k.carry > 0 ? e.def.gather : null);
          } else if (k.state === 'work') put(e.type, k.to[0], k.to[1], bob(i * 2) * 0.6);
          else put(e.type, dx - 0.35 + i * 0.5, dy + 0.25);
        });
      } else if (e.kind === 'farm') {
        e.crew.forEach((k, i) => {
          const lap = (running ? t : 0) * 0.35 + i * 1.7, row = Math.floor(lap) % e.h, f = lap % 1, way = row % 2 ? 1 - f : f;
          put(e.type, e.x + 0.2 + way * (e.w - 0.4), e.y + row + 0.5 + i * 0.1, bob(i) * 0.5);
        });
      } else if (e.kind === 'amenity' && e.def.workers) {
        for (let i = 0; i < e.staff; i++) put(e.type, e.x + 0.5 + i, e.y + e.h + 0.15, bob(i) * 0.3);
      }
    }
    for (let i = n; i < this.tokens.length; i++) this.tokens[i].setVisible(false);
    for (let i = c; i < this.carry.length; i++) this.carry[i].setVisible(false);
  }

  // ---------- one-shot effects ----------
  _onEvent(type, p) {
    const e = p.ent;
    if (type === 'build' && e && !p.quiet && e.kind !== 'fence') this.burst('dust', e.x + e.w / 2, e.y + e.h / 2);
    if (type === 'stage' || type === 'finish') { this.burst('sparkle', e.x + e.w / 2, e.y + e.h / 2, type === 'finish' ? 0.9 : 0.6); }
    if (type === 'chop') this.burst('dust', p.node.x + 0.5, p.node.y + 0.5, 0.35);
    if (type === 'regrow') this.burst('sparkle', e.x + 0.5, e.y + 0.5, 0.5);
    if (type === 'gather' || type === 'harvest') this.floatIcon(e, p.res, p.n);
  }
  /** Play a one-shot FX flipbook at grid point (gx, gy). */
  burst(name, gx, gy, scale = 0.6) {
    if (this.app.speed > 2 || !this.app.playing) return;              // keep fast-forward light
    const [px, py] = this.iso.P(gx, gy), m = this.app.data.art.fx[name][this.app.TW];
    const s = this.scene.add.sprite(px, py, 'fx:' + name).setScale(scale).setDepth(D_OVER - 5)
      .setOrigin(m.anchor[0] / m.frame_size[0], m.anchor[1] / m.frame_size[1]);
    s.play('fx:' + name); s.once('animationcomplete', () => s.destroy());
  }
  /** "+5" with the resource icon rising above a building. */
  floatIcon(ent, res, n) {
    if (!this.app.playing || (this.app.speed > 2 && Math.random() < 0.6)) return;
    const sp = this.sprites.get(ent.id); if (!sp || !sp.imgs.length) return;
    const [tx, ty] = this.topWorld(sp.imgs[sp.imgs.length - 1]), sc = this.scene, TW = this.app.TW;
    const icon = sc.add.image(tx - TW * 0.08, ty, 'i:' + this.app.data.resources[res].icon).setDisplaySize(TW * 0.2, TW * 0.2);
    const txt = sc.add.text(tx + TW * 0.03, ty, '+' + Math.round(n), { fontFamily: 'system-ui, sans-serif', fontStyle: 'bold', fontSize: Math.round(TW * 0.16) + 'px', color: '#fff8e6', stroke: '#2b1e16', strokeThickness: Math.max(3, TW / 32) }).setOrigin(0, 0.5);
    for (const o of [icon, txt]) {
      o.setDepth(D_OVER + 5);
      sc.tweens.add({ targets: o, y: ty - TW * 0.55, alpha: 0, duration: 1100, ease: 'Sine.easeOut', onComplete: () => o.destroy() });
    }
  }

  // ---------- overlays (hover, ghost, ranges, selection) ----------
  /** Draw a diamond outline/fill over cells x..x+w-1, y..y+h-1. */
  diamond(g, x, y, w, h, color, alpha, line = 0) {
    const P = this.iso.P, pts = [P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)];
    g.fillStyle(color, alpha); g.beginPath(); g.moveTo(...pts[0]); for (const p of pts.slice(1)) g.lineTo(...p); g.closePath(); g.fillPath();
    if (line) { g.lineStyle(line, color, Math.min(1, alpha * 2.5)); g.strokePath(); }
  }
  /** Area a building reaches: its footprint grown by r cells, clipped to the map. */
  range(g, x, y, w, h, r, color, alpha) {
    const W = this.session.world;
    const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r), x1 = Math.min(W.W, x + w + r), y1 = Math.min(W.H, y + h + r);
    this.diamond(g, x0, y0, x1 - x0, y1 - y0, color, alpha, 2);
  }
  _ranges(g, def, x, y) {
    const [w, h] = def.size;
    if (def.kind === 'gatherer') this.range(g, x, y, w, h, def.radius, 0x6ee06e, 0.12);
    if (def.happiness) this.range(g, x, y, w, h, def.radius, 0xffd166, 0.14);
    if (def.nuisance) this.range(g, x, y, w, h, def.nuisanceRadius, 0xff5a4a, 0.14);
    if (def.kind === 'house') {                  // show what would make this house happy
      for (const e of this.session.world.ents.values()) if (e.done && e.def.happiness) this.range(g, e.x, e.y, e.w, e.h, e.def.radius, 0xffd166, 0.06);
    }
  }

  /**
   * Overlay state from Input: { cell, ghost: {type, x, y, ok}, selected, remove }
   */
  drawOverlay(o) {
    const g = this.gfxOver; g.clear();
    for (const im of this.ghosts) im.setVisible(false);
    const ses = this.session; if (!ses) return;
    const w = ses.world;
    if (o.selected && w.ents.has(o.selected.id)) {
      const e = o.selected; this._ranges(g, e.def, e.x, e.y);
      this.diamond(g, e.x, e.y, e.w, e.h, 0xffd166, 0.3, 2);
      if (e.kind === 'gatherer') for (const k of e.crew) if (k.node) this.diamond(g, k.node.x, k.node.y, 1, 1, 0x6ee06e, 0.35, 1);
    }
    const gh = o.ghost;
    if (gh) {
      const def = this.app.data.buildings[gh.type], [fw, fh] = def.size;
      this._ranges(g, def, gh.x, gh.y);
      this.diamond(g, gh.x, gh.y, fw, fh, gh.ok ? 0x6ee06e : 0xff5a4a, 0.3, 1);
      let layers;
      if (def.kind === 'road') layers = [];
      else if (def.kind === 'fence') layers = [{ s: def.gate ? 'gate_x' : 'fence_post_c', at: [0, 0] }];
      else layers = def.stages[2].map(L => ({ s: L.grow ? L.grow[2] : L.fill ? L.s[2] : L.s, at: L.at }));
      layers.forEach((L, i) => {
        let im = this.ghosts[i];
        if (!im) im = this.ghosts[i] = this.scene.add.image(0, 0, '__DEFAULT').setAlpha(0.7);
        im.setTexture('s:' + L.s); this._placeSprite(im, L.s, gh.x + L.at[0], gh.y + L.at[1]);
        im.setDepth(D_OVER + 1 + i * 0.01).setVisible(true).setTint(gh.ok ? 0xffffff : 0xff8070);
      });
    }
    if (o.cell && o.remove) this.diamond(g, o.cell[0], o.cell[1], 1, 1, 0xff5a4a, 0.35, 1);
  }
}
