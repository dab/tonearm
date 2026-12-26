// The equalizer: finding headphones, shaping by mouse and keys, files, and one for each output.
import { scene, wait } from './app.mjs';

const eq = app => app.invoke('outputs').then(o => o.equalizer);
const label = (app, text) => app.until('the label says ' + text, t => t === 'Bit-perfect' ? $('signal-text').textContent.startsWith(t) : $('signal-text').textContent === t, text);
// The page tells the engine a moment after a change, so ask until it is so.
const becomes = async (app, what, right) => { let e; for (let i = 0; i < 60; i++) { e = await eq(app); if (right(e.eq, e)) return e; await wait(50); } await app.is(`${what}, but it is ${JSON.stringify(e)}`, false); };
const openIt = async app => { await app.click('#signal'); await app.click('#eq-open'); await app.until('open', () => !$('equalizer').hidden); };
const choose = async (app, name) => { await app.type('eq-search', name); await app.until('found', () => all('#eq-found button').length > 0); await app.click('#eq-found button'); await becomes(app, 'ten bands', e => e.on && e.bands.length === 10); await app.settled(); };
const giveFile = (app, name, text) => app.js((n, t) => { const d = new DataTransfer(); d.items.add(new File([t], n)); $('eq-file').files = d.files; $('eq-file').dispatchEvent(new Event('change')); }, name, text);

scene('Headphones are found and chosen while the music plays', async app => {
  const start = await eq(app); await app.is('there is none to begin with', start.available && !start.eq.on && !start.eq.bands.length);
  await app.play(); await app.invoke('repeat', { mode: 'one' }); await label(app, 'Bit-perfect');
  await app.click('#signal'); await app.is('the panel invites', () => $('eq-short').textContent === 'Choose your headphones');
  await app.click('#eq-quick'); await app.until('switching on an empty one opens it, ready to search', () => !$('equalizer').hidden && $('output').hidden && document.activeElement.id === 'eq-search' && !$('eq-on').checked);
  await app.type('eq-search', 'zzzzq'); await app.until('nothing found is said', () => $('eq-found').textContent.includes('Not in the list'));
  await app.type('eq-search', 'Beyer dt1770 pro'); await app.until('three measurements', () => all('#eq-found button').length === 3);
  await app.key('ArrowDown'); await app.key('ArrowDown'); await app.until('arrows move through them', () => document.activeElement === $('eq-found').children[1]);
  const name = await app.js(() => document.activeElement.querySelector('b').textContent); await app.key('Enter');
  await app.until('chosen: ' + name, n => $('eq-name').textContent.includes(n), name); await becomes(app, 'ten bands and room for them', (e, all) => e.on && e.bands.length === 10 && all.preamp < -4);
  await label(app, 'EQ'); await app.is('it still plays, and shows a point for each band', async () => (await status()).playing && $('eq-points').children.length === 10);
  await app.click('#eq-on'); await label(app, 'Bit-perfect'); await app.click('#eq-on'); await label(app, 'EQ');
  await app.js(() => one('#mode [data-pure=false]').click()); await label(app, 'Shared · EQ'); await app.js(() => one('#mode [data-pure=true]').click()); await label(app, 'EQ');
});

