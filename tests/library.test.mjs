// Finding music: search, artists, filters, versions, and a server that changes or goes away.
import { scene, wait } from './app.mjs';

// Opens the menu of a row with the right button and tells what it offers.
const menu = async (app, selector, nth = 0) => {
  await app.click(selector, nth, 'right'); await app.until('the menu', () => !$('adding').hidden); await app.settled();
  return app.js(() => all('#adding button').filter(b => b.checkVisibility()).map(b => b.textContent).join());
};
const adds = 'Play next,Add to queue,Add to playlist…';
const album = (app, title) => app.until('the album ' + title, t => $('playing').hidden && !$('album').hidden && $('album-title').textContent === t && songs() === 5, title);
const artist = (app, name) => app.until('the artist ' + name, n => $('playing').hidden && !$('albums').hidden && $('artist-name').textContent === n && all('.sleeve').length > 5, name);

scene('Albums can be seen before their songs are read', async app => {
  await app.until('albums are there, filters by sound not yet', () => all('.sleeve').length > 60 && $('quality').disabled);
  // Two versions of Lantern are one album here, so 63 on the server are 62.
  await app.until('then the songs', () => all('.sleeve').length === 62 && !$('quality').disabled && $('reading').hidden);
  await app.is('an album without a title is called after its folder', () => !!sleeve('Blue Cellar Tapes') && !sleeve('[Unknown'));
  await app.until('covers arrive', () => all('.sleeve img').filter(i => i.naturalWidth).length > 10);
}, { ready: false });

scene('Search finds songs, artists and albums, and the way back works', async app => {
  await app.until('songs are read', () => !$('quality').disabled);
  await app.type('search', 'part 3 lantern');
  await app.until('songs are found', () => !$('songs').hidden && !!one('#song-list .track'));
  await app.type('search', 'olafur harb');
  await app.until('accents do not matter', () => { const l = all('.sleeve'); return l.length > 0 && l.every(b => /Harbour.* – Ólafur/.test(b.dataset.tip)); });
  await app.type('search', 'olafur');
  await app.until('the artist is found', () => !$('people').hidden && all('.person').length === 1);
  await app.click('.person');
  await app.until('the page of the artist', () => $('artist-name').textContent === 'Ólafur Bech' && all('.sleeve').length === 11 && !$('back').hidden);
  await app.is('oldest album first', () => all('.sleeve small').map(x => +x.textContent).every((y, i, l) => !i || y >= l[i - 1]));
  await app.click('.sleeve'); await app.until('the album opens', () => !$('album').hidden && songs() === 5);
  await app.click('#back'); await app.until('back to the artist', () => $('artist-name').textContent === 'Ólafur Bech' && !$('albums').hidden);
  await app.click('#back'); await app.until('back to the start', () => $('back').hidden && all('.sleeve').length === 62);
  await app.click('[data-tab=artists]'); await app.until('all artists', () => all('.person').length === 6);
});

scene('Filters combine and can be taken off', async app => {
  await app.until('songs are read', () => !$('quality').disabled);
  await app.click('#filter-button');
  await app.is('genres are tidy', () => ['Electronic', 'Dance', 'Pop', 'Rock', 'Jazz', 'Classical'].filter(g => [...$('genre').options].some(o => o.text.startsWith(g))).length >= 4);
  await app.js(() => { set('genre', 'Jazz'); set('decade', '1980'); });
  await app.until('both count', () => all('.sleeve').length > 0 && all('.sleeve').length < 13 && all('.chip').length === 2);
  await app.click('.chip'); await app.until('one is off', () => all('.chip').length === 1);
  await app.js(() => $('clear').click()); await app.until('all are off', () => all('.sleeve').length === 62);
  await app.js(() => set('quality', 'hi-res')); await app.until('only hi-res', () => all('.sleeve').length > 20 && all('.sleeve').length < 62);
  await app.js(() => { $('clear').click(); set('tidy', 'damaged'); }); await app.until('the damaged album', () => all('.sleeve').map(b => b.dataset.tip).join() === 'Broken Bells – Quiet Engines');
  await app.js(() => { $('filter-button').click(); one('.sleeve').click(); });
  await app.until('its damaged songs are marked', () => $('tracks').textContent.match(/looks damaged/g)?.length === 2);
  await app.is('and the folder is told', () => $('folder').textContent.includes('Broken Bells'));
  await app.js(() => { $('back').click(); $('clear').click(); set('sort', 'title'); });
  await app.until('sorted by title', () => all('.sleeve b').map(b => b.textContent).every((t, i, l) => !i || l[i - 1].localeCompare(t) <= 0));
});

