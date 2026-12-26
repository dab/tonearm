// Playlists live on the server, so each step is also checked there.
import { scene } from './app.mjs';

const get = (app, what) => fetch(app.address + what, { headers: { 'X-Plex-Token': 'test-token' } }).then(r => r.json()).then(j => j.MediaContainer.Metadata);
const lists = async app => (await get(app, '/playlists')).map(p => `${p.title}:${p.leafCount}`).join();
// Album and part of each song: 101 is Part 1 of the second album.
const songsOf = async (app, id) => (await get(app, `/playlists/${id}/items`)).map(t => t.ratingKey - 10000).join(' ');
const onServer = async (app, what, get, wanted) => { let got; for (let i = 0; i < 60; i++) { got = await get(); if (got === wanted) return; await new Promise(r => setTimeout(r, 50)); } await app.is(`${what}: ${wanted} on the server, not ${got}`, false); };
const openFirst = async app => { await app.click('[data-tab=playlists]'); await app.until('two playlists', () => all('.sleeve').length === 2); await app.click('.sleeve'); await app.until('it opens', () => $('album-title').textContent === 'Sunday Slow' && songs() === 3); };

scene('Songs of a playlist can be removed, put back and moved', async app => {
  await openFirst(app); const order = (what, wanted) => onServer(app, what, () => songsOf(app, 501), wanted);
  await app.click('#about-more'); await app.is('a long description unfolds', () => $('about').clientHeight > 150);
  await app.js(() => all('#tracks .remove')[1].click()); await app.until('one is gone', () => songs() === 2); await order('removed', '101 303');
  await app.click('#notice-undo'); await app.until('it is back', () => songs() === 3); await order('in its old place', '101 202 303');
  await app.js(() => all('#tracks .grip')[2].focus()); await app.key('ArrowUp'); await order('moved up', '101 303 202');
  await app.until('the focus went along', () => document.activeElement === all('#tracks .grip')[1]); await app.key('ArrowUp'); await order('up to the top', '303 101 202');
});

scene('Songs, albums and the queue go into playlists', async app => {
  await app.open('Lantern'); const pick = async how => { await app.js(h => { $(h).click(); $('add-playlist').click(); }, how); await app.until('the choice', () => !$('picker').hidden && all('.choice').length > 0); };
  const song = async i => { await app.js(k => { all('#tracks .extra')[k].click(); $('add-playlist').click(); }, i); await app.until('the choice', () => !$('picker').hidden && all('.choice').length > 0); };
  await song(2); await app.is('the smart playlist is not offered', () => all('.choice').length === 1); await app.click('.choice');
  await app.until('it says what it did', () => $('notice-text').textContent.includes('Added “Part 3” to Sunday Slow')); await onServer(app, 'added', () => lists(app), 'Sunday Slow:4,Everything:1');
  await song(2); await app.click('.choice'); await app.until('it notices a song that is there already', () => !$('picker-twice').hidden && $('twice-new').hidden); await app.click('#twice-none');
  await pick('add-album'); await app.click('.choice'); await app.until('and that some of an album are', () => !$('picker-twice').hidden && !$('twice-new').hidden); await app.click('#twice-none');
  await pick('add-album'); await app.type('new-name', 'Evening & Rain'); await app.key('Enter'); await app.until('a new one', () => $('notice-text').textContent.includes('to Evening & Rain') && $('picker').hidden);
  await onServer(app, 'with the whole album', () => lists(app), 'Sunday Slow:4,Everything:1,Evening & Rain:5');
  await app.js(() => { $('add-album').click(); $('add-last').click(); }); await app.until('a queue', () => queue() === '1* 2 3 4 5');
  await app.js(() => $('queue-save').click()); await app.type('new-name', 'Kept'); await app.key('Enter'); await app.until('the queue is saved', () => $('notice-text').textContent.includes('Saved the queue to Kept'));
  await onServer(app, 'saved', () => lists(app), 'Sunday Slow:4,Everything:1,Evening & Rain:5,Kept:5');
});

scene('A playlist can be renamed, and is deleted only after a question', async app => {
  await openFirst(app); const editor = shown => app.until(shown ? 'the panel' : 'no panel', s => $('editor').hidden !== s, shown);
  await app.click('#edit-playlist'); await editor(true); await app.click('#edit-playlist'); await editor(false);
  await app.click('#edit-playlist'); await app.type('rename-to', 'Monday Slow'); await app.key('Enter'); await app.until('the new name', () => $('album-title').textContent === 'Monday Slow'); await onServer(app, 'renamed', () => lists(app), 'Monday Slow:3,Everything:1');
  await app.click('#edit-playlist'); await app.click('#delete'); await app.until('it asks', () => !$('delete-sure').hidden); await onServer(app, 'still there', () => lists(app), 'Monday Slow:3,Everything:1');
  await app.click('#delete-yes'); await app.until('one is left here', () => all('.sleeve').length === 1); await onServer(app, 'deleted', () => lists(app), 'Everything:1');
});

scene('From a playlist to the album that plays, and back', async app => {
  await openFirst(app); await app.js(() => all('#tracks .track')[1].click()); await app.playing(); await app.invoke('repeat', { mode: 'one' });
  await app.view(true); await app.click('#playing-album'); await app.until('the album', () => $('album-title').textContent === 'Slow Rivers');
  await app.click('#back'); await app.until('the playlist', () => $('album-title').textContent === 'Sunday Slow' && songs() === 3);
  await app.js(() => $('shuffle-album').click()); await app.until('it can be shuffled', () => all('#queue-list .track').length === 3 && $('shuffle').ariaPressed === 'true');
});
