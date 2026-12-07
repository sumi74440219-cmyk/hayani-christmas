// Progress in localStorage: stars and best time per level, plus the town of the scenario you left
// (so "Continue" puts you back where you were). Every access is wrapped: private windows can throw.

const KEY = 'hayani-christmas-v1';

export function loadSave() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.levels) return s; } catch (e) { /* no storage */ }
  return { levels: {}, resume: null, settings: {} };
}
export function writeSave(save) {
  try { localStorage.setItem(KEY, JSON.stringify(save)); } catch (e) { /* full or blocked: play on without saving */ }
}
/** Record a finished level, keeping the best stars and time. */
export function recordWin(save, levelId, stars, time) {
  const prev = save.levels[levelId] || { stars: 0, best: Infinity };
  save.levels[levelId] = { stars: Math.max(prev.stars, stars), best: Math.min(prev.best ?? Infinity, Math.round(time)) };
  if (save.resume && save.resume.level === levelId) save.resume = null;
  writeSave(save);
}
/** Level n (0-based) is open when it's the first one or the one before it is done. */
export function isUnlocked(save, levels, n) {
  return n === 0 || !!save.levels[levels[n - 1].id] || !!save.settings.unlockAll;
}
export function resetSave() { try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ } }
