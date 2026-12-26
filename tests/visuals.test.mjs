// The visualizers: choosing them, what they read, that they never flash, and full screen.
import fs from 'node:fs';
import path from 'node:path';
import { scene, wait } from './app.mjs';

const kinds = ['magnet', 'flow', 'lathe', 'horizon'];
const drawing = () => $('playing-cover').classList.contains('visual');
const on = app => app.until('a visualizer', drawing), off = app => app.until('the cover', () => !$('playing-cover').classList.contains('visual'));
// The parts of songs that were read for drawing; they are gone when nobody looks.
const read = app => { try { return fs.readdirSync(path.join(app.dir, 'hearing.dev')).length; } catch { return 0; } };
const files = async (app, what, right) => { for (let i = 0; i < 100; i++) { if (right(read(app))) return; await wait(50); } await app.is(`${what}, but there are ${read(app)} files`, false); };
const begin = async app => { await app.play(); await app.invoke('repeat', { mode: 'one' }); await app.settled(); await app.view(true); };
const noTooltip = app => app.is('no tooltip over the picture', () => {
  const r = $('playing-cover').getBoundingClientRect();
  return [...Array(9)].every((_, i) => { for (let e = document.elementFromPoint(r.x + r.width * (.2 + .3 * (i % 3)), r.y + r.height * (.2 + .3 * Math.floor(i / 3))); e; e = e.parentElement) if (e.title || e.dataset.tip) return false; return true; });
});

scene('A click on the cover shows a visualizer, and the sound stays bit-perfect', async app => {
  await app.is('nothing is loaded before it is wanted', () => !performance.getEntriesByType('resource').some(e => e.name.includes('visuals')));
  await app.view(true); await app.is('there is nothing to draw without music', () => $('visual-switch').disabled && $('visual-choose').disabled); await app.view(false);
  await begin(app); await app.is('the cover comes first', () => !$('playing-cover').classList.contains('visual')); await app.is('and nothing is read', read(app) === 0);
  await app.click('#visual-switch'); await on(app); await files(app, 'this song is read, and the next at most', n => n === 1 || n === 2);
  await app.until('bit-perfect', async () => { const s = await status(); return s.playing && s.signal?.verdict === 'bit-perfect'; }); await noTooltip(app);
  await app.click('#visual-switch'); await off(app); await files(app, 'nothing is left', n => n === 0);
  await app.click('#visual-switch'); await on(app); await app.view(false); await files(app, 'nothing is read while it is closed', n => n === 0);
  await app.view(true); await on(app); await files(app, 'it reads again', n => n > 0);
  await app.js(() => { $('queue-clear').click(); }); await app.until('cleared', () => queue() === '1*'); await app.js(() => $('queue-clear').click()); await off(app); await files(app, 'nothing is left without a queue', n => n === 0);
  await app.js(() => $('queue-undo').click()); await on(app);
});

scene('Visualizers are chosen with the mouse or the keys', async app => {
  await begin(app); const chosen = (what, id) => app.until(what, i => localStorage.visual === i, id);
  await app.click('#visual-switch', 0, 'right'); await app.until('a right click opens the menu at the cover', () => !$('visuals').hidden && document.activeElement.textContent === 'Cover' && document.activeElement.ariaChecked === 'true');
  await app.is('it has them all', n => $('visuals').children.length === n + 1, kinds.length);
  await app.key('ArrowDown'); await app.key('ArrowDown'); await app.key('Enter'); await on(app); await chosen('arrows and Enter', 'flow');
  await app.key('.'); await chosen('. is the next', 'lathe'); await app.key('.'); await chosen('and the next', 'horizon'); await app.key('.'); await chosen('and around', 'magnet'); await app.key(','); await chosen(', is the one before', 'horizon');
  await app.key('v'); await off(app); await app.key('v'); await on(app);
  await app.mouse('Moved', 340, 280); await app.click('#visual-choose'); await app.until('the button opens the same menu', () => !$('visuals').hidden);
  await app.key('Escape'); await app.until('Esc closes only the menu', () => $('visuals').hidden && !$('playing').hidden);
  await app.key(' '); await app.until('space still pauses', async () => !(await status()).playing); await app.key(' '); await app.playing();
  for (let i = 0; i < 12; i++) await app.key(i % 3 ? '.' : 'v');
  if (!await app.js(drawing)) await app.key('v'); await on(app); await wait(500);
  await app.is('quick changes leave no errors', () => $('visual').getContext('webgl2').getError() === 0 && $('notice').hidden);
  const last = await app.js(() => localStorage.visual); await wait(1500); await app.restart(); await app.click('#now'); await on(app); await chosen('kept after a restart', last);
});

