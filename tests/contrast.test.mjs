// Measures the contrast of every text and icon on the screen, as it is drawn: 4.5:1 for text,
// 3:1 for large text, icons and controls. In dark and light, over white and black covers.
import { scene, wait } from './app.mjs';

const colours = `
  const dot = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const mix = (...list) => { dot.clearRect(0, 0, 1, 1); for (const c of list) { dot.fillStyle = c; dot.fillRect(0, 0, 1, 1); } return [...dot.getImageData(0, 0, 1, 1).data]; };
  const linear = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4, light = c => .2126 * linear(c[0]) + .7152 * linear(c[1]) + .0722 * linear(c[2]);
  const ratio = (a, b) => { const [m, n] = [light(a), light(b)].sort((p, q) => q - p); return +((m + .05) / (n + .05)).toFixed(2); };
  const probe = document.body.appendChild(document.createElement('i')), colour = name => { probe.style.color = 'var(' + name + ')'; return getComputedStyle(probe).color; };
`;

// Where each text is and which colour it has. Then the text is made invisible and the picture shows what is behind it.
const texts = () => {
  const found = [], layer = e => e?.closest('.sheet, #notice, #picker, header, footer, #playing') ?? null;
  const add = (e, r, text, icon) => {
    if (r.width < 2 || r.height < 6 || r.top < 0 || r.left < 0 || r.right > innerWidth || r.bottom > innerHeight || e.closest('[inert]')) return;
    // Half covered by a panel or cut off by the end of a list: not there to be read.
    const at = [[.5, .5], [.02, .1], [.98, .1], [.02, .9], [.98, .9]].map(([x, y]) => document.elementFromPoint(r.left + r.width * x, r.top + r.height * y)), roll = e.closest('#queue-scroll');
    if (at.some(h => !h || layer(h) !== layer(e) || (roll && !roll.contains(h)))) return;
    const c = getComputedStyle(e); let seen = 1; for (let p = e; p; p = p.parentElement) seen *= +getComputedStyle(p).opacity;
    const off = e.closest(':disabled'); if (seen < .05 || c.visibility === 'hidden' || (off && +getComputedStyle(off).opacity < 1)) return;
    const size = parseFloat(c.fontSize); found.push({ what: `"${text.trim().slice(0, 30)}" in ${e.closest('[id]')?.id}`, box: [r.left, r.top, r.right, r.bottom], colour: c.color, seen, least: icon || size >= 24 || (size >= 18.66 && +c.fontWeight >= 700) ? 3 : 4.5 });
  };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let t; (t = walk.nextNode());) {
    if (!t.data.trim() || !t.parentElement.checkVisibility() || t.parentElement.closest('script, style, option')) continue;
    const range = document.createRange(); range.selectNodeContents(t); const r = range.getClientRects()[0]; if (r) add(t.parentElement, r, t.data);
  }
  const s = $('search'); if (s.checkVisibility() && !s.value && !s.closest('[inert]')) { const r = s.getBoundingClientRect(); found.push({ what: 'the hint in the search', box: [r.left, r.top + 10, r.left + 200, r.bottom - 10], colour: getComputedStyle(s, '::placeholder').color, seen: 1, least: 4.5 }); }
  for (const g of all('button svg, #finder svg, #speaker svg')) if (g.checkVisibility()) add(g, g.getBoundingClientRect(), 'icon', true);
  return found;
};
const measure = `async (list, png) => {
  ${colours} const image = new Image(); image.src = 'data:image/png;base64,' + png; await image.decode();
  const x = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d', { willReadFrequently: true }); x.drawImage(image, 0, 0);
  const result = list.map(t => {
    const [l, u, r, b] = t.box.map(Math.round), d = x.getImageData(l, u, Math.max(1, r - l), Math.max(1, b - u)).data, ink = mix(t.colour), a = ink[3] / 255 * t.seen; let worst = 99;
    for (let i = 0; i < d.length; i += 28) { const behind = [d[i], d[i + 1], d[i + 2]]; worst = Math.min(worst, ratio(behind.map((v, k) => ink[k] * a + v * (1 - a)), behind)); }
    return { ...t, worst };
  });
  probe.remove(); return result;
}`;
const style = (id, text) => { $(id)?.remove(); document.head.append(Object.assign(document.createElement('style'), { id, textContent: text })); };

const audit = async (app, name, [w, h] = [1120, 760], themes = ['dark', 'light']) => {
  for (const theme of themes) {
    await app.size(w, h, theme);
    const calm = '*, *::before, *::after { transition: none !important; animation: none !important }';
    await app.js(style, 'measuring', calm); await wait(120); const list = await app.js(texts);
    await app.js(style, 'measuring', calm + '*, *::before, *::after, ::placeholder { color: transparent !important } .bars i { background: none !important }'); await wait(80);
    const result = await app.js(measure, list, await app.picture()); await app.js(() => $('measuring').remove());
    const low = result.filter(t => t.worst < t.least).map(t => `${t.worst}:1 ${t.what}`);
    await app.is(`${name}, ${theme}: there is something to measure`, result.length > 5); await app.is(`${name}, ${theme}: enough contrast, but ${low.slice(0, 6).join('; ')}`, !low.length);
  }
};
// The hardest covers there can be, also behind Now Playing.
const covers = (app, colour) => app.js(style, 'covers', colour && `.cover { background: ${colour} !important } .cover img { visibility: hidden } #ambient { background: ${colour} } #ambient img { display: none } #now-cover { background: none !important }`);

