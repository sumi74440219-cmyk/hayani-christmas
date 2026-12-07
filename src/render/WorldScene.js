// The one Phaser scene. It loads the kit art for the chosen tile size, makes the worker markers and the toolbar
// thumbnails, then hands drawing to MapView and pointer/keyboard handling to Input.
// Game state lives in `app` (src/main.js), not here.
/* global Phaser */

import { MapView } from './MapView.js';
import { Input } from './Input.js';
import { spriteNames } from '../core/data.js';

export class WorldScene extends Phaser.Scene {
  constructor(app) { super({ key: 'world' }); this.app = app; }

  preload() {
    const { data } = this.app, TW = this.app.TW, art = data.art, root = data.config.artRoot;
    this.load.setPath(root);
    for(let i=0;i<8;i++) this.load.image("resident:"+i,"christmas/res"+i+".png");
    this.load.on('progress', p => this.app.ui.loading(p));
    // Only load what the game uses: every ground tile, the sprites named by buildings (+ stumps, fence pieces), icons, fx.
    for (const [name, files] of Object.entries(art.tiles)) this.load.image('t:' + name, files[TW]);
    const sprites = new Set(['stump', ...Object.values(art.fences), 'gate_x', 'gate_y']);
    for (const b of Object.values(data.buildings)) for (const st of b.stages) for (const L of st) spriteNames(L).forEach(s => sprites.add(s));
    for (const s of sprites) this.load.image('s:' + s, art.sprites[s].sizes[TW].file);
    const iz = TW >= 256 ? '64' : '32';
    for (const [name, sz] of Object.entries(art.icons)) this.load.image('i:' + name, sz[iz]);
    for (const [name, sz] of Object.entries(art.fx)) {
      const m = sz[TW];
      this.load.spritesheet('fx:' + name, m.file, { frameWidth: m.frame_size[0], frameHeight: m.frame_size[1] });
    }
  }

  create() {
    const art = this.app.data.art, TW = this.app.TW;
    for (const [name, sz] of Object.entries(art.fx)) {
      const m = sz[TW];
      this.anims.create({ key: 'fx:' + name, frames: this.anims.generateFrameNumbers('fx:' + name, { start: 0, end: m.frames - 1 }), frameRate: m.fps, repeat: m.loop ? -1 : 0 });
    }
    this.makeTokens();
    this.app.thumbs = this.makeThumbs();
    this.view = new MapView(this, this.app);
    this.inputCtl = new Input(this, this.app);
    this.app.onSceneReady(this);
  }

  update(time, delta) {
    this.app.tick(delta / 1000);
    this.inputCtl.update(delta / 1000);
    this.view.sync(delta / 1000);
  }

  /**
   * Worker markers: a little pawn (head + body) per colour in config.tokens, plus the "no road" badge.
   * Drawn in code so the game needs no character art.
   */
  makeTokens() {
    const k = this.app.TW / 128, g = this.add.graphics();
    const W = 26 * k, H = 38 * k;
    for (const [id, css] of Object.entries(this.app.data.config.tokens)) {
      const c = Phaser.Display.Color.HexStringToColor(css).color;
      g.clear();
      g.fillStyle(0x000000, 0.25); g.fillEllipse(W / 2, H - 4 * k, 20 * k, 7 * k);                    // shadow
      g.fillStyle(0x2b1e16, 1); g.fillRoundedRect(W / 2 - 9 * k, 13 * k, 18 * k, 22 * k, 8 * k);         // outline
      g.fillStyle(c, 1); g.fillRoundedRect(W / 2 - 7 * k, 15 * k, 14 * k, 18 * k, 6 * k);                 // body
      g.fillStyle(0x2b1e16, 1); g.fillCircle(W / 2, 9 * k, 8 * k);
      g.fillStyle(0xf4d3a8, 1); g.fillCircle(W / 2, 9 * k, 6 * k);                                       // head
      g.generateTexture('tok:' + id, Math.ceil(W), Math.ceil(H));
    }
    const R = 15 * k;
    g.clear();
    g.fillStyle(0x2b1e16, 1); g.fillCircle(R + 2 * k, R + 2 * k, R + 2 * k);
    g.fillStyle(0xe2574c, 1); g.fillCircle(R + 2 * k, R + 2 * k, R);
    g.fillStyle(0xffffff, 1); g.fillRect(R + 2 * k - 7 * k, R + 2 * k - 2.5 * k, 14 * k, 5 * k);         // "no entry"
    g.generateTexture('warn', Math.ceil(2 * R + 4 * k), Math.ceil(2 * R + 4 * k));
    g.destroy();
  }

  /** Toolbar pictures: each building's finished look composed from its layers, as data URLs. */
  makeThumbs() {
    const { data, TW } = this.app, out = {};
    for (const [id, def] of Object.entries(data.buildings)) {
      let layers;
      if (def.kind === 'road') layers = [{ tile: data.config.terrain[def.ground].name }];
      else if (def.kind === 'fence') layers = [{ s: def.gate ? 'gate_x' : 'fence_x', at: [0, 0] }];
      else layers = (def.stages[2] || []).map(L => ({ s: spriteNames(L)[spriteNames(L).length - 1], at: L.at }));
      out[id] = this.compose(layers, def.size || [1, 1], TW);
    }
    return out;
  }
  compose(layers, size, TW) {
    const art = this.app.data.art, P = (x, y) => [(x - y) * TW / 2, (x + y) * TW / 4];
    const parts = layers.map(L => {
      if (L.tile) { const img = this.textures.get('t:' + L.tile).getSourceImage(); const [x, y] = P(0, 0); return { img, x: x - TW / 2, y }; }
      const sp = art.sprites[L.s], sz = sp.sizes[TW], img = this.textures.get('s:' + L.s).getSourceImage();
      const [ax, ay] = P(L.at[0] + sp.footprint[0], L.at[1] + sp.footprint[1]);
      return { img, x: ax - sz.anchor[0], y: ay - sz.anchor[1] };
    });
    const x0 = Math.min(...parts.map(p => p.x)), y0 = Math.min(...parts.map(p => p.y));
    const x1 = Math.max(...parts.map(p => p.x + p.img.width)), y1 = Math.max(...parts.map(p => p.y + p.img.height));
    const c = document.createElement('canvas'), S = 112, f = Math.min(S / (x1 - x0), S / (y1 - y0));
    c.width = S; c.height = S;
    const g = c.getContext('2d');
    for (const p of parts) g.drawImage(p.img, (p.x - x0) * f + (S - (x1 - x0) * f) / 2, (p.y - y0) * f + (S - (y1 - y0) * f) / 2, p.img.width * f, p.img.height * f);
    return c.toDataURL();
  }
}