scene('Of two versions the better one comes first', async app => {
  await app.until('songs are read', () => !$('quality').disabled);
  await app.open('Lantern');
  await app.until('both are offered', () => all('#versions .device').map(b => b.firstChild.firstChild.textContent + b.ariaPressed).join() === 'WAV 24-bit 96 kHztrue,WAV 16-bit 44.1 kHzfalse');
  await app.click('#versions .device', 1); await app.until('the other one opens', () => $('album-facts').textContent.includes('16-bit 44.1'));
  await app.click('#album-artist'); await app.until('its artist', () => $('artist-name').textContent === 'The Low Tides');
  await app.key('Escape'); await app.until('Esc goes back', () => !$('album').hidden);
});

scene('A right click leads to the artist and the album, from every list', async app => {
  await app.until('songs are read', () => !$('quality').disabled);
  await app.is('from a cover', await menu(app, '.sleeve[data-tip^="Slow Rivers –"]') === adds + ',Go to artist'); await app.click('#go-artist'); await artist(app, 'Marsh & Vale');
  await app.is('nothing leads to where you are', await menu(app, '.sleeve') === adds); await app.key('Escape');
  await app.click('[data-tab=albums]'); await app.open('Slow Rivers');
  await app.is('from an album', await menu(app, '#tracks .track') === adds + ',Go to artist'); await app.key('Escape');
  await menu(app, '#tracks .track', 3); await app.click('#go-artist'); await artist(app, 'Nine Lamps');
  await app.click('#back'); await album(app, 'Slow Rivers');
  await menu(app, '#tracks .track', 4); await app.click('#go-artist'); await artist(app, 'Marsh & Vale'); // the guest has no page
  await app.type('search', 'part 3 lantern'); await app.until('songs are found', () => all('#song-list .track').length > 0);
  await app.is('from a search', await menu(app, '#song-list .track') === adds + ',Go to artist,Go to album'); await app.click('#go-album');
  await app.until('its album', () => !$('album').hidden && $('album-title').textContent.startsWith('Lantern') && songs() === 5);
  await app.click('[data-tab=playlists]'); await app.is('a playlist has no artist', await menu(app, '.sleeve') === adds); await app.key('Escape');
  await app.click('.sleeve'); await app.until('it opens', () => songs() === 3);
  await menu(app, '#tracks .track', 2); await app.click('#go-album'); await album(app, 'Paper Moon');
  await app.click('#back'); await app.until('back to the playlist', () => $('album-title').textContent === 'Sunday Slow' && songs() === 3);
});

scene('A tooltip comes when the mouse rests, and never over a menu', async app => {
  await app.until('songs are read', () => !$('quality').disabled);
  const { midX: x, midY: y } = await app.box('.sleeve', 1), tip = () => app.js(() => $('tip').hidden ? '' : $('tip').textContent), rest = async (x, y) => { await app.mouse('Moved', x - 4, y); await app.mouse('Moved', x, y); await wait(900); };
  await app.is('the system shows none of its own', () => !all('[title]').length);
  await rest(x, y); await app.is('the whole name', await tip() === await app.js(() => all('.sleeve')[1].dataset.tip) && (await tip()).includes(' – '));
  await app.is('beside the mouse, inside the window', () => { const r = $('tip').getBoundingClientRect(); return r.x >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; });
  await app.clickAt(x, y, 'right'); await app.until('the menu', () => !$('adding').hidden); await app.is('the tooltip went at once', await tip() === ''); await wait(900); await app.is('and stays away', await tip() === '');
  const other = await app.box('.sleeve', 0); await rest(other.midX, other.midY); await app.is('nor does another one come', await tip() === ''); await app.key('Escape');
  await app.mouse('Moved', x, y); await app.clickAt(x, y, 'right'); await wait(900); await app.is('nor when the click is quick', await tip() === ''); await app.key('Escape');
  await rest(x, y); await app.is('without a menu it is back', await tip() !== ''); await app.key('Escape'); await app.is('a key takes it away', await tip() === '');
  const close = await app.box('#close'); await rest(close.midX, close.midY); await app.is('at the edge it stays inside', () => $('tip').textContent === 'Close' && $('tip').getBoundingClientRect().right <= innerWidth - 7);
});

