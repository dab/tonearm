// What the label claims, the outputs, and playing on.
import { scene } from './app.mjs';

const label = (app, text) => app.until('the label says ' + text, t => $('signal-text').textContent.startsWith(t), text);

scene('The label tells what happens to the sound', async app => {
  await app.click('#signal'); await app.click('#mode [data-pure=false]');
  await app.is('the chosen output is marked', name => one('#devices .device[aria-pressed=true]').textContent === name, app.output.name);
  await app.open('Lantern'); await app.is('the album tells its format', () => $('album-facts').textContent.includes('24-bit 96 kHz'));
  await app.js(() => all('#tracks .track')[1].click());
  await app.until('Shared, in the player and in the panel', () => $('signal-text').textContent === 'Shared' && $('verdict').textContent === 'Shared' && !$('path').hidden && $('now-title').textContent === 'Part 2');
  await app.js(() => one('#mode [data-pure=true]').click()); await label(app, 'Bit-perfect · 24/96');
  await app.js(() => set('volume', 50)); await label(app, 'Volume applied');
  await app.js(() => $('full-volume').click()); await label(app, 'Bit-perfect');
  await app.js(() => { $('back').click(); sleeve('Slow Rivers –').click(); }); await app.until('an album at 48 kHz', () => $('album-facts').textContent.includes('48 kHz'));
  await app.js(() => $('play-album').click()); await label(app, 'Bit-perfect · 24/48');
});

scene('It plays on, pauses and jumps', async app => {
  await app.open('Lantern'); await app.js(() => all('#tracks .track')[1].click()); await app.playing();
  await app.js(() => set('seek', 7)); await app.until('the next song by itself', () => $('now-title').textContent === 'Part 3');
  await app.is('it is marked in the album', () => one('#tracks [aria-current=true]').textContent.includes('Part 3'));
  await app.key(' '); await app.until('space pauses', () => $('toggle').ariaLabel === 'Play');
  await app.key(' '); await app.until('and plays', () => $('toggle').ariaLabel === 'Pause');
  await app.click('#toggle'); await app.until('so does the button', () => $('toggle').ariaLabel === 'Play'); await app.click('#toggle');
  await app.click('#queue-button'); await app.click('#queue-list .track', 4); await app.until('a click in the queue jumps', () => queue() === '1 2 3 4 5*');
});

// With an empty queue nothing opens the other output, which may be in use.
scene('Each output keeps its own mode', async app => {
  await app.click('#signal');
  const pressed = pure => app.until(pure ? 'Pure' : 'Shared', p => one(`#mode [data-pure=${p}]`).ariaPressed === 'true', pure);
  await pressed(true);
  await app.click('#devices .device'); await pressed(false);
  await app.js(name => all('#devices .device').find(b => b.textContent === name).click(), app.output.name); await pressed(true);
});

scene('Nothing sticks out in a narrow window', async app => {
  await app.play();
  for (const [w, h] of [[1000, 700], [880, 700], [420, 740], [420, 520]]) {
    await app.size(w, h, 'light'); await app.settled();
    await app.is(`${w} wide: no scrolling sideways`, () => document.documentElement.scrollWidth <= innerWidth && $('view').scrollWidth <= $('view').clientWidth);
    await app.is(`${w} wide: the player is whole`, () => all('footer button, footer input').every(e => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight; }));
  }
});