scene('When the graphics fail it starts once more, then shows the cover', async app => {
  await begin(app); await app.click('#visual-switch'); await on(app); await wait(500);
  const lose = () => app.js(() => { window.old = $('visual'); window.old.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext(); });
  await lose(); await app.until('it draws again', () => window.old !== $('visual') && $('playing-cover').classList.contains('visual') && $('visual').width > 100 && $('visual').getContext('webgl2').getError() === 0);
  await lose(); await app.until('the cover, with a word about it', () => !$('playing-cover').classList.contains('visual') && !$('notice').hidden);
});

// Three flashes in a second can harm people with epilepsy (WCAG 2.3.1). A flash is a change of brightness by a
// tenth, there and back. Whole picture and quarters are measured, at 16 × 16.
const meter = async ms => {
  const small = Object.assign(document.createElement('canvas'), { width: 16, height: 16 }).getContext('2d', { willReadFrequently: true }), linear = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4, rows = [];
  let frames = 0; const end = performance.now() + ms;
  await new Promise(done => { const look = t => {
    frames++; if (!rows.length || t - rows.at(-1).t > 15) { small.drawImage($('visual'), 0, 0, 16, 16); const d = small.getImageData(0, 0, 16, 16).data, y = []; for (let i = 0; i < d.length; i += 4) y.push(.2126 * linear(d[i]) + .7152 * linear(d[i + 1]) + .0722 * linear(d[i + 2])); rows.push({ t, y }); }
    t < end ? next() : done(); }, next = () => setTimeout(() => requestAnimationFrame(look)); next(); }); // after the frame is drawn, before it is gone
  const flashes = part => { const turns = []; let ref = part(rows[0]), way = 0; for (const r of rows) { const v = part(r); if (way >= 0 && v < ref - .1) { turns.push(r.t); way = -1; ref = v; } else if (way <= 0 && v > ref + .1) { turns.push(r.t); way = 1; ref = v; } else if (way > 0) ref = Math.max(ref, v); else if (way < 0) ref = Math.min(ref, v); } return Math.max(0, ...turns.map(t => turns.filter(u => u >= t && u < t + 1000).length / 2)); };
  const mean = l => l.reduce((a, b) => a + b, 0) / l.length, whole = r => mean(r.y), quarter = k => r => mean(r.y.filter((_, i) => (i % 16 < 8 ? 0 : 1) + (i < 128 ? 0 : 2) === k));
  return { frames, light: Math.max(...rows.map(whole)), flashes: Math.max(flashes(whole), ...[0, 1, 2, 3].map(k => flashes(quarter(k)))) };
};
const measured = async (app, id) => { const m = await app.js(meter, 3000); await app.is(`${id} draws, and does not flash: ${JSON.stringify(m)}`, m.frames > 60 && m.light > .005 && m.flashes <= 3 && await app.js(() => $('visual').getContext('webgl2').getError() === 0)); };

