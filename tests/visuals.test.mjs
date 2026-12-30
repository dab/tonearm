// The visualizers: choosing them, what they read, that they never flash, and full screen.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { scene, wait } from './app.mjs';

const kinds = ['magnet', 'flow', 'lathe', 'horizon', 'classic', 'silk', 'mirror']; // and one that needs photos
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
  await app.is('it has them all', n => $('visuals').children.length === n + 4 && $('visuals').lastChild.textContent === 'Choose photos…', kinds.length); // Cover, a line, Drift and the folder
  await app.key('ArrowDown'); await app.key('ArrowDown'); await app.key('Enter'); await on(app); await chosen('arrows and Enter', 'flow');
  await app.key('.'); await chosen('. is the next', 'lathe'); await app.key('.'); await chosen('and the next', 'horizon');
  for (const id of ['classic', 'silk', 'mirror']) { await app.key('.'); await chosen('and on', id); } await app.key('.'); await chosen('and around', 'magnet'); await app.key(','); await chosen(', is the one before', 'mirror');
  await app.key('v'); await off(app); await app.key('v'); await on(app);
  await app.mouse('Moved', 340, 280); await app.click('#visual-choose'); await app.until('the button opens the same menu', () => !$('visuals').hidden);
  await app.key('Escape'); await app.until('Esc closes only the menu', () => $('visuals').hidden && !$('playing').hidden);
  await app.key(' '); await app.until('space still pauses', async () => !(await status()).playing); await app.key(' '); await app.playing();
  for (let i = 0; i < 12; i++) await app.key(i % 3 ? '.' : 'v');
  if (!await app.js(drawing)) await app.key('v'); await on(app); await wait(500);
  await app.is('quick changes leave no errors', () => $('visual').getContext('webgl2').getError() === 0 && $('notice').hidden);
  const last = await app.js(() => localStorage.visual); await wait(1500); await app.restart(); await app.until('the song is back', () => !$('now').disabled); await app.click('#now'); await on(app); await chosen('kept after a restart', last);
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

// ---- Drift, with the listener's photos

// Photos of one colour each, so a single point tells which one hangs there. They are square unless another width is given.
// With `squares` every other square is a little darker, so that a movement can be seen.
const colours = [[200, 40, 40], [40, 160, 60], [50, 70, 210], [200, 180, 40], [160, 50, 190], [40, 170, 180], [220, 120, 40], [120, 120, 120]];
const photo = (colour, wide = 64, squares = false) => {
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4); return out; };
  const head = Buffer.alloc(13), rows = Array.from({ length: 64 }, (_, y) => { const row = Buffer.alloc(wide * 3 + 1); for (let x = 0; x < wide; x++) row.set(colour.map(v => squares && (x >> 3) + (y >> 3) & 1 ? v * .75 : v), x * 3 + 1); return row; }); head.writeUInt32BE(wide); head.writeUInt32BE(64, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
};
const folder = app => path.join(app.dir, 'photos');
const hangUp = (app, wide, squares) => { fs.mkdirSync(path.join(folder(app), 'summer'), { recursive: true }); colours.forEach((c, i) => fs.writeFileSync(path.join(folder(app), i % 2 ? 'summer' : '', `${i}.png`), photo(c, wide, squares))); fs.writeFileSync(path.join(folder(app), 'broken.jpg'), 'not a photo'); };
// What is drawn at a point of the picture, 0 to 1 from the left and the top.
const dot = (x, y) => new Promise(r => setTimeout(() => requestAnimationFrame(() => { // after the frame is drawn, before it is gone
  const c = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d'), v = $('visual');
  c.drawImage(v, v.width * x, v.height * y, 1, 1, 0, 0, 1, 1); r([...c.getImageData(0, 0, 1, 1).data].slice(0, 3));
})));
// Photos look as they are: the same colour and as bright. A small one may be drawn a little darker at its edge.
const isPhoto = c => colours.some(p => { const most = Math.max(...p), k = Math.max(...c) / most; return k > .95 && k < 1.02 && p.every((v, i) => Math.abs(v * k - c[i]) < 14); });
// Between photos there are gaps, so it looks at several places.
const photoSeen = async (app, what) => { let c; for (const end = Date.now() + 9000; Date.now() < end; await wait(60)) for (const [x, y] of [[.5, .5], [.3, .3], [.7, .3], [.3, .7], [.7, .7], [.5, .3], [.3, .5]]) if (isPhoto(c = await app.js(dot, x, y))) return; await app.is(`${what}, but there is ${c}`, false); };
const choose = async (app, name) => { await app.click('#visual-switch', 0, 'right'); await app.until('the menu', () => !$('visuals').hidden); await app.js(n => { [...$('visuals').children].find(b => b.textContent === n).click(); }, name); };

