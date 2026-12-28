// The queue: adding, moving, removing, undoing, shuffling, repeating, and finding it again after a restart.
import { scene, wait } from './app.mjs';

const queued = (app, what, wanted) => app.until(`${what}: ${wanted}`, w => queue() === w, wanted);
const add = (app, song, how) => app.js((i, h) => { all('#tracks .extra')[i].click(); $(h).click(); }, song, how);
// A click while the last change is still being made is ignored, so click until it is so.
const shuffle = (app, on) => app.until(on ? 'shuffled' : 'in order', o => { if (($('shuffle').ariaPressed === 'true') === o) return true; $('shuffle').click(); }, on);

scene('Songs can be added, moved and removed while the music goes on', async app => {
  await app.open('Lantern'); await app.js(() => all('#tracks .track')[1].click()); await app.playing(); await app.invoke('repeat', { mode: 'one' });
  await add(app, 4, 'add-next'); await queued(app, 'play next', '1 2* 5 3 4 5');
  await add(app, 0, 'add-next'); await queued(app, 'the next pick comes before the first', '1 2* 1 5 3 4 5');
  await app.view(true);
  const from = await app.box('#queue-list .grip', 6), to = await app.box('#queue-list .grip', 0), end = to.midY - 12;
  await app.mouse('Moved', from.midX, from.midY); await app.mouse('Pressed', from.midX, from.midY, { button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) { await app.mouse('Moved', from.midX, from.midY + (end - from.midY) * i / 8, { button: 'left', buttons: 1 }); await wait(16); }
  await wait(150); await app.mouse('Released', from.midX, end, { button: 'left', clickCount: 1 });
  await queued(app, 'dragged to the top', '5 1 2* 1 5 3 4'); await app.settled();
  await app.js(() => all('#queue-list .grip')[5].focus()); await app.key('ArrowDown');
  await queued(app, 'moved with the keyboard', '5 1 2* 1 5 4 3'); await app.is('the focus went along', () => document.activeElement === all('#queue-list .grip')[6]);
  await app.click('#queue-list .remove'); await queued(app, 'removed', '1 2* 1 5 4 3');
  await app.is('no message covers the queue', () => $('notice').hidden && !$('queue-undo').hidden);
  await app.click('#queue-undo'); await queued(app, 'undone', '5 1 2* 1 5 4 3');
  await app.is('the music was not disturbed', async () => { const s = await status(); return s.playing && s.index === 2 && $('now-title').textContent === 'Part 2'; });
  await app.invoke('repeat', { mode: 'off' }); await app.invoke('seek', { seconds: 7 }); await queued(app, 'then comes the one added last', '5 1 2 1* 5 4 3');
});

scene('Play next is right after the song that plays, also inside an album that was added so', async app => {
  await app.play(); await app.invoke('repeat', { mode: 'one' }); await app.js(() => $('back').click()); await app.open('Slow Rivers');
  await app.js(() => { $('add-album').click(); $('add-next').click(); }); await queued(app, 'the album comes next, in its order', '1* 1 2 3 4 5 2 3 4 5');
  await app.js(() => $('next').click()); await queued(app, 'its first song plays', '1 1* 2 3 4 5 2 3 4 5');
  await add(app, 4, 'add-next'); await queued(app, 'a song comes before the rest of the album', '1 1* 5 2 3 4 5 2 3 4 5');
  await app.js(() => { $('add-album').click(); $('add-next').click(); }); await queued(app, 'and an album before that song', '1 1* 1 2 3 4 5 5 2 3 4 5 2 3 4 5');
});

scene('Clearing and replacing can be undone', async app => {
  await app.play(); await app.invoke('repeat', { mode: 'one' }); await app.view(true);
  await app.click('#queue-clear'); await queued(app, 'what is next is gone, the song stays', '1*');
  await app.is('it still plays', async () => (await status()).playing && $('queue-clear').textContent === 'Clear all');
  await app.click('#queue-undo'); await queued(app, 'back', '1* 2 3 4 5');
  await app.view(false); await app.js(() => $('back').click()); await app.open('Slow Rivers'); await app.js(() => all('#tracks .track')[2].click());
  await queued(app, 'another album replaces it', '1 2 3* 4 5'); await app.is('it is the other album', () => $('now-artist').textContent.includes('Marsh'));
  await app.js(() => $('queue-undo').click()); await queued(app, 'the old queue', '1* 2 3 4 5'); await app.playing();
  await app.js(() => { $('queue-clear').click(); }); await queued(app, 'next is clear', '1*');
  await app.js(() => { $('queue-clear').click(); }); await queued(app, 'all is clear', ''); await app.is('the player says so', () => $('now-title').textContent === 'Nothing playing' && !$('queue-empty').hidden);
  await app.click('#notice-undo'); await queued(app, 'even that can be undone', '1*');
});

scene('A right click on a cover adds the album', async app => {
  await app.until('songs are read, for the covers are drawn again then', () => !$('quality').disabled);
  await app.click('.sleeve', 0, 'right'); await app.until('the menu', () => !$('adding').hidden);
  await app.click('#add-last'); await app.until('five songs wait, without starting', async () => all('#queue-list .track').length === 5 && !(await status()).playing);
});

scene('Dragging lands where it is dropped, also after a pause', async app => {
  await app.open('Lantern'); await app.js(() => { $('add-album').click(); $('add-last').click(); }); await queued(app, 'queued', '1* 2 3 4 5'); await app.view(true);
  for (let round = 0; round < 6; round++) {
    const now = (await app.js(() => queue())).split(' '), from = await app.box('#queue-list .grip', 1), to = await app.box('#queue-list .grip', 3);
    await app.mouse('Moved', from.midX, from.midY); await wait(60); await app.mouse('Pressed', from.midX, from.midY, { button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) { await app.mouse('Moved', from.midX, from.midY + (to.y - from.y + 6) * i / 8, { button: 'left', buttons: 1 }); await wait(16); }
    const held = await app.box('#queue-list .dragged'); await app.is('the row is under the pointer', Math.abs(held.midY - to.midY - 6) < 30);
    await app.is('the heading "Next" stays', () => getComputedStyle(one('#queue-list .now'), '::after').content === '"Next"');
    if (round % 2) await app.picture(); // a frame in between once let the row jump back
    await wait(round % 3 * 250); await app.mouse('Released', to.midX, to.midY + 6, { button: 'left', clickCount: 1 });
    await queued(app, `drag ${round + 1}`, [now[0], now[2], now[3], now[1], now[4]].join(' ')); await app.settled();
  }
});

scene('Shuffle mixes what comes and gives the order back', async app => {
  await app.is('shuffle waits for a queue, repeat does not', () => $('shuffle').disabled && !$('repeat').disabled && $('repeat').dataset.mode === 'off');
  await app.play(); await app.invoke('repeat', { mode: 'one' });
  const mixes = new Set();
  for (let i = 0; i < 6; i++) {
    await shuffle(app, true);
    const mix = await app.js(() => queue()); mixes.add(mix);
    await app.is('the song that plays stays first: ' + mix, mix.startsWith('1*') && mix.replace('*', '').split(' ').sort().join('') === '12345');
    if (i < 5) { await shuffle(app, false); await queued(app, 'the order is back', '1* 2 3 4 5'); }
  }
  await app.is('it is really mixed: ' + [...mixes].join(' | '), mixes.size > 2);
  await app.is('the music carried on', async () => { const s = await status(); return s.playing && s.index === 0 && s.position > .3; });
  await app.js(() => $('next').click()); await app.until('the second of the mix', async () => (await status()).index === 1);
  await add(app, 4, 'add-next'); await app.until('a pick comes next, also in a mix', () => queue().split(' ').length === 6 && queue().split(' ')[2] === '5');
  const current = await app.js(() => $('now-title').textContent);
  await shuffle(app, false);
  await app.until('in order again: same song, and the pick is still next', async title => $('shuffle').ariaPressed === 'false' && $('now-title').textContent === title && queue().split(' ')[(await status()).index + 1] === '5', current);
  const first = new Set();
  for (let i = 0; i < 9; i++) { await app.js(() => $('shuffle-album').click()); await app.until('a shuffled album', async () => queue().split(' ').length === 5 && (await status()).index === 0 && $('shuffle').ariaPressed === 'true'); first.add(await app.js(() => queue()[0])); }
  await app.is('it begins with different songs', first.size > 1);
});

scene('Repeat goes round, or plays one song again', async app => {
  await app.play(); await app.js(() => $('repeat').click()); await app.until('all', () => $('repeat').dataset.mode === 'all');
  await app.js(() => all('#queue-list .track')[4].click()); await queued(app, 'the last song', '1 2 3 4 5*');
  await app.js(() => $('next').click()); await queued(app, 'round with the button', '1* 2 3 4 5');
  await app.js(() => all('#queue-list .track')[4].click()); await queued(app, 'the last again', '1 2 3 4 5*'); await app.playing();
  await app.invoke('seek', { seconds: 6.5 }); await queued(app, 'round by itself', '1* 2 3 4 5'); await app.playing();
  await app.js(() => $('repeat').click()); await app.until('one', () => $('repeat').dataset.mode === 'one');
  await app.invoke('seek', { seconds: 6.5 }); await app.until('near its end', async () => (await status()).position > 7);
  await app.until('the same song from its start', async () => { const s = await status(); return s.index === 0 && s.playing && s.position > .1 && s.position < 2; });
});

scene('After a restart the queue is back, silent, at the same second', async app => {
  await app.open('Lantern'); await app.js(() => all('#tracks .track')[2].click()); await app.playing();
  await app.js(() => set('seek', 4)); await app.until('near 4 s', async () => (await status()).position > 4); await app.js(() => $('toggle').click()); await app.until('paused', () => $('toggle').ariaLabel === 'Play'); await wait(400);
  await app.restart();
  await queued(app, 'the queue', '1 2 3* 4 5'); await app.until('the place in the song', () => +$('seek').value > 4 && +$('seek').value < 6); await wait(500);
  await app.is('it is silent', async () => { const s = await status(); return !s.playing && !s.signal && $('toggle').ariaLabel === 'Play'; });
  await app.js(() => $('toggle').click()); await app.until('it goes on from there', () => $('toggle').ariaLabel === 'Pause' && +$('seek').value > 4.5);
});

scene('A shuffled queue survives being switched off while it plays', async app => {
  await app.play(); await app.invoke('repeat', { mode: 'one' });
  await shuffle(app, true); const mix = await app.js(() => queue());
  await app.js(() => $('next').click()); await app.until('second song', async () => { const s = await status(); return s.index === 1 && s.position > .5; }); const now = await app.js(() => queue()); await wait(300);
  await app.restart();
  await queued(app, `after "${mix}"`, now); await app.is('shuffle and repeat are kept', () => $('shuffle').ariaPressed === 'true' && $('repeat').dataset.mode === 'one');
  await shuffle(app, false); await app.until('the order is back, still silent', async () => queue().replace('*', '') === '1 2 3 4 5' && !(await status()).playing);
});

scene('Signing out leaves nothing', async app => {
  await app.play(); await app.invoke('sign_out'); await app.restart();
  await app.is('the queue is empty', () => queue() === '' && $('now-title').textContent === 'Nothing playing');
});
