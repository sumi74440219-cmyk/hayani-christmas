// The DOM interface on top of the Phaser canvas: scenario select, top bar (stock, people, happiness), goals,
// toolbar, info panel, modals, toasts. Plain DOM + CSS (css/style.css) so it is easy to restyle and scales with the
// browser on phones.

import { resetSave, writeSave } from '../game/save.js';

const $ = s => document.querySelector(s);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; };
const fmtTime = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const GROUPS = ['roads', 'homes', 'work', 'storage', 'town', 'decor'];

// Small inline icons (no icon font needed).
const SVG = {
  menu: '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path class="f" d="M7 5l12 7-12 7z"/></svg>',
  undo: '<svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/></svg>',
  remove: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  hand: '<svg viewBox="0 0 24 24"><path d="M5 9l7-6 7 6M12 3v18M5 15l7 6 7-6M3 12h18"/></svg>',
  star: '<svg viewBox="0 0 24 24"><path class="f" d="M12 2l3 7 7 .6-5.3 4.7 1.6 7.2L12 17.8 5.7 21.5l1.6-7.2L2 9.6 9 9z"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>',
  people: '<svg viewBox="0 0 24 24"><circle cx="9" cy="7" r="3.2"/><path d="M3 20v-1a6 6 0 0112 0v1"/><circle cx="17" cy="8" r="2.6"/><path d="M16 13.2A5 5 0 0121 18v1"/></svg>',
  happy: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 14.5a5 5 0 008 0"/><path class="f" d="M8.5 9.5h.01M15.5 9.5h.01" stroke-width="3"/></svg>',
  sad: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 16.5a5 5 0 018 0"/><path d="M8.5 9.5h.01M15.5 9.5h.01" stroke-width="3"/></svg>',
  hammer: '<svg viewBox="0 0 24 24"><path d="M14 6l4 4M3 21l9-9M12 4l3-1 6 6-1 3-2 1-7-7z"/></svg>',
};

export class UI {
  constructor(app) {
    this.app = app; this.dirty = true; this._clock = 0; this._toastT = null; this._lastToast = ''; this._unlocked = new Set();
  }
  get data() { return this.app.data; }
  art(p) { return this.data.config.artRoot + p; }
  iconSrc(res, size = '64') { return this.art(this.data.art.icons[this.data.resources[res].icon][size]); }
  costHtml(cost, cls = 'cost') {
    return `<span class="${cls}">${Object.entries(cost).map(([r, n]) => `<span><img src="${this.iconSrc(r, '32')}" alt="">${n}</span>`).join('') || '<span>free</span>'}</span>`;
  }
  goalIcon(g) {
    if (g.type === 'population') return `<span class="gi">${SVG.people}</span>`;
    if (g.type === 'happiness') return `<span class="gi">${SVG.happy}</span>`;
    if (g.type === 'resource') return `<img src="${this.iconSrc(g.res, '32')}" alt="">`;
    return `<img src="${this.app.thumbs[g.building] || ''}" alt="">`;
  }

  // ---------- boot ----------
  loading(p) { const b = $('#loading i'); if (b) b.style.width = Math.round(p * 100) + '%'; }
  fatal(msg) { $('#loading p').textContent = 'Could not start: ' + msg + ' (serve the folder over http, see README)'; }
  ready() {
    $('#loading').hidden = true;
    $('#btn-menu').innerHTML = SVG.menu;
    $('#btn-menu').onclick = () => this.pauseMenu();
    $('#btn-undo').innerHTML = SVG.undo; $('#btn-undo').onclick = () => this.app.undo();
    $('#btn-remove').innerHTML = SVG.remove; $('#btn-remove').onclick = () => this.app.setTool('remove');
    const sp = $('#speed'); sp.innerHTML = '';
    for (const s of this.data.config.speeds) {
      const b = el('button', 'sp', s === 0 ? SVG.pause : `${SVG.play}<b>${s}×</b>`);
      b.dataset.s = s; b.title = s === 0 ? 'Pause (Space)' : `Speed ${s}× (F)`;
      b.onclick = () => this.app.setSpeed(s);
      sp.append(b);
    }
    const st = $('#stock'); st.innerHTML = '';
    for (const r of Object.keys(this.data.resources)) {
      const c = el('div', 'res', `<img src="${this.iconSrc(r, '32')}" alt=""><b></b><small></small>`);
      c.dataset.res = r; c.title = this.data.resources[r].name; st.append(c);
    }
    $('#pop').innerHTML = `${SVG.people}<b></b><small></small>`;
    $('#happy').innerHTML = `<span class="face"></span><b></b>`;
    $('#panel-close').onclick = () => this.app.select(null);
  }