scene('Drift shows the photos of a folder that the listener chose', async app => {
  await app.invoke('set_volume', { volume: 0, save: false }); await begin(app); await app.click('#visual-switch'); await on(app);
  await app.key(','); await app.until('without photos the keys pass it by', () => localStorage.visual === 'mirror'); await app.key('.'); await app.until('back', () => localStorage.visual === 'magnet');
  fs.mkdirSync(folder(app)); await choose(app, 'Drift'); await app.until('an empty folder: a word about it', () => $('notice-text').textContent.startsWith('There are no photos in “photos”'));
  await app.is('and nothing else changes', () => localStorage.visual === 'magnet');
  hangUp(app); await choose(app, 'Drift'); await app.until('it is chosen', () => localStorage.visual === 'drift'); await on(app); await photoSeen(app, 'a photo has come up in its own colour');
  await app.is('a damaged photo is passed over', () => $('notice').hidden && $('visual').getContext('webgl2').getError() === 0);
  await app.click('#visual-switch', 0, 'right'); await app.until('another folder can be chosen', () => $('visuals').lastChild.textContent === 'Other photos…'); await app.key('Escape');
  await app.key('.'); await app.until('the keys find it now: next', () => localStorage.visual === 'magnet'); await app.key(','); await app.until('and back', () => localStorage.visual === 'drift');
  await wait(1500); await app.restart(); await app.until('the song is back', () => !$('now').disabled); await app.click('#now'); await on(app); await photoSeen(app, 'the same folder after a restart');
  fs.renameSync(folder(app), folder(app) + '-away'); await app.restart(); await app.until('the song is back', () => !$('now').disabled); await app.click('#now'); await app.until('without the folder: the cover, and a word about it', () => !$('playing-cover').classList.contains('visual') && $('notice-text').textContent.startsWith('Your photos are not there'));
}, { music: true });