scene('The library can be read', async app => {
  await audit(app, 'library');
  for (const c of ['white', 'black']) { await covers(app, c); await app.js(() => { $('view').scrollTop = 130; }); await audit(app, `scrolled, ${c} covers`); }
  await covers(app, ''); await app.js(() => { $('view').scrollTop = 0; });
  await app.click('#filter-button'); await app.settled(); await audit(app, 'filters'); await app.click('#filter-button');
  await app.click('#menu-button'); await app.settled(); await audit(app, 'menu'); await app.click('#menu-button');
  await app.click('[data-tab=artists]'); await app.settled(); await audit(app, 'artists');
  await app.click('[data-tab=albums]'); await app.type('search', 'part'); await app.until('found', () => !$('songs').hidden); await app.settled(); await audit(app, 'search');
});

scene('Playlists and albums can be read', async app => {
  await app.click('[data-tab=playlists]'); await app.until('playlists', () => all('.sleeve').length === 2); await audit(app, 'playlists');
  await app.click('.sleeve'); await app.until('one', () => songs() === 3); await app.settled(); await audit(app, 'a playlist');
  await app.click('#edit-playlist'); await app.click('#delete'); await app.settled(); await audit(app, 'deleting it'); await app.click('#edit-playlist');
  await app.js(() => one('[data-tab=albums]').click()); await app.open('Lantern'); await app.settled();
  await app.click('#add-album'); await app.settled(); await audit(app, 'the menu for adding'); await app.key('Escape');
  await app.click('#tracks .track', 0, 'right'); await app.settled(); await audit(app, 'the menu of a song'); await app.key('Escape');
  const back = await app.box('#shuffle'); await app.mouse('Moved', back.midX - 3, back.midY); await app.mouse('Moved', back.midX, back.midY); await app.until('a tooltip', () => !$('tip').hidden); await audit(app, 'a tooltip');
  await app.click('#tracks .track', 0, 'right');
  await app.click('#add-playlist'); await app.settled(); await audit(app, 'choosing a playlist'); await app.key('Escape');
  await app.js(() => { $('add-album').click(); $('add-last').click(); }); await app.until('queued', () => !$('now').disabled); await app.settled(); await audit(app, 'an album with a message');
});

scene('The sound panel and the equalizer can be read', async app => {
  await app.open('Lantern'); await app.click('#signal'); await app.settled(); await audit(app, 'sound');
  await app.click('#eq-open'); await app.settled(); await audit(app, 'equalizer, empty');
  await app.type('eq-search', 'dt 1770'); await app.until('found', () => all('#eq-found button').length > 0); await app.settled(); await audit(app, 'headphones found');
  await app.click('#eq-found button'); await app.until('bands', () => $('eq-points').children.length === 10); await app.settled(); await audit(app, 'equalizer');
  await app.click('#eq-on'); await app.settled(); await audit(app, 'equalizer, off');
});

scene('Now Playing can be read over any cover', async app => {
  await app.open('Lantern'); await app.js(() => { $('add-album').click(); $('add-last').click(); }); await app.until('queued', () => !$('now').disabled); await app.js(() => { $('notice').hidden = true; }); await app.view(true);
  for (const c of ['', 'white', 'black']) { await covers(app, c); await audit(app, `Now Playing, ${c || 'its own'} cover`); await audit(app, `narrow, ${c || 'its own'} cover`, [420, 740], ['dark']); }
});

scene('Every accent has the same contrast, and the choice is kept', async app => {
  await app.is('red to begin with', () => document.documentElement.dataset.accent === 'red' && one('#accents input').checked);
  await app.click('#menu-button');
  for (const theme of ['light', 'dark']) {
    await app.size(1120, 760, theme);
    for (const name of await app.js(() => all('#accents input').map(i => i.value))) {
      await app.js(v => one(`#accents [value=${v}]`).click(), name); await app.settled();
      const r = await app.js(`() => { ${colours} const on = (...l) => mix(colour('--raise'), ...l.map(colour)); const text = ['--bg', '--raise', '--sheet', '--on-accent'].map(s => ratio(mix(colour('--accent')), mix(colour(s)))).concat(ratio(mix(colour('--soft')), mix(colour('--raise'))));
        const controls = [ratio(on('--accent'), on('--fill-more')), ratio(on('--accent'), on()), ratio(mix(colour('--sheet'), colour('--soft')), mix(colour('--sheet')))]; probe.remove(); return { text, controls }; }`);
      await app.is(`${name}, ${theme}: text ${r.text}, controls ${r.controls}`, Math.min(...r.text) >= 4.5 && Math.min(...r.controls) >= 3);
    }
  }
  await app.js(() => { const b = one('#accents [value=blue]'); b.focus(); b.click(); }); await app.key('ArrowRight'); await app.until('the arrow keys choose the next', () => document.documentElement.dataset.accent === 'pink' && $('accent-name').textContent === 'Pink');
  await app.js(() => one('#accents [value=cyan]').click()); await wait(1500); // the web view writes it down a little later
  await app.restart(); await app.is('kept after a restart', () => document.documentElement.dataset.accent === 'cyan');
});