  // ---------- scenario select ----------
  showMenu() {
    const app = this.app;
    app.playing = false; this.closeModal();
    $('#hud').hidden = true; $('#menu').hidden = false;
    const grid = $('#levels'); grid.innerHTML = '';
    let firstOpen = 0;
    this.data.levels.forEach((l, i) => {
      const open = app.isUnlocked(i), rec = app.save.levels[l.id];
      if (open && !l.sandbox) firstOpen = i;
      const c = el('button', 'lvl' + (open ? '' : ' locked') + (rec ? ' done' : '') + (l.sandbox ? ' sandbox' : ''));
      const goals = l.sandbox ? '<span>자유 건설</span>' : l.goals.map(g => `<span>${this.goalIcon(g)}${g.type === 'happiness' ? g.value + '%' : g.count}</span>`).join('');
      const stars = l.sandbox ? '' : [1, 2, 3].map(k => `<i class="${rec && rec.stars >= k ? 'on' : ''}">${SVG.star}</i>`).join('');
      c.innerHTML = `<div class="num">${open ? (l.sandbox ? SVG.hammer : i + 1) : SVG.lock}</div><div class="nm">${esc(l.name)}</div><div class="gl">${goals}</div><div class="st">${stars}</div>`;
      c.disabled = !open;
      c.onclick = () => this.levelChosen(i);
      c.onmouseenter = () => open && app.preview(i);
      grid.append(c);
    });
    app.preview(firstOpen);
    $('#btn-hd').checked = app.TW >= 256;
    $('#btn-hd').onchange = e => { app.save.settings.hd = e.target.checked; writeSave(app.save); location.reload(); };
    $('#btn-reset').onclick = () => this.confirm('Reset all progress?', 'Stars, times and the saved town are deleted.', 'Reset', () => { resetSave(); location.reload(); });
  }
  levelChosen(i) {
    const app = this.app, l = this.data.levels[i], r = app.save.resume;
    if (r && r.level === l.id) {
      this.modal(`<h2>${esc(l.name)}</h2><p>You have a town in progress here.</p>`,
        [['이어하기', () => this.go(i, true), 'primary'], ['새로 시작', () => this.go(i, false)]]);
    } else this.go(i, false);
  }
  go(i, resume) { this.closeModal(); $('#menu').hidden = true; this.app.startLevel(i, resume); }

  // ---------- in a scenario ----------
  enterLevel(s) {
    $('#hud').hidden = false;
    $('#lvl-name').textContent = s.level.sandbox ? s.level.name : `${s.levelIndex + 1}. ${s.level.name}`;
    const tb = $('#tools'); tb.innerHTML = '';
    const hand = el('button', 'tool', `<span class="ic">${SVG.hand}</span><small>Move</small>`);
    hand.dataset.tool = ''; hand.title = 'Select / move the map (Q)'; hand.onclick = () => this.app.setTool(null);
    tb.append(hand);
    let group = null;
    const ids = s.level.tools.slice().sort((a, b) => GROUPS.indexOf(this.data.buildings[a].group) - GROUPS.indexOf(this.data.buildings[b].group));
    for (const id of ids) {
      const def = this.data.buildings[id];
      if (def.group !== group) { tb.append(el('div', 'gsep')); group = def.group; }
      const b = el('button', 'tool', `<img src="${this.app.thumbs[id]}" alt="">${this.costHtml(def.cost)}<i class="lk">${SVG.lock}</i>`);
      b.dataset.tool = id; b.title = `${def.name}${def.hotkey ? ' [' + def.hotkey + ']' : ''}`;
      b.onclick = () => this.app.setTool(id);
      tb.append(b);
    }
    $('#goals').innerHTML = s.level.sandbox ? '<div class="goal sandbox">자유 건설</div>'
      : s.goalProgress().map((g, i) => `<div class="goal" data-i="${i}">${this.goalIcon(g)}<span class="gl">${esc(g.label)}</span><span class="gn"></span><i><b></b></i></div>`).join('');
    this._unlocked = new Set(s.level.tools.filter(t => !s.lockReason(t)));
    this.toolChanged(); this.showPanel(null); this.dirty = true; this.frame(0);
  }
  toolChanged() {
    const t = this.app.tool || '';
    document.querySelectorAll('#tools .tool').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
    $('#btn-remove').classList.toggle('on', t === 'remove');
    const hint = $('#hint');
    if (t && t !== 'remove') {
      const def = this.data.buildings[t];
      hint.innerHTML = `<b>${esc(def.name)}</b> ${this.costHtml(def.cost)} ${esc(def.help || '')}`;
    } else if (t === 'remove') hint.textContent = 'Remove: tap or drag. Buildings give back half (all while still being built). Trees and rocks are cleared for a little wood or stone.';
    else hint.textContent = '';
    hint.hidden = !hint.textContent;
  }
  speedChanged() {
    document.querySelectorAll('#speed .sp').forEach(b => b.classList.toggle('on', +b.dataset.s === this.app.speed));
  }

