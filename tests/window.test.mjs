// The window has no title bar of the system: our own buttons, moving, sizing, and nothing under the buttons.
import fs from 'node:fs';
import path from 'node:path';
import { scene, wait, windows } from './app.mjs';

const seenByWindows = app => JSON.parse(windows(app));

// What lies under the three buttons, over each other in the header, on the cover, or out of the window.
const clashes = () => {
  const box = e => e.getBoundingClientRect(), seen = e => e.checkVisibility() && box(e).width > 0, over = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1, name = e => e.id || e.textContent.trim().slice(0, 12) || e.className;
  const own = all('#window .icon').filter(seen).map(box), bad = own.length === 3 ? [] : [`${own.length} buttons`];
  if (own.some(o => o.right > innerWidth || o.top < 0)) bad.push('the buttons are out of the window');
  for (const e of all('header button, #finder, #tabs, #playing-close, #playing-full, .queue-head button, .queue-head h2, #playing-cover, #playing-text > *, #queue, .sheet, .sign, .welcome button, .welcome h1').filter(seen)) { if (own.some(o => over(o, box(e)))) bad.push(name(e) + ' under a button'); if (box(e).right > innerWidth + 1 || box(e).left < -1) bad.push(name(e) + ' sticks out'); }
  const heads = all('header > *').filter(seen); heads.forEach((a, i) => heads.slice(0, i).forEach(b => { if (over(box(a), box(b))) bad.push(`${name(a)} over ${name(b)}`); }));
  if (seen($('playing-cover'))) for (const id of ['playing-close', 'playing-full']) if (seen($(id)) && over(box($(id)), box($('playing-cover')))) bad.push(id + ' on the cover');
  if (seen($('finder')) && box($('finder')).width < 120) bad.push('the search is too narrow');
  return bad.join(', ');
};
const clear = async (app, what) => {
  for (const [w, h] of [[420, 520], [560, 700], [681, 700], [760, 700], [801, 700], [900, 700], [1000, 760], [1060, 900], [1120, 760], [1300, 1100], [1700, 1000]]) { await app.size(w, h, 'dark'); await app.settled(); const bad = await app.js(clashes); await app.is(`${what} at ${w} × ${h}: ${bad}`, !bad); }
  await app.size(1120, 760, 'dark'); await app.settled();
};

scene('Nothing lies under the buttons of the window', async app => {
  await clear(app, 'library');
  await app.click('#menu-button'); await clear(app, 'menu'); await app.click('#menu-button'); await app.click('#filter-button'); await clear(app, 'filters'); await app.click('#filter-button');
  await app.play(); await clear(app, 'album'); await app.view(true); await clear(app, 'Now Playing');
});

scene('Nor on the first screen', async app => { await app.until('it is there', () => !$('welcome').hidden && one('.welcome h1').checkVisibility()); await app.settled(); await clear(app, 'first screen'); }, { server: false, ready: false });

scene('Empty places move the window, and nothing else does', async app => {
  await app.play(); await app.view(true);
  const moved = await app.js(() => {
    // The page would ask the system to move the window; here it only notes that.
    const asked = [], real = window.fetch;
    window.fetch = (u, ...r) => { const c = decodeURIComponent(String(u)); if (!/start_dragging|internal_toggle/.test(c)) return real(u, ...r); asked.push(c.split('|')[1]); return Promise.resolve(new Response('null', { headers: { 'content-type': 'application/json', 'Tauri-Response': 'ok' } })); };
    const press = (s, detail = 1) => { asked.length = 0; one(s).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true, cancelable: true, button: 0, detail })); return asked[0] ?? ''; };
    const list = l => l.map(s => press(s)), v = { empty: list(['#playing', '#playing-title', '.queue-head h2', 'header']), twice: press('#playing', 2), things: list(['#queue-list li', '#queue-scroll', '#visual-switch', '#playing-close', '#search', '#tabs button', '#bar', '#seek']) };
    window.fetch = real; return v;
  });
  await app.is('empty places move it: ' + moved.empty, moved.empty.every(m => m === 'start_dragging')); await app.is('a double click makes it large', moved.twice === 'internal_toggle_maximize'); await app.is('things do not: ' + moved.things, moved.things.every(m => m === ''));
  // Asked for a window that does not exist, so it fails, but not for want of permission.
  await app.is('the app may move it', !/not allowed|denied/i.test(await app.js(() => invoke('plugin:window|start_dragging', { label: 'nobody' }).then(() => 'moved', String))));
});

scene('The buttons and edges do what they do everywhere', async app => {
  await app.play(); await app.realSize(); await wait(300);
  let w = seenByWindows(app); const edges = w => [w.left, w.right, w.top, w.bottom, w.corner].join();
  await app.is('it can be sized, snapped and minimised', w.canSize && w.canMaximise && w.canMinimise); await app.is('each edge sizes it: ' + edges(w), edges(w) === '10,11,12,15,17'); await app.is('it has no title bar', w.height - w.inside[1] <= 36);
  await app.click('#maximise'); await app.until('large', () => $('window').classList.contains('large') && $('maximise').dataset.tip === 'Restore' && $('maximise').ariaLabel === 'Restore'); await wait(400); w = seenByWindows(app);
  await app.is('it leaves the taskbar free', w.large && Math.abs(w.inside[0] - w.area[0]) <= 1 && Math.abs(w.inside[1] - w.area[1]) <= 1); await app.is('the very corner closes', () => document.elementFromPoint(innerWidth - 1, 0)?.closest('#close') !== null);
  await app.click('#maximise'); await app.until('small again', () => !$('window').classList.contains('large')); await app.is('then the corner does not close', () => !document.elementFromPoint(innerWidth - 1, 0)?.closest('#close'));
  await app.invoke('full_screen', { on: true }); await app.until('full screen: no buttons, no moving', () => $('app').classList.contains('full') && !$('window').checkVisibility() && one('header').dataset.tauriDragRegion === 'false');
  await app.invoke('full_screen', { on: false }); await app.until('and back', () => $('window').checkVisibility() && one('header').dataset.tauriDragRegion === 'deep'); await wait(300); await app.is('the edges are as before', edges(seenByWindows(app)) === '10,11,12,15,17');
  await app.click('#minimise'); await app.until('minimised, and it plays on', async () => await window.__TAURI__.window.getCurrentWindow().isMinimized() && (await status()).playing);
  const gone = new Promise(r => app.program.once('exit', r)); app.js(() => $('close').click()).catch(() => {}); await app.is('Close ends the program', await Promise.race([gone, wait(5000).then(() => 'no')]) === 0);
});

scene('The window opens where it was, as large as it was', async app => {
  const file = path.join(app.dir, 'settings.dev.json'), kept = () => JSON.parse(fs.readFileSync(file)).window;
  const keeps = async (what, f) => { for (let i = 0; i < 60; i++, await wait(50)) if (f(kept())) return; await app.is(`${what} is kept: ${JSON.stringify(kept())}`, false); };
  const place = () => seenByWindows(app).place.join();
  await app.is('its button has a name', () => $('maximise').ariaLabel === 'Maximise');

  // Closed at once after it was moved, before it was still for long.
  const small = JSON.parse(windows(app, '-move', '140,90,900,640')).place.join(), gone = new Promise(r => app.program.once('exit', r));
  app.js(() => $('close').click()).catch(() => {}); await gone;
  await app.restart(); await app.is(`the same place: ${small}, and now ${place()}`, place() === small);

  // Maximised, and then the computer goes off.
  await app.click('#maximise'); await app.until('it is large', () => $('window').classList.contains('large')); await keeps('large', w => w.large);
  await app.restart(); await app.until('it opens large', () => $('window').classList.contains('large') && $('maximise').ariaLabel === 'Restore');
  let w = seenByWindows(app); await app.is('Windows says so too', w.large); await app.is('but it is not in front of the others', !w.front);
  await app.click('#maximise'); await app.until('it is small', () => !$('window').classList.contains('large')); await wait(400); await app.is(`it still knows its place: ${small}, and now ${place()}`, place() === small);
  await keeps('small', w => !w.large);

  // Full screen is not for the next time.
  await app.invoke('full_screen', { on: true }); await app.until('full screen', () => $('app').classList.contains('full')); await wait(900);
  await app.restart(); await app.is(`not in full screen: ${place()}`, place() === small && await app.js(() => !$('app').classList.contains('full')));

  // The screen where it was is no longer there.
  const s = JSON.parse(fs.readFileSync(file)); s.window.x = -30000; fs.writeFileSync(file, JSON.stringify(s));
  await app.restart(); w = seenByWindows(app); await app.is(`it is on a screen that is there, in its size: ${w.place}`, w.place[0] >= 0 && w.place[1] >= 0 && w.place.slice(2).join() === small.split(',').slice(2).join());
});
