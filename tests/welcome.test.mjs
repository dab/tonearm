// The first screen, with the record and its arm.
import { scene } from './app.mjs';

const turns = () => getComputedStyle(one('.turns')).animationPlayState === 'running';

scene('The first screen explains, and the record turns only while it connects', async app => {
  await app.js(() => $('sign-out').click());
  await app.until('it is there, at rest', () => !$('welcome').hidden && !$('welcome').classList.contains('busy') && getComputedStyle(one('.turns')).animationPlayState === 'paused');
  await app.is('screen readers hear the name and not the drawing', () => one('.sign').getAttribute('aria-label') === 'Tonearm' && one('.deck').ariaHidden === 'true');
  // An address in a range that no computer uses, so nobody answers.
  await app.js(() => { $('by-address').click(); $('address').value = '192.0.2.1'; $('address-form').requestSubmit(); });
  await app.until('it turns', turns);
  for (let i = 0; i < 3 && await app.js(turns); i++) await app.until('no answer: at rest, with a reason', () => !$('welcome').classList.contains('busy') && $('welcome-text').textContent.includes('No Plex server')).catch(e => { if (i === 2) throw e; });
  await app.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await app.is('nothing turns for those who want less motion', () => getComputedStyle(one('.turns')).animationName === 'none');
});

scene('The words are clear of the record at every size', async app => {
  await app.js(() => $('sign-out').click()); await app.until('it is there', () => !$('welcome').hidden);
  for (const [w, h] of [[1120, 760], [900, 520], [681, 520], [680, 760], [420, 520]]) {
    await app.size(w, h, 'dark'); await app.settled();
    await app.is(`${w} × ${h}`, () => {
      const box = s => one(s).getBoundingClientRect(), words = box('#welcome h1'), deck = box('.deck'), sign = box('.sign'), clear = (a, b) => a.left >= b.right || a.right <= b.left || a.top >= b.bottom || a.bottom <= b.top;
      return clear(words, { left: deck.left, top: deck.top, bottom: deck.bottom, right: deck.left + deck.width * .93 }) && clear(words, sign) && $('welcome').scrollWidth <= $('welcome').clientWidth;
    });
  }
});