scene('The curve is shaped with mouse, wheel, keys and numbers', async app => {
  await openIt(app); await choose(app, 'dt 1770'); const i = 2, first = (await eq(app)).eq.bands[i], { midX: x, midY: y } = await app.box('.point', i);
  await app.mouse('Moved', x, y); await app.mouse('Pressed', x, y, { button: 'left', buttons: 1, clickCount: 1 }); for (let k = 1; k <= 12; k++) { await app.mouse('Moved', x - k * 5, y + k * 4, { button: 'left', buttons: 1 }); await wait(16); } await app.mouse('Released', x - 60, y + 48, { button: 'left', clickCount: 1 });
  let now = (await becomes(app, 'dragging moves the band', e => e.bands[i].frequency < first.frequency * .8 && e.bands[i].gain < first.gain - 3)).eq.bands[i];
  const held = await app.box('.point', i); await app.is('the point is under the mouse', Math.hypot(held.midX - x + 60, held.midY - y - 48) < 2); await app.is('it says that you changed it', () => $('eq-name').textContent.includes('changed by you'));
  await app.key('ArrowUp'); await app.key('ArrowRight'); await becomes(app, 'arrow keys move it', e => Math.abs(e.bands[i].gain - now.gain - .5) < .01 && e.bands[i].frequency > now.frequency);
  await app.mouse('Wheel', held.midX, held.midY, { deltaX: 0, deltaY: -100 }); await becomes(app, 'the wheel makes it wider or narrower', e => Math.abs(e.bands[i].q - now.q) > .05);
  const at = await app.js(() => all('.point').findIndex(p => p.ariaPressed === 'true'));
  await app.type('eq-gain', '-5.5'); await app.key('Enter'); await becomes(app, 'a typed gain', e => e.bands[at].gain === -5.5);
  await app.type('eq-frequency', '3'); await app.key('Enter'); await wait(200); await app.is('a number out of range is not taken', (await eq(app)).eq.bands[at].frequency >= 20 && await app.js(() => +$('eq-frequency').value >= 20));
  await app.js(() => set('eq-kind', 'high')); await becomes(app, 'another shape', e => e.bands[at].kind === 'high');
  await app.js(n => all('.point')[n].focus(), at); await app.key('Delete'); await becomes(app, 'Delete removes it', e => e.bands.length === 9);
  const g = await app.box('#eq-graph'), to = [g.x + g.w * .8, g.y + g.h * .2]; await app.clickAt(...to); await app.clickAt(...to, 'left', 2);
  await becomes(app, 'a double click adds one there', e => e.bands.length === 10 && Math.abs(Math.log2(e.bands[9].frequency / 5024)) < .05 && e.bands[9].gain > 5);
  await app.size(560, 700, 'dark'); await app.settled(); await app.is('nothing sticks out in a small window', () => $('equalizer').scrollWidth <= $('equalizer').clientWidth && $('equalizer').getBoundingClientRect().right <= innerWidth);
});

scene('Files of others can be opened, and that can be undone', async app => {
  await openIt(app); await choose(app, 'dt 1770'); const before = JSON.stringify((await eq(app)).eq);
  await giveFile(app, 'My room ParametricEQ.txt', 'Preamp: -4.6 dB\nFilter 1: ON LSC Fc 105 Hz Gain 3 dB Q 0.70\nFilter 2: ON PK Fc 1000 Hz Gain -4 dB Q 1.41\nFilter 3: ON LP Fc 9000 Hz\n');
  await app.until('it says what was left out', () => $('notice-text').textContent.includes('One filter is')); await becomes(app, 'its bands', e => e.name === 'My room' && e.bands.length === 2 && e.bands[1].gain === -4);
  await app.click('#notice-undo'); await becomes(app, 'the old one is back', e => JSON.stringify(e) === before); await openIt(app);
  await giveFile(app, 'x.txt', 'shopping list'); await app.until('a wrong file is refused in plain words', () => $('notice-text').textContent.includes('No equalizer was found')); await app.is('and changes nothing', JSON.stringify((await eq(app)).eq) === before);
  await app.type('eq-search', 'zzzzq'); await app.until('a list', () => !$('eq-found').hidden); await app.key('Escape'); await app.until('Esc closes the list', () => $('eq-found').hidden && !$('equalizer').hidden);
  await app.key('Escape'); await app.until('then the equalizer', () => $('equalizer').hidden && document.activeElement.id === 'signal');
});

// With an empty queue nothing opens the other output, which may be in use.
scene('Each output keeps its own equalizer, also after a restart', async app => {
  await openIt(app); await choose(app, 'dt 1770'); await app.key('Escape'); const mine = JSON.stringify((await eq(app)).eq);
  await app.click('#signal'); await app.until('the panel names it', () => $('eq-short').textContent.includes('DT 1770') && $('eq-quick').checked);
  await app.click('#devices .device'); await becomes(app, 'the other output has none', e => !e.on && !e.bands.length);
  await app.js(name => all('#devices .device').find(b => b.textContent === name).click(), app.output.name); await becomes(app, 'the first one has kept its own', e => JSON.stringify(e) === mine);
  await app.restart(); await becomes(app, 'after a restart', e => JSON.stringify(e) === mine); await app.is('and it is shown', () => $('eq-quick').checked);
});