// When something changes, and how much: [seconds in the song, change]. The looks tell the place they draw for,
// and Drift where its camera is: [place, seconds since the last frame, middle x, middle y, closeness].
const watched = app => app.js(async () => {
  const m = await import(new URL('./visuals/index.js', location.href));
  for (const v of m.visuals) { const load = v.load; v.load = async () => { const make = (await load()).default; return { default: (kit, more) => { let now; const draw = make({ ...kit, program: (...a) => { const p = kit.program(...a); return x => { if (x.view) now = x.view; p(x); }; } }, more); window.camera = []; return f => { window.place = f.place; draw(f); if (now) window.camera.push([f.place, f.step, ...now]); }; } }; }; }
});
const changes = async ms => {
  const c = Object.assign(document.createElement('canvas'), { width: 32, height: 18 }).getContext('2d', { willReadFrequently: true }), rows = [], end = performance.now() + ms;
  let old = null;
  await new Promise(done => { const look = t => { c.drawImage($('visual'), 0, 0, 32, 18); const d = c.getImageData(0, 0, 32, 18).data; rows.push([window.place, old ? d.reduce((a, v, i) => a + Math.abs(v - old[i]), 0) / d.length : 0]); old = d; t < end ? next() : done(); }, next = () => setTimeout(() => requestAnimationFrame(look)); next(); });
  return rows;
};
for (const name of ['Classic', 'Silk', 'Mirror']) scene(`${name} moves with the beat, goes on into the whole screen, and does not flash`, async app => {
  await watched(app); await app.realSize(); await app.invoke('set_volume', { volume: 0, save: false }); await app.play(); await app.view(true); await choose(app, name); await on(app);
  await app.invoke('seek', { seconds: 30 }); await app.until('it plays from there', () => window.place > 31);
  const rows = [...await app.js(changes, 5000), ...await app.js(changes, 5000)], part = (from, to) => { const l = rows.filter(([at]) => at % .5 >= from && at % .5 < to).map(r => r[1]); return l.reduce((a, b) => a + b, 0) / l.length; }; // a beat every half second
  const after = part(0, .17), before = part(.33, .5); await app.is(`more moves after a beat (${after.toFixed(2)}) than before the next (${before.toFixed(2)})`, after > before * 1.3);
  const m = await app.js(meter, 4000); await app.is(`no flashes: ${JSON.stringify(m)}`, m.frames > 60 && m.flashes <= 3);
  await app.key('f'); await app.until('it fills the screen', () => $('app').classList.contains('fill') && $('visual').width > 1000);
  const large = await app.js(meter, 1500); await app.is(`it draws there: ${JSON.stringify(large)}`, large.light > .005 && await app.js(() => $('visual').getContext('webgl2').getError() === 0));
}, { music: true, long: true });

scene('Drift is a calm slideshow: the next photo comes softly when the music opens up, and nothing moves with the beat', async app => {
  await watched(app); await app.invoke('set_volume', { volume: 0, save: false }); hangUp(app, 96, true); await app.play(); await app.view(true); await choose(app, 'Drift'); await on(app);
  await app.invoke('seek', { seconds: 19 }); await app.until('it plays from there', () => window.place > 20 && window.place < 24); await photoSeen(app, 'a photo'); await app.until('the music is about to open up', () => window.place > 26);
  const rows = [...await app.js(changes, 4000), ...await app.js(changes, 4000)].filter(([at]) => at > 26.2), mean = l => l.reduce((x, r) => x + r[1], 0) / l.length, most = l => Math.max(...l.map(r => r[1]));
  // A photo stays for two bars here, which are four seconds. The one that comes at 0:30 is half there on the beat.
  const fade = rows.filter(([at]) => at > 29.65 && at < 30.35), calm = rows.filter(([at]) => (at + 2) % 4 > .55 && (at + 2) % 4 < 3.45), part = (from, to) => mean(calm.filter(([at]) => at % .5 >= from && at % .5 < to)); // a beat every half second
  const share = fade.filter(([at]) => at < 30).reduce((a, r) => a + r[1], 0) / fade.reduce((a, r) => a + r[1], 0); await app.is(`half of it before the beat, half after: ${share.toFixed(2)}`, share > .3 && share < .7);
  await app.is(`another photo comes at 0:30 (${mean(fade).toFixed(2)}), and not before or after (${mean(calm).toFixed(2)})`, mean(fade) > .3 && mean(fade) > 2 * mean(calm));
  await app.is(`it comes softly: at most ${most(fade).toFixed(1)} from one frame to the next`, most(fade) < 25);
  const beat = part(0, .17), rest = part(.25, .5); await app.is(`as much moves on a beat (${beat.toFixed(3)}) as between two (${rest.toFixed(3)})`, Math.abs(beat - rest) < .1 + .2 * rest);
  const camera = await app.js(() => window.camera);
  // Before it opens up, and in the loud part after it, which has the strong beats.
  for (const [from, to] of [[26.6, 29.5], [30.6, 33.4]]) {
    const speeds = camera.map((c, i) => i && c[0] > from && c[0] < to ? (Math.hypot(c[2] - camera[i - 1][2], c[3] - camera[i - 1][3]) + Math.abs(Math.log(c[4] / camera[i - 1][4]))) / c[1] : 0).filter(Boolean), usual = speeds.toSorted((a, b) => a - b)[speeds.length >> 1];
    await app.is(`the camera keeps its speed from ${from} to ${to}: ${Math.min(...speeds).toFixed(4)} to ${Math.max(...speeds).toFixed(4)}`, speeds.length > 60 && usual > .002 && speeds.every(v => Math.abs(v - usual) < .25 * usual));
  }
  const m = await app.js(meter, 4000); await app.is(`no flashes: ${JSON.stringify(m)}`, m.frames > 60 && m.flashes < 1);
}, { music: true, long: true });

