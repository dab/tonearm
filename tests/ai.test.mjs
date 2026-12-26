// AI apps: the real link program talks to the app, as Claude would, and every promise about it is checked.
// The link finds a debug build by its name, so close another one of yours that lets AI apps in.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { root, scene, wait } from './app.mjs';

const link = async client => {
  const program = spawn(path.join(root, 'target/debug/tonearm-link.exe'), { env: { ...process.env, TONEARM_DEV: '1' }, stdio: ['pipe', 'pipe', 'inherit'] }), waiting = {}; let rest = '', count = 0;
  program.stdout.on('data', d => { const lines = (rest + d).split('\n'); rest = lines.pop(); for (const l of lines) { const m = JSON.parse(l); waiting[m.id]?.(m.result); } });
  const ask = (method, params = {}) => new Promise((r, no) => { const id = ++count, late = setTimeout(() => no(Error('The link does not answer ' + method)), 15000); waiting[id] = v => { clearTimeout(late); r(v); }; program.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  const hello = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: client, version: '1' } });
  // An answer, or { error } with the words the AI app gets to see. All of them are kept, to look for secrets.
  const said = [], call = async (name, args = {}) => { const r = await ask('tools/call', { name, arguments: args }), text = r.content[0].text; said.push(text); return r.isError ? { error: text } : JSON.parse(text); };
  const end = async () => { const gone = new Promise(r => program.once('exit', r)); program.stdin.end(); return Promise.race([gone, wait(3000).then(() => program.kill())]); };
  return { hello, ask, call, said, end };
};
const allow = async app => { await app.click('#menu-button'); await app.click('#ai-apps'); await app.until('allowed', () => $('ai-apps').checked); await app.click('#menu-button'); };
const withLink = (name, run) => scene(name, async app => { await app.until('songs are read', () => !$('quality').disabled); const claude = await link('claude-ai'); try { await run(app, claude); } finally { await claude.end(); } });

withLink('AI apps are shut out until the listener lets them in', async (app, claude) => {
  await app.is('it greets', claude.hello.protocolVersion === '2025-06-18'); await app.is('it has seven tools', (await claude.ask('tools/list')).tools.length === 7);
  await app.is('off to begin with', !await app.js(() => $('ai-apps').checked) && /open Tonearm/.test((await claude.call('now_playing')).error));
  await allow(app); await app.is('let in', (await claude.call('now_playing')).state === 'nothing in the queue');
  await app.click('#menu-button'); await app.click('#ai-apps'); await app.until('off', () => !$('ai-apps').checked); await app.is('off is off', !!(await claude.call('now_playing')).error);
  await app.click('#ai-apps'); await app.until('on', () => $('ai-apps').checked); await wait(1500); await app.is('on again', !(await claude.call('now_playing')).error);
  await app.restart(); await app.is('it is remembered', () => $('ai-apps').checked); await wait(500); const later = await link('claude-ai'); await app.is('and works', !!(await later.call('library_overview')).albums);
  await app.is('the link ends with its app', await later.end() === 0);
});

withLink('AI apps find only what is in the library', async (app, claude) => {
  await allow(app); const o = await claude.call('library_overview'); await app.is('an overview', o.albums > 50 && o.songs > 200 && Object.keys(o.albums_per_genre).length >= 3);
  const songs = () => claude.call('search_library', { what: 'songs', limit: 8, per_artist: 2 }), a = await songs(), b = await songs(); await app.is('songs by chance, others each time', a.found.length === 8 && JSON.stringify(a.found) !== JSON.stringify(b.found));
  const { found: [lantern] } = await claude.call('search_library', { text: 'lantern', limit: 3 }); await app.is('an album by its title', /Lantern/.test(lantern.title)); await app.is('and its songs', (await claude.call('album_songs', { albums: [lantern.id] })).albums[0].songs.length === 5);
  await app.is('a wrong question is explained', /do not fit/.test((await claude.call('search_library', { mood: 'sad' })).error));
  await app.is('invented songs change nothing', /nothing was changed/.test((await claude.call('add_to_queue', { ids: ['999999999'] })).error) && await app.js(() => queue() === ''));
  const other = await link('other'), many = await Promise.all([...Array(12)].map((_, i) => (i % 2 ? claude : other).call('search_library', { limit: 5 }))); await other.end(); await app.is('twelve questions at once', many.every(m => m.found?.length === 5));
});