  /** Called every frame while a scenario runs; the DOM is only touched a few times per second. */
  frame(dt) {
    this._clock += dt;
    if (!this.dirty && this._clock < 0.25) return;
    this._clock = 0; this.dirty = false;
    const s = this.app.session, t = s.town;
    for (const c of document.querySelectorAll('#stock .res')) {
      const r = c.dataset.res, cap = t.cap[r];
      c.querySelector('b').textContent = Math.floor(t.stock[r]);
      c.querySelector('small').textContent = cap === Infinity ? '' : '/' + cap;
      c.classList.toggle('full', cap !== Infinity && t.stock[r] >= cap);
      c.classList.toggle('empty', r === 'food' && t.starving);
    }
    $('#pop b').textContent = t.people; $('#pop small').textContent = '/' + t.housing;
    $('#pop').title = `People ${t.people}, homes for ${t.housing}. Jobs filled ${t.employed}/${t.jobs}`;
    const hp = Math.round(t.happiness);
    $('#happy b').textContent = hp + '%';
    $('#happy .face').innerHTML = hp >= 50 ? SVG.happy : SVG.sad;
    $('#happy').className = hp >= 70 ? 'good' : hp < 35 ? 'bad' : '';
    $('#happy').title = t.starving ? 'People are hungry: build farms!' : 'Average happiness of the homes';
    $('#clock').textContent = fmtTime(s.time);
    s.goalProgress().forEach((g, i) => {
      const e = document.querySelector(`.goal[data-i="${i}"]`); if (!e) return;
      e.querySelector('.gn').textContent = g.type === 'happiness' ? `${g.have}%` : `${g.have}/${g.need}`;
      e.querySelector('b').style.width = (100 * Math.min(1, g.have / g.need)) + '%';
      e.classList.toggle('done', g.done);
    });
    document.querySelectorAll('#tools .tool').forEach(b => {
      const id = b.dataset.tool, d = this.data.buildings[id]; if (!d) return;
      const lock = s.lockReason(id);
      b.classList.toggle('poor', !t.afford(d.cost));
      b.classList.toggle('locked', !!lock && !/^Only/.test(lock));
      b.title = `${d.name}${d.hotkey ? ' [' + d.hotkey + ']' : ''}${lock ? ' (' + lock + ')' : ''}`;
      if (!lock && !this._unlocked.has(id)) { this._unlocked.add(id); if (d.unlock) this.note(`${d.name} unlocked!`); }
    });
    $('#btn-undo').disabled = !s.undoStack.length;
    if (this.app.selected) this.fillPanel(this.app.selected);
  }

