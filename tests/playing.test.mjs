// Now Playing: opening and closing it with every key and button, and no click that gets lost.
import { scene, wait } from './app.mjs';

const open = app => app.until('open', () => !$('playing').hidden), shut = app => app.until('closed', () => $('playing').hidden);

scene('Now Playing opens and closes in every way', async app => {
  await app.is('there is nothing to show yet', () => $('now').disabled);
  await app.click('#queue-button'); await open(app); await app.is('the empty queue says so', () => !$('queue-empty').hidden); await app.settled(); await app.key('Escape'); await shut(app); await app.settled();
  await app.play(); await app.invoke('repeat', { mode: 'one' });
  await app.is('bars mark the song that sounds', () => all('#tracks .bars').length === 1 && $('app').classList.contains('sounding'));
  await app.view(true);
  await app.is('one album needs one cover', () => !$('queue-list').classList.contains('mixed') && !one('#queue-list .cover'));
  await app.is('cover and title', () => $('playing-art').naturalWidth > 0 && $('playing-title').textContent === $('now-title').textContent && !!$('playing-album').textContent);
  await app.is('what is behind cannot be reached', () => $('view').inert && one('header').inert);
  await app.view(false); await app.view(true); await app.key('/'); await shut(app); await app.until('/ goes to the search', () => document.activeElement.id === 'search' && !$('view').inert); await app.settled();
  await app.view(true); await app.click('#playing-artist'); await shut(app); await app.until('the artist', () => !$('artist-name').hidden);
});

scene('Space plays and pauses, also after a click on a button', async app => {
  await app.open('Lantern'); await app.click('#play-album'); await app.playing(); await app.invoke('repeat', { mode: 'one' });
  await app.key(' '); await app.until('paused', async () => !(await status()).playing); await app.key(' '); await app.until('playing', async () => (await status()).playing);
});

scene('Esc closes only what is on top', async app => {
  await app.play(); await app.invoke('repeat', { mode: 'one' }); await app.view(true);
  await app.click('#queue-save'); await app.until('the playlist picker', () => !$('picker').hidden); await app.click('#new-name');
  await app.key('Escape'); await app.until('it is closed, Now Playing is not', () => $('picker').hidden && !$('playing').hidden);
});

scene('Every click is heard, however quick', async app => {
  await app.play(); await app.invoke('repeat', { mode: 'one' }); await app.settled();
  await app.js(() => { window.heard = 0; $('now').addEventListener('click', () => window.heard++); });
  const { midX, midY } = await app.box('#now'); let sent = 0;
  for (const gap of [10, 40, 80, 120, 180, 240, 300, 380, 450]) {
    await app.clickAt(midX, midY); await wait(gap); await app.clickAt(midX, midY); sent += 2; await wait(100); await app.settled();
    await app.is(`two clicks ${gap} ms apart are both heard, and it is closed again`, n => window.heard === n && $('playing').hidden, sent);
  }
  for (let round = 0; round < 4; round++) {
    for (let i = 0; i < 7; i++) { await app.js(() => $('now').click()); await wait(60); }
    await app.settled(); await app.is('after seven quick clicks it is open', () => !$('playing').hidden && $('view').inert);
    await app.js(() => $('now').click()); await shut(app); await app.settled();
  }
});
