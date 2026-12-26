// Makes the pictures and the clip of README.md from an invented library: names, covers and music
// are all made up here. Needs Windows, for the web view can be steered there, and a debug build.
// It plays aloud, so name an output that nothing is connected to:
//   cargo build && node tools/pictures/make.mjs "Digital Output" [stills|clip]
import { fork, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.join(import.meta.dirname, '../..'), to = path.join(root, 'docs');
const [output, only] = process.argv.slice(2);
if (!output) throw Error('Usage: node tools/pictures/make.mjs <part of the name of an output> [stills|clip]');

// ---- The app, steered through its web view

const library = fork(path.join(import.meta.dirname, 'library.mjs')); // a process of its own, for it makes the music as well
const address = 'http://127.0.0.1:' + await new Promise(r => library.once('message', r));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'tonearm-pictures-')), port = 9334;
const app = spawn(path.join(root, 'target/debug/tonearm.exe'), { stdio: 'ignore', env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: work, TONEARM_TEST_SERVER: address, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` } });
const wait = ms => new Promise(r => setTimeout(r, ms));
let page;
for (let i = 0; i < 30 && !page; i++) { await wait(250); page = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json()).then(l => l.find(x => x.type === 'page')).catch(() => {}); }
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
let count = 0, onFrame = null; const asked = {};
ws.onmessage = m => { m = JSON.parse(m.data); if (m.id) asked[m.id](m); else if (m.method === 'Page.screencastFrame') onFrame?.(m.params); };
const cdp = (method, params = {}) => new Promise((r, no) => { const late = setTimeout(() => no(Error('No answer: ' + method + ' ' + (params.expression ?? '').slice(0, 120))), 10000); asked[++count] = m => (clearTimeout(late), m.error) ? no(Error(method + ': ' + m.error.message)) : r(m.result); ws.send(JSON.stringify({ id: count, method, params })); });
const js = async expression => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(expression + '\n' + r.exceptionDetails.exception?.description); return r.result.value; };
const until = async e => { for (let i = 0; i < 200; i++) { if (await js(e)) return; await wait(50); } throw Error('Never came: ' + e); };
const size = (width, height, scale, theme) => Promise.all([cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }), cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })]);
const el = id => `document.getElementById('${id}')`, sleeve = title => `[...document.querySelectorAll('.sleeve')].find(b => b.dataset.tip.startsWith('${title}'))`;
const still = async name => {
  await js("document.activeElement?.blur()"); await wait(500);
  const { data } = await cdp('Page.captureScreenshot', { format: 'webp', quality: 88 });
  fs.writeFileSync(path.join(to, name + '.webp'), Buffer.from(data, 'base64')); console.log(name, Math.round(data.length * .75 / 1024), 'KB');
};
const close = () => js("document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))");
const press = (key, code) => cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key.length === 1 ? key : undefined, windowsVirtualKeyCode: code }).then(() => cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code }));
// The computer's own outputs are nobody's business.
const hideOutputs = () => js(`(() => { const list = [...document.querySelectorAll('.device')], other = ['USB DAC', 'Headphones', 'Loudspeakers', 'Screen']; let i = 1;
  for (const d of list) if (d.textContent !== 'System default') d.textContent = d.ariaPressed === 'true' || d.ariaChecked === 'true' ? other[0] : other[i++] ?? (d.remove(), ''); ${el('eq-device')}.textContent = 'For USB DAC'; })()`);

// ---- The clip: an animated WebP, for GitHub shows no videos from a repository. After the first frame
// each one holds only what changed. The web view compares and packs them; we put them in one file.

const chunk = (name, body) => { const h = Buffer.alloc(8); h.write(name, 0); h.writeUInt32LE(body.length, 4); return Buffer.concat([h, body, Buffer.alloc(body.length % 2)]); };
const film = async (name, width, rate, quality, scenes) => {
  const shots = []; let cut = false, lost = 0;
  onFrame = p => { const now = p.metadata.timestamp; if (cut) lost = now - (shots.at(-1)?.[0] ?? now); else shots.push([now - lost, p.data]); cdp('Page.screencastFrameAck', { sessionId: p.sessionId }); };
  await cdp('Page.startScreencast', { format: 'jpeg', quality: 95, everyNthFrame: 1 });
  await scenes(on => { cut = on; }); await cdp('Page.stopScreencast'); onFrame = null;
  const start = shots[0][0], end = shots.at(-1)[0], picked = [];
  for (let t = start; t <= end; t += 1 / rate) picked.push(shots.findLast(s => s[0] <= t)[1]);
  console.log(shots.length, 'frames came in', (end - start).toFixed(1), 's; using', picked.length);
  await js(`window.pack = (() => { const a = new OffscreenCanvas(1, 1), g = a.getContext('2d', { willReadFrequently: true }); let old = null, W = 0, H = 0;
    return async data => { const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))]));
      if (!old) { W = a.width = ${width}; H = a.height = Math.round(image.height * W / image.width / 2) * 2; }
      g.drawImage(image, 0, 0, W, H); const now = g.getImageData(0, 0, W, H); let x0 = 0, y0 = 0, x1 = W, y1 = H;
      if (old) { x0 = W; y0 = H; x1 = y1 = -1; for (let i = 0; i < now.data.length; i += 4) if (Math.abs(now.data[i] - old.data[i]) + Math.abs(now.data[i + 1] - old.data[i + 1]) + Math.abs(now.data[i + 2] - old.data[i + 2]) > 18) { const p = i / 4, x = p % W, y = (p - x) / W; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        if (x1 < 0) return null; x0 -= x0 % 2; y0 -= y0 % 2; x1++; y1++; }
      old = now; const part = new OffscreenCanvas(x1 - x0, y1 - y0); part.getContext('2d').drawImage(a, -x0, -y0);
      const b = new Uint8Array(await (await part.convertToBlob({ type: 'image/webp', quality: ${quality} })).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768));
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, W, H, data: btoa(s) }; }; })(), 0`);
  const frames = []; let whole;
  for (const [i, data] of picked.entries()) {
    const f = picked[i - 1] === data ? null : await js(`pack('${data}')`);
    if (f) { whole ??= f; frames.push({ ...f, ms: 0 }); }
    frames.at(-1).ms += 1000 / rate;
  }
  const u24 = (b, v, at) => b.writeUIntLE(v, at, 3), size = Buffer.alloc(10); size[0] = 2; u24(size, whole.W - 1, 4); u24(size, whole.H - 1, 7);
  const body = [Buffer.from('WEBP'), chunk('VP8X', size), chunk('ANIM', Buffer.from([0, 0, 0, 255, 0, 0]))];
  for (const f of frames) {
    const h = Buffer.alloc(16); u24(h, f.x / 2, 0); u24(h, f.y / 2, 3); u24(h, f.w - 1, 6); u24(h, f.h - 1, 9); u24(h, Math.round(f.ms), 12); h[15] = 2; // no blending
    const file = Buffer.from(f.data, 'base64'); let at = 12; while (!/^VP8[ L]$/.test(file.toString('latin1', at, at + 4))) at += 8 + file.readUInt32LE(at + 4) + file.readUInt32LE(at + 4) % 2;
    body.push(chunk('ANMF', Buffer.concat([h, file.subarray(at, at + 8 + file.readUInt32LE(at + 4) + file.readUInt32LE(at + 4) % 2)])));
  }
  const all = chunk('RIFF', Buffer.concat(body)); fs.writeFileSync(path.join(to, name + '.webp'), all); console.log(name, frames.length, 'frames', Math.round(all.length / 1024), 'KB');
};
// A pointer to follow, since the real one is not in the picture.
let at = [560, 420];
const glide = async (e, ms = 550) => {
  const [x, y] = Array.isArray(e) ? e : await js(`(() => { const r = ${e}.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`), from = at, begin = Date.now();
  for (let k = 0; k < 1;) { k = Math.min(1, (Date.now() - begin) / ms); const s = k * k * (3 - 2 * k); at = [from[0] + (x - from[0]) * s, from[1] + (y - from[1]) * s]; await js(`${el('pointer')}.style.translate = '${at[0]}px ${at[1]}px'`); await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0], y: at[1] }); await wait(8); }
};
const click = async () => { for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 }); };
const clip = async () => {
  await size(1120, 760, 1, 'dark');
  await js(`(() => { const p = document.createElement('div'); p.id = 'pointer'; p.innerHTML = '<svg width="22" height="28" viewBox="0 0 22 28"><path d="M2 2v20l5-5 4 9 4-2-4-8h7z" fill="#fff" stroke="#000" stroke-width="1.5"/></svg>';
    p.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;pointer-events:none;translate:560px 420px'; document.body.append(p); })()`);
  await film('tour', 1120, 20, .8, async cut => {
    await wait(700); await glide(sleeve('Night Bus Atlas')); await click(); await until("document.querySelectorAll('#tracks .track').length === 7"); await wait(500);
    await glide(el('play-album')); await click(); await wait(1000); await glide(el('now-title')); await click(); await wait(900);
    await glide(el('playing-cover')); await click(); await wait(300); await glide([630, 420]); await js('document.activeElement?.blur()'); await wait(3300);
    // Horizon fills its record in the time that is cut out here.
    cut(true); await press(',', 188); await js('document.activeElement?.blur()'); await wait(22000); cut(false);
    await wait(1500);
    // What the F key does, without taking the real screen.
    await js(`document.startViewTransition(() => ${el('app')}.classList.add('fill', 'full', 'awake')), 0`); await wait(1500);
    await js(`${el('app')}.classList.remove('awake'), ${el('pointer')}.remove()`); await wait(3800);
  });
  await size(1120, 630, 2, 'dark'); await wait(2500); await still('horizon');
};

fs.mkdirSync(to, { recursive: true });
let fail = 0;
try {
  await cdp('Runtime.enable'); await cdp('Page.enable'); await size(1120, 760, 2, 'dark');
  await until("!!window.__TAURI__ && document.getElementById('count')?.textContent === '24 albums'"); await wait(1500);
  const chosen = await js(`window.__TAURI__.core.invoke('outputs').then(o => o.devices.find(d => d.name.includes(${JSON.stringify(output)}))?.id)`);
  if (!chosen) throw Error('No output is called ' + output);
  await js(`${el('signal')}.click()`); await wait(300);
  await js(`[...document.querySelectorAll('.device')].find(b => b.textContent.includes(${JSON.stringify(output)})).click()`); await wait(800);
  await js("document.querySelector('#mode [data-pure=true]').click()"); await until("document.querySelector('#mode [data-pure=true]').ariaPressed === 'true'"); await close(); await wait(600); // until the names of the outputs are gone
  if (only === 'clip') { await clip(); throw 0; }
  await js(sleeve('Paper Harbour') + '.click()'); await until("document.querySelectorAll('#tracks .track').length === 7");
  await js(`${el('play-album')}.click()`); await until(`${el('signal-text')}.textContent.startsWith('Bit-perfect')`);
  await js("window.__TAURI__.core.invoke('seek', { seconds: 46 })"); await wait(900);

  if (only !== 'clip') {
    await js(`${el('back')}.click()`); await wait(700); await still('library-dark');
    await size(1120, 760, 2, 'light'); await wait(400); await still('library-light'); await size(1120, 760, 2, 'dark');
    await js(`${el('signal')}.click()`); await wait(500); await hideOutputs(); await still('sound');
    await js(`${el('eq-open')}.click()`); await wait(300); await js(`${el('eq-search')}.focus()`); await cdp('Input.insertText', { text: 'hd 650' });
    await until(`${el('eq-found')}.querySelectorAll('button').length > 0`); await js(`${el('eq-found')}.querySelector('button').click()`); await wait(700); await hideOutputs(); await still('equalizer');
    await js(`${el('eq-on')}.click()`); await close(); await wait(300);
    await js(`${el('now')}.click()`); await wait(1200); await still('playing');
    await press('v', 86); await wait(9000); await still('magnet');
  }
} catch (e) { if (e) { fail = 1; console.error(e); } }

app.kill(); library.kill(); await wait(800);
fs.rmSync(work, { recursive: true, force: true });
process.exit(fail);