scene('A photo stays for four to six seconds or so, in whole bars, and a new part of the song brings a new one', async app => {
  // Made-up songs of two minutes, as fast as they go. Bars begin at .7; the parts begin at these bars.
  const told = await app.js(async () => {
    const { slides } = await import(new URL('./visuals/photos.js', location.href));
    const play = async (bar, parts, o = {}) => {
      const first = parts.find(p => p > 0) ?? 0, bars = Array.from({ length: bar ? Math.floor(119 / bar) : 0 }, (_, i) => ({ at: .7 + i * bar, new: parts.includes(i) ? .8 : 0, four: (i - first) % 4 ? .05 : .8, two: (i - first) % 4 === 2 || (i - first) % 4 === -2 ? .8 : .05 }));
      const song = { reading: 1, bars, hits: [], turns: [], ...o.song }, m = slides(async () => song, { length: () => 120, lead: .4 }), f = { reading: 1, place: 0, playing: true, energy: .5 }, at = [];
      m.frame(f); await new Promise(r => setTimeout(r, 20)); m.now();
      for (; f.place < 119.9; f.place += 1 / 60) if (m.frame(f, !(f.place > o.gone?.[0] && f.place < o.gone?.[1]))) at.push(f.place + .4);
      // The next song brings another photo when this one had its time.
      f.reading = 2; f.place = 0; return { at, next: m.frame(f), stayed: 120 - at.at(-1) };
    };
    return { even: await play(2, [8, 24, 32]), odd: await play(1.6, [8, 19, 35]), fast: await play(1.3, [16, 32]), slow: await play(4, [8, 16]), none: await play(0, []), turn: await play(0, [], { song: { turns: [{ at: 50.5, lift: 6, clear: 2 }] } }), late: await play(2, [8], { gone: [36, 41] }) };
  });
  const list = t => t.at.map(v => v.toFixed(2)).join(' '), has = (t, at) => t.at.some(v => Math.abs(v - at) < .04), stays = t => t.at.slice(1).map((v, i) => v - t.at[i]);
  for (const [name, bar, parts] of [['even', 2, [8, 24, 32]], ['odd', 1.6, [8, 19, 35]], ['fast', 1.3, [16, 32]], ['slow', 4, [8, 16]]]) {
    const t = told[name]; await app.is(`${name}: always where a bar begins: ${list(t)}`, t.at.length > 14 && t.at.every(v => Math.abs((v - .7) / bar - Math.round((v - .7) / bar)) * bar < .04));
    await app.is(`${name}: each new part brings a new photo: ${list(t)}`, parts.every(p => has(t, .7 + p * bar))); await app.is(`${name}: a photo stays ${Math.min(...stays(t)).toFixed(1)} to ${Math.max(...stays(t)).toFixed(1)} s`, stays(t).every(v => v > 3.4 && v < 8.3));
    await app.is(`${name}: the last one had its time, so the next song brings another`, t.next && t.stayed > 3.5 && t.stayed < 12);
  }
  await app.is(`two bars of two seconds each time: ${list(told.even)}`, stays(told.even).every(v => Math.abs(v - 4) < .05));
  await app.is(`without a beat the time decides: ${list(told.none)}`, stays(told.none).every(v => Math.abs(v - 5) < .05)); await app.is(`or a turn of the music: ${list(told.turn)}`, has(told.turn, 50.5));
  const t = told.late, at = t.at.find(v => v > 36.4); await app.is(`a photo that is not ready in time comes with the next bar: ${list(t)}`, at > 41.3 && at < 43.5 && Math.abs((at - .7) / 2 - Math.round((at - .7) / 2)) < .02);
});