  // ---------- info panel ----------
  showPanel(ent) { $('#panel').hidden = !ent; if (ent) this.fillPanel(ent, true); }
  fillPanel(ent, full = false) {
    const app = this.app, s = app.session, t = s.town, D = this.data, def = ent.def;
    if (!s.world.ents.has(ent.id)) { app.select(null); return; }
    const bar = f => `<div class="bar"><b style="width:${Math.round(Math.max(0, Math.min(1, f)) * 100)}%"></b></div>`;
    const workers = () => `<div class="row"><label>Workers</label><b>${ent.staff}/${def.workers}</b>${ent.done && ent.connected && ent.staff < def.workers ? ' <em>need more people</em>' : ''}</div>`;
    let body = '', status = '';
    if (def.buildTime && !ent.done) {
      const hall = s.world.hall();
      status = !ent.connected ? '<b class="bad">Needs a road to the town hall</b>'
        : ent.kind !== 'hall' && !(hall && hall.done) ? 'Waiting for the town hall' : ent.building ? 'Builders at work' : 'Waiting for a free builder';
      body = `<div class="row"><label>Stage</label><b>${ent.stage} of 3</b></div>${bar(ent.progress)}<p>${esc(def.help || '')}</p>`;
    } else switch (ent.kind) {
      case 'hall':
        status = `${t.people} people, homes for ${t.housing}`;
        body = `<div class="row"><label>Jobs</label><b>${t.employed}/${t.jobs}</b> filled</div>
          <div class="row"><label>Builders</label><b>${s.sim.activeSites}/${D.config.builders}</b> busy</div>
          <div class="row"><label>Taxes</label><b>${(t.people * t.happiness / 100 * D.config.population.taxPerPersonPerMin).toFixed(1)}</b> gold/min</div>
          <div class="row"><label>Food</label><b>${(t.pop * D.config.population.foodPerPersonPerMin).toFixed(1)}</b> eaten/min</div>`;
        break;
      case 'house':
        status = !ent.connected ? '<b class="bad">Needs a road to the town hall</b>' : `Happiness ${ent.happy}%`;
        body = `<div class="row"><label>Living</label><b>${Math.floor(ent.residents)}/${def.housing}</b></div>${bar(ent.residents / def.housing)}
          <div class="why">${ent.why.map(([k, v]) => `<span class="${v < 0 ? 'neg' : ''}">${esc(k)} <b>${v > 0 && k !== 'Base' ? '+' : ''}${v}</b></span>`).join('')}</div>
          ${ent.happy < D.config.population.moveInHappiness ? '<p class="bad">Too unhappy: nobody moves in.</p>' : ''}${t.stock.food <= 0 ? '<p class="bad">No food: nobody moves in.</p>' : ''}`;
        break;
      case 'gatherer': {
        const st = ent.crew.map(k => k.state), res = D.resources[def.gather].name.toLowerCase();
        status = !ent.connected ? '<b class="bad">Needs a road to the town hall</b>' : !ent.staff ? '<b class="bad">No workers: build homes</b>'
          : st.includes('full') ? `<b class="bad">Storage full: build a store or spend ${res}</b>` : st.every(x => x === 'none') ? `<b class="bad">Nothing left to gather in range</b>` : `Gathering ${res}`;
        body = `${workers()}<p>${esc(def.help)}</p>`;
        break;
      }
      case 'farm':
        status = !ent.connected ? '<b class="bad">Needs a road to the town hall</b>' : !ent.staff ? '<b class="bad">No farmers: build homes</b>' : ent.grow >= 1 ? '<b class="bad">Ripe, but the granary is full</b>' : 'Growing wheat';
        body = `${workers()}<div class="row"><label>Crop</label>${bar(ent.grow)}</div><p>${def.yield} food every ${def.growTime} s with ${def.workers} farmers.</p>`;
        break;
      case 'storage': {
        const r = Object.keys(def.storage)[0];
        status = `${D.resources[r].name}: ${Math.floor(t.stock[r])}/${t.cap[r]}`;
        body = `${bar(t.stock[r] / t.cap[r])}<p>${esc(def.help)}</p>`;
        break;
      }
      case 'amenity': case 'decor':
        status = def.workers && !ent.staff ? '<b class="bad">No workers</b>' : `+${def.happiness}% within ${def.radius} cells`;
        body = (def.workers ? workers() : '') + `<p>${esc(def.help)}</p>`;
        break;
      case 'node': {
        const total = Object.values(def.yield)[0], r = Object.keys(def.yield)[0];
        status = ent.amount > 0 ? `${ent.amount}/${total} ${D.resources[r].name.toLowerCase()} left` : `Stump: grows back in ${Math.ceil(def.regrow - ent.regrowT)} s`;
        body = `${bar(ent.amount > 0 ? ent.amount / total : ent.regrowT / def.regrow)}<p>Woodcutters and quarries gather this. Remove clears it for good: ${this.costHtml(def.clear || {}, 'cost inline')}</p>`;
        break;
      }
      case 'fence': status = def.gate ? 'Gate' : 'Fence'; break;
      default: status = def.help || '';
    }
    if (full) {
      $('#panel-title').textContent = def.name;
      const acts = $('#panel-acts'); acts.innerHTML = '';
      if (!ent.locked) acts.append(btn(`${SVG.remove} ${ent.kind === 'node' ? 'Clear' : 'Remove'}`, () => app.remove(ent.x, ent.y)));
    }
    $('#panel-body').innerHTML = body;
    $('#panel-status').innerHTML = status;
  }

  // ---------- modals ----------
  modal(html, buttons, cls = '') {
    this.app.modalOpen = true;
    const m = $('#modal'), card = m.querySelector('.card');
    card.className = 'card ' + cls; card.innerHTML = html;
    const row = el('div', 'btns');
    for (const [label, fn, c] of buttons) { const b = el('button', c || '', label); b.onclick = fn; row.append(b); }
    card.append(row); m.hidden = false;
    const first = row.querySelector('button'); first && first.focus();
  }
  closeModal() { $('#modal').hidden = true; this.app.modalOpen = false; }
  confirm(title, text, ok, fn) { this.modal(`<h2>${esc(title)}</h2><p>${esc(text)}</p>`, [[ok, () => { this.closeModal(); fn(); }, 'danger'], ['Cancel', () => this.closeModal()]]); }

