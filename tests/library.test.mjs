// Finding music: search, artists, filters, versions, and a server that changes or goes away.
import { scene } from './app.mjs';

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
  await app.until('accents do not matter', () => { const l = all('.sleeve'); return l.length > 0 && l.every(b => /Harbour.* – Ólafur/.test(b.title)); });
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
  await app.js(() => { $('clear').click(); set('tidy', 'damaged'); }); await app.until('the damaged album', () => all('.sleeve').map(b => b.title).join() === 'Broken Bells – Quiet Engines');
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