scene('A photo that lies fills all of the picture, small and on the whole screen, and the way there and back leaves nothing behind', async app => {
  await app.realSize(); await app.invoke('set_volume', { volume: 0, save: false }); hangUp(app, 96); await begin(app); await choose(app, 'Drift'); await on(app); await photoSeen(app, 'a photo');
  const corners = async what => { let c; for (const end = Date.now() + 5000; Date.now() < end; await wait(100)) { c = []; for (const [x, y] of [[.01, .01], [.99, .01], [.01, .99], [.99, .99]]) c.push(await app.js(dot, x, y)); if (c.every(v => Math.max(...v) > 45)) return; } await app.is(`${what}: no border in any corner, but there is ${JSON.stringify(c)}`, false); };
  const place = () => app.js(() => { const r = $('playing-cover').getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(' '); }), before = await place(), tidy = what => app.is(what, () => !$('app').classList.contains('shifting') && !$('playing-cover').getAttribute('style'));
  await corners('small');
  await app.key('f'); await app.until('it fills the screen', () => $('app').classList.contains('fill') && !$('app').classList.contains('shifting')); await tidy('and nothing holds it any more'); await corners('large');
  await app.is('it is drawn as sharp as the screen is, up to 4K', () => $('visual').height >= Math.min(2160, Math.floor(innerHeight * devicePixelRatio)) - 2);
  await app.key('Escape'); await app.until('it is back', () => !$('app').classList.contains('fill') && !$('app').classList.contains('shifting') && !$('app').classList.contains('full')); await tidy('nothing is left'); await wait(300);
  await app.is(`at its old place, ${before}, and not ${await place()}`, await place() === before); await corners('small again');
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
  await app.size(1120, 760, 'light'); await app.until('the words on it are light in the light theme too', () => +getComputedStyle($('app')).color.match(/[\d.]+/)[0] > .8); await app.realSize(); await app.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
  await app.mouse('Moved', 500, 300); await app.mouse('Moved', 520, 310); await app.js(() => $('visual-choose').click()); await wait(3300); await app.is('the controls stay while the menu is open', () => $('app').classList.contains('awake') && !$('visuals').hidden);
  await app.key('Escape'); await wait(200); await app.is('Esc closes only the menu', () => $('visuals').hidden && $('app').classList.contains('fill'));
  await app.key('Escape'); await state('Esc: the window as it was', false, false, true); await app.until('the screen may sleep', () => window.locks === 0);
  await app.key('F11'); await state('F11: the whole player', true, false, true); await app.key('f'); await state('F fills', true, true, true); await app.key('Escape'); await state('Esc: the whole player', true, false, true);
  await app.key('f'); await state('F again', true, true, true); await app.js(() => $('queue-button').click()); await state('the queue button: the whole player', true, false, true); await app.key('Escape'); await state('Esc: the window', false, false, true);
  await app.key('f'); await app.key('f'); await wait(1000); await state('F twice, quickly: nothing is left behind', false, false, true);
  await app.key('f'); await state('F', true, true, true); await app.invoke('full_screen', { on: false }); await state('the system ends it', false, false, true);
  await app.key('f'); await state('F', true, true, true); await app.invoke('control', { action: 'toggle' }); await app.until('paused: the screen may sleep', () => window.locks === 0);
}, { music: true });
