// The web view can crash while the music plays. Here it is made to: its page first, then all of it.
import { execFileSync } from 'node:child_process';
import { scene, wait } from './app.mjs';

const ps = command => execFileSync('powershell', ['-NoProfile', '-Command', command]).toString().trim();
const child = (parent, more = '') => ps(`Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe' AND ParentProcessId=${parent}" ${more} | Select-Object -First 1 -ExpandProperty ProcessId`);

scene('The music outlives its window', async app => {
  await app.play(); await app.invoke('repeat', { mode: 'one' });
  for (const what of ['page', 'web view', 'web view, again']) {
    const engine = child(app.program.pid), victim = what === 'page' ? child(engine, "| Where-Object { $_.CommandLine -match '--type=renderer' }") : engine;
    await app.js(() => { window.old = true; });
    process.kill(+victim); await wait(300);
    for (let i = 0; i < 50; i++) { await app.connect(); if (!await app.js(() => window.old).catch(() => true)) break; await wait(100); }
    await app.ready();
    await app.is(`${what}: the program went on`, app.program.exitCode === null);
    await app.until(`${what}: the song is shown and still plays`, async () => (await status()).playing && $('now-title').textContent === 'Part 1' && !$('now').disabled);
    const before = (await app.invoke('status')).position; await wait(400); await app.is(`${what}: the music moves on`, (await app.invoke('status')).position !== before);
    await app.is(`${what}: there is one window`, ps(`(Get-Process -Id ${app.program.pid}).MainWindowTitle`) === 'Tonearm');
    await app.js(() => $('toggle').click()); await app.until(`${what}: the buttons work`, async () => !(await status()).playing); await app.js(() => $('toggle').click()); await app.playing();
  }
  const gone = new Promise(r => app.program.once('exit', r));
  ps(`(Get-Process -Id ${app.program.pid}).CloseMainWindow() | Out-Null`);
  await app.is('closing the window still ends the program', await Promise.race([gone, wait(5000).then(() => 'no')]) === 0);
});