scene('No visualizer flashes', async app => {
  await app.invoke('set_volume', { volume: 0, save: false }); await begin(app); await app.until('it is silent', async () => (await status()).signal?.verdict === 'volume');
  await app.click('#visual-switch'); await on(app);
  for (const id of kinds) { await app.until(id, i => { if (localStorage.visual === i) return true; document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '.', bubbles: true })); }, id); await wait(2500); await measured(app, id); }
}, { music: true });

scene('Full screen: F for the picture, F11 for the whole player, Esc for one step back', async app => {
  await app.realSize();
  await app.js(() => { window.locks = 0; const w = navigator.wakeLock, old = w.request.bind(w); w.request = async t => { const l = await old(t); window.locks++; l.addEventListener('release', () => window.locks--); return l; }; });
  // full: the window has the whole screen. fill: only cover or visualizer. playing: Now Playing is open.
  const state = async (what, full, fill, playing) => { await app.until(what, async (a, b, c) => { const has = n => $('app').classList.contains(n); return await window.__TAURI__.window.getCurrentWindow().isFullscreen() === a && has('full') === a && has('fill') === b && $('playing').hidden === !c; }, full, fill, playing); await app.settled(); await wait(250); };
  await app.invoke('set_volume', { volume: 0, save: false });
  await app.key('f'); await wait(300); await app.is('F does nothing without music', () => !$('app').classList.contains('fill'));
  await app.key('F11'); await state('F11 in the library', true, false, false); await app.key('Escape'); await state('Esc leaves', false, false, false);
  await app.play(); await app.invoke('repeat', { mode: 'one' });
  await app.key('f'); await state('F fills the screen with the cover', true, true, true);
  await app.is('the title is above the bar', () => $('playing-text').getBoundingClientRect().bottom <= $('bar').getBoundingClientRect().top && $('playing-cover').getBoundingClientRect().top >= 12);
  await app.key('v'); await on(app); await noTooltip(app); await app.until('the screen stays on', () => window.locks === 1);
  await app.mouse('Moved', 700, 300); await app.mouse('Moved', 710, 310); await app.until('the mouse brings the controls', () => $('app').classList.contains('awake'));
  await app.until('and they go, with the pointer', () => !$('app').classList.contains('awake') && getComputedStyle($('bar')).opacity === '0' && getComputedStyle($('visual-switch')).cursor === 'none');
  await app.is('the picture covers the whole screen', () => { const r = $('visual').getBoundingClientRect(); return r.x === 0 && r.y === 0 && r.width === innerWidth && r.height === innerHeight && Math.abs(innerWidth - screen.width) < 2 && $('visual').width > 1000; });
  await measured(app, 'the one on the screen');
  await app.mouse('Moved', 500, 300); await app.mouse('Moved', 520, 310); await app.js(() => $('visual-choose').click()); await wait(3300); await app.is('the controls stay while the menu is open', () => $('app').classList.contains('awake') && !$('visuals').hidden);
  await app.key('Escape'); await wait(200); await app.is('Esc closes only the menu', () => $('visuals').hidden && $('app').classList.contains('fill'));
  await app.key('Escape'); await state('Esc: the window as it was', false, false, true); await app.until('the screen may sleep', () => window.locks === 0);
  await app.key('F11'); await state('F11: the whole player', true, false, true); await app.key('f'); await state('F fills', true, true, true); await app.key('Escape'); await state('Esc: the whole player', true, false, true);
  await app.key('f'); await state('F again', true, true, true); await app.js(() => $('queue-button').click()); await state('the queue button: the whole player', true, false, true); await app.key('Escape'); await state('Esc: the window', false, false, true);
  await app.key('f'); await app.key('f'); await wait(1000); await state('F twice, quickly: nothing is left behind', false, false, true);
  await app.key('f'); await state('F', true, true, true); await app.invoke('full_screen', { on: false }); await state('the system ends it', false, false, true);
  await app.key('f'); await state('F', true, true, true); await app.invoke('control', { action: 'toggle' }); await app.until('paused: the screen may sleep', () => window.locks === 0);
}, { music: true });