scene('The queue leads to the artist and the album, and the music goes on', async app => {
  await app.play('Slow Rivers'); await app.invoke('repeat', { mode: 'one' }); await app.view(true);
  await app.is('all the ways', await menu(app, '#queue-list .track', 3) === 'Add to playlist…,Go to artist,Go to album');
  await app.key('ArrowDown'); await app.key('ArrowDown'); await app.is('the arrow keys go through it', () => document.activeElement === $('go-album'));
  await app.key('ArrowDown'); await app.key('ArrowDown'); await app.key('Enter'); await artist(app, 'Nine Lamps');
  await app.view(true); await menu(app, '#queue-list .track', 1); await app.click('#go-album'); await album(app, 'Slow Rivers');
  await app.view(true); await menu(app, '#queue-list .track', 1); await app.click('#go-album'); await album(app, 'Slow Rivers'); // already there
  await app.click('#back'); await artist(app, 'Nine Lamps');
  await app.is('the queue is as it was', async () => queue() === '1* 2 3 4 5' && (await status()).playing);
});

scene('A random album or artist opens, and none twice before all had their turn', async app => {
  await app.until('songs are read', () => !$('quality').disabled);
  await app.is('on the albums', () => $('random').checkVisibility() && $('random').textContent === 'Random album');
  await app.js(() => { set('genre', 'Jazz'); set('decade', '1980'); }); const few = await app.until('a few albums', () => { const l = all('.sleeve b').map(b => b.textContent); return l.length > 1 && l.length < 13 && l; });
  const met = [];
  for (const _ of few) { await app.click('#random'); met.push(await app.until('an album', () => !$('album').hidden && songs() === 5 && $('album-title').textContent)); await app.click('#back'); await app.until('back, still filtered', () => !$('albums').hidden && all('.chip').length === 2); }
  await app.is('each of the filtered ones once', met.sort().join() === few.sort().join());
  await app.click('#random'); await app.until('then it begins anew', () => !$('album').hidden && songs() === 5);
  await app.is('nothing plays or waits by itself', async () => queue() === '' && !(await status()).playing);
  await app.click('[data-tab=artists]'); await app.until('on the artists', () => all('.person').length === 6 && $('random').textContent === 'Random artist');
  const names = new Set();
  for (let i = 0; i < 6; i++) { await app.click('#random'); names.add(await app.until('an artist', () => $('random').hidden && !$('artist-name').hidden && $('artist-name').textContent)); await app.click('#back'); await app.until('back', () => all('.person').length === 6); }
  await app.is('all six', names.size === 6);
  await app.click('[data-tab=playlists]'); await app.until('not for playlists', () => all('.sleeve').length === 2 && $('random').hidden);
  await app.click('[data-tab=albums]'); await app.type('search', 'harbour'); await app.until('nor in a search', () => !$('albums-title').hidden && $('random').hidden);
});

scene('A change on the server arrives, and the next start needs no waiting', async app => {
  await app.until('songs are read', () => !$('quality').disabled);
  await fetch(app.address + '/test/rename', { headers: { 'X-Plex-Token': 'test-token' } });
  // The page looks again when the listener comes back to it after a while.
  await app.js(() => { const real = Date.now; Date.now = () => real() + 120000; window.dispatchEvent(new Event('focus')); });
  await app.until('the new name', () => !!sleeve('Renamed Harbour'));
  await app.restart();
  await app.is('it opens from this computer', () => !!sleeve('Renamed Harbour'));
});

scene('A lost server is explained', async app => {
  app.server.kill();
  await app.js(() => one('.sleeve').click()); await app.until('the album opens, for it is kept here', () => songs() === 5);
  await app.js(() => $('play-album').click());
  await app.until('a message', () => !$('notice').hidden && $('notice-text').textContent.length > 20);
  app.errors.length = 0; // covers that did not come
});
