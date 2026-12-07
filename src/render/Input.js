// Pointer, touch and keyboard input for the map.
//
// Mouse:  left = use the current tool, right/middle drag = pan, wheel = zoom.
// Touch:  one finger = use the tool (or pan when no tool is picked), two fingers = pan + pinch zoom.
// Tools:  null (select/pan), 'remove', or a building id. Roads and fences are drawn by dragging; other buildings
//         follow the finger as a ghost and are placed when it lifts (so you can aim on a phone).
// Keys:   Q/Esc drop tool, X remove tool, Ctrl+Z undo, Space pause, F speed, 1-9 tools, WASD/arrows pan.
/* global Phaser */

export class Input {
  constructor(scene, app) {
    this.scene = scene; this.app = app;
    this.cam = scene.cameras.main;
    this.hover = null;        // last pointer over the map
    this.gesture = null;      // current one-finger gesture
    this.pinch = null;        // two-finger state
    this.keys = scene.input.keyboard ? scene.input.keyboard.addKeys('W,A,S,D,UP,DOWN,LEFT,RIGHT', false) : null;
    scene.input.addPointer(2);
    scene.input.mouse && scene.input.mouse.disableContextMenu();
    scene.input.on('pointerdown', p => this.down(p));
    scene.input.on('pointermove', p => this.move(p));
    scene.input.on('pointerup', p => this.up(p));
    scene.input.on('pointerupoutside', p => this.up(p));
    scene.input.on('wheel', (p, objs, dx, dy) => this.zoomAt(p.x, p.y, dy < 0 ? 1.12 : 1 / 1.12));
    if (scene.input.keyboard) scene.input.keyboard.on('keydown', e => this.key(e));
  }

  /** Floating grid coordinates of a screen point. */
  grid(p) {
    const wp = this.cam.getWorldPoint(p.x, p.y), TW = this.app.TW;
    const a = wp.x / (TW / 2), b = wp.y / (TW / 4);
    return [(a + b) / 2, (b - a) / 2];
  }
  cell(p) { const [gx, gy] = this.grid(p); return [Math.floor(gx), Math.floor(gy)]; }
  /** North cell for a building of the current tool centred on the pointer. */
  anchorCell(p) {
    const [w, h] = this.app.data.buildings[this.app.tool].size;
    const [gx, gy] = this.grid(p);
    return [Math.round(gx - w / 2), Math.round(gy - h / 2)];
  }
  /** Where a tap/click puts the current tool: the cell itself for 1×1 things, else centred on the pointer. */
  placeCell(p) { const [w, h] = this.app.data.buildings[this.app.tool].size; return w * h === 1 ? this.cell(p) : this.anchorCell(p); }
  activePointers() { return this.scene.input.manager.pointers.filter(p => p.isDown); }
  isLine(t) { const d = t && this.app.data.buildings[t]; return !!d && (d.kind === 'road' || (d.kind === 'fence' && !d.gate)); }