withLink('AI apps change the queue, never the music that plays, and all can be undone', async (app, claude) => {
  await allow(app); const { found: [lantern] } = await claude.call('search_library', { text: 'lantern', limit: 1 }), own = (await claude.call('album_songs', { albums: [lantern.id] })).albums[0].songs.map(s => s.id), some = (await claude.call('search_library', { what: 'songs', limit: 8, per_artist: 2 })).found.map(s => s.id);
  const length = (what, n) => app.until(`${what}: ${n} songs`, k => all('#queue-list .track').length === k, n);
  let q = await claude.call('add_to_queue', { ids: [own[0], 'nope'] }); await app.is('an empty queue waits, and what is missing is named', q.state === 'paused' && q.not_found[0] === 'nope' && q.added.songs === 1);
  await app.until('the listener is told, with Undo', () => queue() === '1*' && $('notice-text').textContent.startsWith('Claude added') && !$('notice-undo').hidden);
  await claude.call('undo_queue_change'); await length('undone', 0); await app.is('nothing is left to undo', /no change of yours/.test((await claude.call('undo_queue_change')).error));

  await app.play(); await app.invoke('repeat', { mode: 'one' }); const before = await app.invoke('status');
  q = await claude.call('add_to_queue', { ids: some.slice(0, 3), where: 'next' }); const after = await app.invoke('status');
  await app.is('the music goes on', q.state === 'playing' && after.playing && after.index === before.index && after.position >= before.position); await app.is('they come next', q.next.slice(0, 3).map(s => s.id).join() === some.slice(0, 3).join() && q.songs_next === 7);
  q = await claude.call('add_to_queue', { ids: [lantern.id] }); await app.is('a whole album at the end', q.songs_next === 12); q = await claude.call('undo_queue_change'); await app.is('one step back', q.songs_next === 7); q = await claude.call('undo_queue_change'); await app.is('two steps back', q.songs_next === 4 && q.state === 'playing');
  q = await claude.call('replace_queue', { ids: some }); await app.is('a new queue plays', q.state === 'playing' && q.songs_next === 7 && q.song.id === some[0]); await claude.call('undo_queue_change'); await wait(500); q = await claude.call('now_playing'); await app.is('the old one is back and plays', q.songs_next === 4 && q.state === 'playing');

  await claude.call('add_to_queue', { ids: [own[1]] }); await length('added', 6); await app.js(() => all('#queue-list .remove')[1].click()); await length('one removed by the listener', 5); await app.is('a change by the listener is not undone', /no change of yours/.test((await claude.call('undo_queue_change')).error)); await length('left as it is', 5);
  await claude.call('add_to_queue', { ids: [own[2]] }); await length('added', 6); await app.click('#notice-undo'); await length('undone by the listener', 5);
  await app.js(() => $('shuffle').click()); await app.until('shuffled', () => $('shuffle').ariaPressed === 'true'); await wait(200); const mix = await claude.call('now_playing'); await claude.call('add_to_queue', { ids: own.slice(0, 2), where: 'next' }); q = await claude.call('undo_queue_change'); await app.is('undone in a mix as well', JSON.stringify(q.next) === JSON.stringify(mix.next));
  const other = await link('other'); await other.call('add_to_queue', { ids: [own[0]] }); await app.until('another app is not called Claude', () => $('notice-text').textContent.startsWith('An AI app added')); await other.end();
  await app.is('no address, sign-in or folder was told', !/127\.0\.0\.1|test-token|\/library|Shop|Test server|\.wav/.test(claude.said.join('')));
});