  goalsHtml(level) {
    if (level.sandbox) return '<p>자유롭게 마을을 꾸며 보세요.</p>';
    const s = this.app.session && this.app.session.level === level ? this.app.session : null;
    const labels = s ? s.goalProgress().map(g => g.label) : level.goals.map(g => g.type);
    return `<div class="goals-big">${level.goals.map((g, i) => `<div>${this.goalIcon(g)}<b>${esc(labels[i])}</b></div>`).join('')}</div>`;
  }
  brief(level, onStart) {
    const tips = (level.tips || []).map(t => `<li>${esc(t)}</li>`).join('');
    this.modal(`<div class="kicker">${level.sandbox ? '자유 건설' : 'Scenario ' + (level.index + 1)}</div><h2>${esc(level.name)}</h2><p>${esc(level.brief || '')}</p>
      <h3>${level.sandbox ? '자유 건설' : 'Goals'}</h3>${this.goalsHtml(level)}${tips ? `<ul class="tips">${tips}</ul>` : ''}
      <p class="small">시작 자원 ${this.costHtml(level.start, 'cost inline')}${level.sandbox ? '' : ` · 3 stars under ${fmtTime(level.stars[0])}`}</p>`,
    [['Start', () => { this.closeModal(); onStart(); }, 'primary']], 'brief');
  }
  win(s, p) {
    const n = s.levelIndex, next = this.data.levels[n + 1];
    const stars = [1, 2, 3].map(k => `<i class="${p.stars >= k ? 'on' : ''}">${SVG.star}</i>`).join('');
    this.app.saveResume();
    this.modal(`<div class="kicker">Scenario ${n + 1} complete</div><h2>${esc(s.level.name)}</h2><div class="bigstars">${stars}</div>
      <p>Time ${fmtTime(p.time)} · 3 stars under ${fmtTime(s.level.stars[0])}, 2 under ${fmtTime(s.level.stars[1])}</p>
      <p>${s.town.people} people · ${Math.round(s.town.happiness)}% happy</p>`,
    [...(next ? [[next.sandbox ? '자유 건설' : 'Next scenario', () => this.go(n + 1, false), 'primary']] : [['All done!', () => this.showMenu(), 'primary']]),
      ['계속 건설', () => { this.closeModal(); s.won = false; s.level = { ...s.level, sandbox: true }; this.app.setSpeed(1); }],
      ['마을 선택', () => this.showMenu()]], 'win');
  }
  pauseMenu() {
    const app = this.app, prev = app.speed; app.setSpeed(0);
    const back = () => { this.closeModal(); app.setSpeed(prev || app.lastSpeed); };
    this.modal(`<h2>Paused</h2>${this.goalsHtml(app.session.level)}<details><summary>How to play</summary><ul class="tips">
      <li>Pick a building in the toolbar, then tap the map. Drag to lay roads and fences.</li>
      <li>Everything needs a road that leads back to the town hall. Builders work on 2 sites at a time.</li>
      <li>People move into homes while there is food and they are at least 30% happy. They work in your farms, woodcutters, quarries and markets.</li>
      <li>Tap a building to see what it needs. Undo: Ctrl+Z. Remove: X.</li>
      <li>Move the map: drag with no tool, right-drag, WASD, or two fingers. Zoom: wheel or pinch.</li></ul></details>`,
    [['Resume', back, 'primary'], ['Restart', () => this.confirm('Restart this scenario?', 'Your town here is cleared.', 'Restart', () => { app.save.resume = null; writeSave(app.save); this.go(app.session.levelIndex, false); })], ['마을 선택', () => { this.closeModal(); app.toMenu(); }]]);
  }
  toast(msg) { this._show(msg, 'bad'); }
  note(msg) { this._show(msg, 'good'); }
  _show(msg, cls) {
    if (msg === this._lastToast && this._toastT) return;
    const t = $('#toast'); t.textContent = msg; t.className = cls; t.hidden = false; this._lastToast = msg;
    clearTimeout(this._toastT); this._toastT = setTimeout(() => { t.hidden = true; this._toastT = null; this._lastToast = ''; }, 1700);
  }
}
const btn = (html, fn) => { const b = el('button', 'act', html); b.onclick = fn; return b; };
