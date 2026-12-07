// Loads every JSON file the game needs and checks that they reference each other correctly.
// Works in the browser (fetch) and in Node (tests/run-levels.mjs passes an fs-based reader).
//
// The result `data` object is what every other module receives:
//   data.config, data.resources, data.buildings, data.levels (array, in index order)
//   data.art = { sprites, tiles, icons, fx, fences }  (the Medieval Colony kit manifests)

export const GOAL_TYPES = ['population', 'happiness', 'resource', 'built'];

/**
 * @param {(path: string) => Promise<any>} readJson  reads a JSON file relative to the game root
 * @returns {Promise<object>} data
 */
export async function loadGameData(readJson) {
  const [config, resources, buildings, levelIndex] = await Promise.all(
    ['config', 'resources', 'buildings', 'levels/index'].map(n => readJson(`data/${n}.json`)));
  strip(config); strip(config.terrain); strip(config.nature); strip(config.tokens); strip(config.baseStorage);
  strip(config.population); strip(config.happiness); strip(resources); strip(buildings);
  const root = config.artRoot;
  const [sprites, tiles, icons, fx, fences] = await Promise.all(
    ['sprites', 'tiles', 'icons', 'fx', 'fences'].map(n => readJson(`${root}data/${n}.json`)));
  const levels = await Promise.all(levelIndex.levels.map(f => readJson(`data/levels/${f}`)));
  const data = {
    config, resources, buildings, levels,
    art: { sprites: sprites.sprites, tiles: tiles.tiles, icons: icons.icons, fx: fx.fx, fences: fences.pieces },
  };
  normalise(data);
  data.errors = validate(data);
  return data;
}

/** Drop "_doc" comment keys so loops over the objects only see real entries. */
function strip(o) { if (o) for (const k of Object.keys(o)) if (k.startsWith('_')) delete o[k]; }

/** Fill defaults so the rest of the code can rely on them. */
function normalise(data) {
  const { buildings, art } = data;
  for (const [id, b] of Object.entries(buildings)) {
    b.id = id;
    b.cost = b.cost || {};
    b.buildTime = b.buildTime || 0;
    b.workers = b.workers || 0;
    if (b.road === undefined) b.road = !['node', 'scenery', 'road'].includes(b.kind);
    if (b.kind === 'node' || b.kind === 'scenery') { b.size = [1, 1]; b.stages = [[b.sprite]]; }
    if (b.kind === 'fence') b.size = [1, 1];
    if (b.kind === 'road') b.size = [1, 1];
    // Layers: "name" -> { s: "name", at: [0, 0] }. A building with one look uses it for all 3 stages.
    b.stages = (b.stages || []).map(st => st.map(L => typeof L === 'string' ? { s: L, at: [0, 0] } : { at: [0, 0], ...L }));
    while (b.stages.length && b.stages.length < 3) b.stages.push(b.stages[b.stages.length - 1]);
    if (!b.size) {
      const first = b.stages[2] && b.stages[2][0], sp = first && art.sprites[spriteNames(first)[0]];
      b.size = sp ? sp.footprint.slice() : [1, 1];
    }
  }
  data.levels.forEach((l, i) => {
    l.index = i;
    l.objects = l.objects || [];
    l.tools = l.tools || [];
    l.goals = l.goals || [];
    l.stars = l.stars || [600, 1200];
    l.start = l.start || {};
  });
}

/** Every sprite name a layer may show. */
export function spriteNames(L) { return L.grow || (Array.isArray(L.s) ? L.s : [L.s]); }

/** Returns a list of human readable problems (empty = all good). */
export function validate(data) {
  const errs = [], { resources, buildings, levels, art, config } = data;
  for (const [id, r] of Object.entries(resources)) if (!art.icons[r.icon]) errs.push(`resource ${id}: icon "${r.icon}" not in icons.json`);
  const resOk = (obj, tag) => { for (const k of Object.keys(obj || {})) if (!resources[k]) errs.push(`${tag}: unknown resource "${k}"`); };
  for (const [id, b] of Object.entries(buildings)) {
    resOk(b.cost, `building ${id} cost`); resOk(b.storage, `building ${id} storage`); resOk(b.yield, `building ${id} yield`); resOk(b.clear, `building ${id} clear`);
    if (b.gather && !resources[b.gather]) errs.push(`building ${id}: gather "${b.gather}" is not a resource`);
    if (b.ground && !config.terrain[b.ground]) errs.push(`building ${id}: ground "${b.ground}" not in config.terrain`);
    if (!['road', 'fence'].includes(b.kind) && b.stages.length !== 3) errs.push(`building ${id}: needs 3 stages`);
    for (const st of b.stages) for (const L of st) {
      for (const s of spriteNames(L)) if (!art.sprites[s]) errs.push(`building ${id}: sprite "${s}" not in sprites.json`);
      const sp = art.sprites[spriteNames(L)[0]];
      if (sp && (L.at[0] + sp.footprint[0] > b.size[0] || L.at[1] + sp.footprint[1] > b.size[1])) errs.push(`building ${id}: layer "${spriteNames(L)[0]}" at ${L.at} sticks out of the ${b.size} footprint`);
      if (L.fill && !resources[L.fill]) errs.push(`building ${id}: fill "${L.fill}" is not a resource`);
    }
  }
  for (const [ch, id] of Object.entries(config.nature)) if (!buildings[id]) errs.push(`config.nature: "${ch}" -> unknown building "${id}"`);
  levels.forEach((l, i) => {
    const tag = `level ${i + 1} (${l.name})`;
    const [W, H] = l.size;
    if (l.ground.length !== H || l.ground.some(r => r.length !== W)) errs.push(`${tag}: ground must be ${H} rows of ${W} letters`);
    if (l.nature && (l.nature.length !== H || l.nature.some(r => r.length !== W))) errs.push(`${tag}: nature must be ${H} rows of ${W} letters`);
    for (const r of l.ground) for (const ch of r) if (!config.terrain[ch]) errs.push(`${tag}: unknown ground letter "${ch}"`);
    for (const r of l.nature || []) for (const ch of r) if (ch !== '.' && !config.nature[ch]) errs.push(`${tag}: unknown nature letter "${ch}"`);
    for (const t of l.tools) if (!buildings[t]) errs.push(`${tag}: unknown tool "${t}"`);
    for (const o of l.objects) if (!buildings[o.type]) errs.push(`${tag}: unknown object "${o.type}"`);
    resOk(l.start, `${tag} start`);
    for (const g of l.goals) {
      if (!GOAL_TYPES.includes(g.type)) errs.push(`${tag}: goal type "${g.type}" unknown`);
      if (g.type === 'resource' && !resources[g.res]) errs.push(`${tag}: goal resource "${g.res}" unknown`);
      if (g.type === 'built' && !buildings[g.building]) errs.push(`${tag}: goal building "${g.building}" unknown`);
    }
    if (!l.sandbox && !l.goals.length) errs.push(`${tag}: no goals (set "sandbox": true for a free-play map)`);
  });
  return errs;
}