  // ---------- pointer ----------
  down(p) {
    if (!this.app.session || this.app.modalOpen || !this.app.playing) return;
    const touches = this.activePointers();
    if (touches.length >= 2) {           // second finger: cancel the tool gesture, start pinch/pan
      this.endGesture();
      const [a, b] = touches;
      this.pinch = { d: dist(a, b), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
      return;
    }
    const pan = p.rightButtonDown() || p.middleButtonDown() || !this.app.tool;
    this.gesture = { pan, sx: p.x, sy: p.y, moved: false, last: this.cell(p), sel: !this.app.tool && !p.rightButtonDown() };
    if (pan) return;
    const t = this.app.tool;
    if (t === 'remove') { this.app.session.beginGroup(); this.app.remove(...this.gesture.last); }
    else if (this.isLine(t)) { this.app.session.beginGroup(); this.gesture.line = true; this.app.build(t, ...this.gesture.last); }
    else this.gesture.ghost = true;
    this.refresh(p);
  }

  move(p) {
    if (!this.app.session) return;
    this.hover = p;
    if (this.pinch) {
      const touches = this.activePointers();
      if (touches.length < 2) return;
      const [a, b] = touches, d = dist(a, b), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      this.cam.scrollX -= (mx - this.pinch.mx) / this.cam.zoom; this.cam.scrollY -= (my - this.pinch.my) / this.cam.zoom;
      this.zoomAt(mx, my, d / this.pinch.d);
      this.pinch = { d, mx, my };
      return;
    }
    const g = this.gesture;
    if (g) {
      if (Math.abs(p.x - g.sx) + Math.abs(p.y - g.sy) > 8) g.moved = true;
      if (g.pan) {
        if (!p.isDown) { this.gesture = null; return; }
        this.cam.scrollX -= (p.x - p.prevPosition.x) / this.cam.zoom; this.cam.scrollY -= (p.y - p.prevPosition.y) / this.cam.zoom;
      } else if (p.isDown) {
        const c = this.cell(p);
        if (c[0] !== g.last[0] || c[1] !== g.last[1]) {
          // Roads and fences follow the drag cell by cell (along x, then y), so fast drags leave no gaps.
          for (const q of cellsBetween(g.last, c)) g.line ? this.app.build(this.app.tool, ...q) : this.app.tool === 'remove' && this.app.remove(...q);
          g.last = c;
        }
      }
    }
    this.refresh(p);
  }

  up(p) {
    if (this.pinch) { if (this.activePointers().length < 2) this.pinch = null; return; }
    const g = this.gesture; this.gesture = null;
    if (!g || !this.app.session) return;
    const app = this.app;
    if (g.pan) { if (!g.moved && g.sel) app.select(app.session.world.entAt(...this.cell(p))); }
    else if (g.line || app.tool === 'remove') app.session.endGroup();
    else if (g.ghost) app.build(app.tool, ...this.placeCell(p));
    this.refresh(p);
  }

  endGesture() {
    const g = this.gesture; this.gesture = null;
    if (g && (g.line || this.app.tool === 'remove') && !g.pan) this.app.session.endGroup();
  }

  // ---------- zoom / keys ----------
  zoomAt(sx, sy, f) {
    const cam = this.cam, before = cam.getWorldPoint(sx, sy);
    cam.setZoom(Phaser.Math.Clamp(cam.zoom * f, 0.12, 2.5));
    const after = cam.getWorldPoint(sx, sy);
    cam.scrollX += before.x - after.x; cam.scrollY += before.y - after.y;
  }

  key(e) {
    const app = this.app;
    if (!app.session || app.modalOpen || !app.playing) return;
    if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { app.undo(); e.preventDefault(); return; }
    if (k === 'q' || k === 'escape') app.setTool(null);
    else if (k === 'x' || k === 'delete') app.setTool('remove');
    else if (k === ' ') { app.togglePause(); e.preventDefault(); }
    else if (k === 'f') app.cycleSpeed();
    else {
      const t = Object.values(app.data.buildings).find(b => b.hotkey === e.key && app.session.canUse(b.id));
      if (t) app.setTool(t.id);
    }
    if (this.hover) this.refresh(this.hover);
  }

  update(dt) {
    if (!this.keys || this.app.modalOpen || !this.app.playing) return;
    const k = this.keys, s = 700 * dt / this.cam.zoom;
    if (k.A.isDown || k.LEFT.isDown) this.cam.scrollX -= s;
    if (k.D.isDown || k.RIGHT.isDown) this.cam.scrollX += s;
    if (k.W.isDown || k.UP.isDown) this.cam.scrollY -= s;
    if (k.S.isDown || k.DOWN.isDown) this.cam.scrollY += s;
  }

  /** Recompute the overlay (ghost, hover) for the pointer. */
  refresh(p) {
    const app = this.app, view = this.scene.view;
    if (!app.session) return;
    const o = { selected: app.selected };
    const t = app.tool, mouse = p && !p.wasTouch;
    const showGhost = t && t !== 'remove' && p && (mouse || (this.gesture && (this.gesture.ghost || this.gesture.line)));
    if (showGhost) {
      const def = app.data.buildings[t];
      const [x, y] = this.placeCell(p);
      const reason = app.session.world.check(t, x, y) || app.session.lockReason(t);
      const same = def.kind === 'road' && app.session.world.groundAt(x, y) === def.ground;
      o.ghost = { type: t, x, y, ok: same || (!reason && app.session.town.afford(def.cost)) };
    }
    if (t === 'remove' && p) { o.cell = this.cell(p); o.remove = true; }
    view.drawOverlay(o);
  }
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) || 1;
/** Grid cells stepping from a to b (exclusive of a), moving along x then y like a road would. */
function cellsBetween(a, b) {
  const out = []; let [x, y] = a;
  while (x !== b[0]) { x += Math.sign(b[0] - x); out.push([x, y]); }
  while (y !== b[1]) { y += Math.sign(b[1] - y); out.push([x, y]); }
  return out;
}
