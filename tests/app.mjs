// Starts a debug build of Tonearm with an invented library and steers its page like a listener.
// Every scene gets a server, a folder and a web view of its own, so it leaves nothing behind
// and nothing of yours is touched. A step that fails ends its scene and leaves a picture in target/tests.
import { execFileSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

export const root = path.join(import.meta.dirname, '..');
export const wait = ms => new Promise(r => setTimeout(r, ms));

// What functions that run in the page can use, besides what they are given.
const inPage = `
  const $ = id => document.getElementById(id), one = s => document.querySelector(s), all = s => [...document.querySelectorAll(s)];
  const invoke = window.__TAURI__?.core.invoke, status = () => invoke('status');
  const sleeve = title => all('.sleeve').find(b => b.dataset.tip.startsWith(title)), songs = () => all('#tracks .track').length;
  // The queue in short: "1 2* 3" is Part 1 to 3, with Part 2 playing.
  const queue = () => all('#queue-list .track').map(b => b.querySelector('span:not(.cover)').firstChild.data.slice(5) + (b.ariaCurrent === 'true' ? '*' : '')).join(' ');
  const set = (id, value) => { $(id).value = value; for (const e of ['input', 'change']) $(id).dispatchEvent(new Event(e, { bubbles: true })); };
`;
/** What Windows says about the window of this app; with '-close' it asks it to close. */
export const windows = (app, ...more) => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(import.meta.dirname, 'window.ps1'), String(app.program.pid), ...more]).toString();
const running = new Set(); process.once('exit', () => { for (const a of running) { a.program?.kill(); a.server?.kill(); } });
const keys = { ' ': ['Space', 32], Enter: ['Enter', 13], Escape: ['Escape', 27], Delete: ['Delete', 46], ArrowLeft: ['ArrowLeft', 37], ArrowUp: ['ArrowUp', 38], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40], F11: ['F11', 122], '.': ['Period', 190], ',': ['Comma', 188], '/': ['Slash', 191] };

// Windows' web view sometimes ends by itself in the first seconds. Tonearm then makes its window anew,
// which crash.test.mjs checks; the other scenes are played again.
class ViewLost extends Error { message = 'The web view ended by itself, or never started'; }

export class App {
  errors = [];
  #asked = {};
  #count = 0;

  constructor({ music = false, long = false, server = true } = {}) {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tonearm-test-'));
    this.music = music; this.long = long; this.wanted = server;
    running.add(this);
  }

  async start() {
    if (this.wanted) {
      this.server = spawn(process.execPath, [path.join(root, 'tools/test-server.mjs'), '0'], { env: { ...process.env, [this.music ? 'MUSIC' : 'SILENT']: '1', ...(this.long && { LONG: '1' }) }, stdio: ['ignore', 'pipe', 'inherit'] });
      this.address = await new Promise(r => this.server.stdout.once('data', d => r(String(d).trim())));
    } else this.address = 'http://127.0.0.1:1';
    await this.launch();
  }

  async launch() {
    fs.rmSync(this.#portFile, { force: true });
    this.program = spawn(path.join(root, 'target/debug/tonearm.exe'), { stdio: 'ignore', env: { ...process.env, TONEARM_TEST_DIR: this.dir, TONEARM_TEST_SERVER: this.address, WEBVIEW2_USER_DATA_FOLDER: this.dir,
      // A window behind another one is drawn as well, or the tests would depend on what else is on the screen.
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0 --disable-features=CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding' } });
    await this.connect();
    await this.size(1120, 760, 'dark');
  }

  get #portFile() { return path.join(this.dir, 'EBWebView/DevToolsActivePort'); }

  /** Finds the page; again after a web view has crashed. */
  async connect() {
    this.#leave();
    for (const end = Date.now() + 20000; ;) {
      try {
        const port = fs.readFileSync(this.#portFile, 'utf8').split('\n')[0], list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
        const ws = new WebSocket(list.find(x => x.type === 'page' && /tauri/.test(x.url)).webSocketDebuggerUrl);
        await new Promise((r, no) => { ws.onopen = r; ws.onerror = () => no(Error('closed')); });
        ws.onmessage = m => {
          m = JSON.parse(m.data);
          if (m.id) return this.#asked[m.id]?.(m);
          if (m.method === 'Runtime.exceptionThrown') this.errors.push(m.params.exceptionDetails.exception?.description);
          if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') this.errors.push(`${m.params.entry.text} ${m.params.entry.url}`);
        };
        ws.onclose = () => { this.lost = true; for (const no of Object.values(this.#asked)) no(null); };
        this.ws = ws; this.lost = false;
        await this.cdp('Runtime.enable', {}, 3000); await this.cdp('Log.enable');
        if (await this.js(() => !!invoke && document.readyState === 'complete' && !!$('count'))) return;
      } catch { /* not there yet */ }
      if (Date.now() > end) throw new ViewLost();
      await wait(100);
    }
  }

  #leave() { if (this.ws) { this.ws.onclose = null; this.ws.close(); } }

  cdp(method, params = {}, patience = 10000) {
    if (this.lost) throw new ViewLost();
    const id = ++this.#count;
    return new Promise((r, no) => {
      const late = setTimeout(() => no(Error(`No answer to ${method} ${(params.expression ?? '').slice(inPage.length, inPage.length + 200)}`)), patience);
      this.#asked[id] = m => { clearTimeout(late); delete this.#asked[id]; !m ? no(new ViewLost()) : m.error ? no(Error(`${method}: ${m.error.message}`)) : r(m.result); };
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Runs a function in the page. It sees only `inPage` and its arguments. */
  async js(f, ...args) {
    const r = await this.cdp('Runtime.evaluate', { expression: `(async () => { ${inPage} return await (${f})(...${JSON.stringify(args)}); })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw Error(`${r.exceptionDetails.exception?.description}\nin ${f}`);
    return r.result.value;
  }

  /** Waits until something is true in the page. */
  async until(what, f, ...args) {
    for (const end = Date.now() + 9000; Date.now() < end; await wait(40)) { const v = await this.js(f, ...args); if (v) return v; }
    throw Error(`Never happened: ${what}. ${await this.#state()}`);
  }

  /** Something that is true now. */
  async is(what, f, ...args) {
    const v = typeof f === 'function' ? await this.js(f, ...args) : f;
    if (!v) assert.fail(`Not so: ${what}. ${await this.#state()}`);
    return v;
  }

  #state() { return this.js(() => `[queue: ${queue()}; label: ${$('signal-text').textContent}; notice: ${$('notice').hidden ? '' : $('notice-text').textContent}]`).catch(() => ''); }

  invoke(name, args) { return this.js((n, a) => invoke(n, a), name, args); }

  async size(width, height, theme) {
    await this.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await this.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
  }

  /** The window as it is on the screen, not a pretended size. */
  realSize() { return this.cdp('Emulation.clearDeviceMetricsOverride'); }

  picture() { return this.cdp('Page.captureScreenshot', { format: 'png' }).then(r => r.data); }

  // ---- Mouse and keys

  mouse(type, x, y, more = {}) { return this.cdp('Input.dispatchMouseEvent', { type: 'mouse' + type, x, y, ...more }); }

  async clickAt(x, y, button = 'left', clickCount = 1) {
    await this.mouse('Pressed', x, y, { button, buttons: button === 'left' ? 1 : 2, clickCount }); await this.mouse('Released', x, y, { button, clickCount });
  }

  box(selector, nth = 0) { return this.js((s, n) => { const r = all(s)[n].getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, midX: r.x + r.width / 2, midY: r.y + r.height / 2 }; }, selector, nth); }

  /** Clicks with the mouse, as soon as nothing covers the place. */
  async click(selector, nth = 0, button = 'left') {
    const [x, y] = await this.until(`${selector} can be clicked`, (s, n) => {
      const e = all(s)[n]; if (!e?.checkVisibility()) return false;
      e.scrollIntoView({ block: 'nearest' });
      const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      return e.contains(document.elementFromPoint(x, y)) && [x, y];
    }, selector, nth);
    await this.clickAt(x, y, button);
  }

  async key(key) {
    const [code, windowsVirtualKeyCode] = keys[key] ?? ['Key' + key.toUpperCase(), key.toUpperCase().charCodeAt(0)], text = key === 'Enter' ? '\r' : key.length === 1 ? key : undefined;
    await this.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text }); await this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
  }

  async type(id, text) { await this.js(i => { $(i).focus(); $(i).select(); }, id); await this.cdp('Input.insertText', { text }); }

  // ---- What nearly every scene does

  /** The output named on the command line, and never another one: somebody may be listening there. */
  async useOutput(pure = true) {
    const wanted = process.env.TONEARM_TEST_OUTPUT, { devices } = await this.invoke('outputs');
    this.output = devices.find(d => wanted && d.name.includes(wanted));
    if (!this.output) throw Error(`No output is called "${wanted}". There are: ${devices.map(d => d.name).join(', ')}`);
    const press = async (what, find, ...args) => { await this.until(what + ' is there', `(...a) => !!(${find})(...a)`, ...args); await this.js(`(...a) => (${find})(...a).click()`, ...args); await this.until(what + ' is chosen', `(...a) => (${find})(...a).ariaPressed === 'true'`, ...args); };
    await press(wanted, name => all('#devices .device').find(b => b.textContent === name), this.output.name);
    await press(pure ? 'Pure' : 'Shared', p => one(`#mode [data-pure=${p}]`), pure);
  }

  ready() { return this.until('the library is there', () => $('count').textContent === '62 albums'); }

  async open(title) { await this.js(t => sleeve(t + ' –').click(), title); await this.until('the album opens', t => $('album-title').textContent === t && songs() === 5, title); }

  async play(title = 'Lantern') { await this.open(title); await this.js(() => $('play-album').click()); await this.playing(); }

  playing() { return this.until('it plays', async () => { const s = await status(); return s.playing && s.position > .1; }); }

  /** Opens or closes what is playing, and waits for the end of the movement. */
  async view(open) { if (await this.js(() => $('playing').hidden) === open) { await this.click(await this.js(() => $('now').disabled) ? '#queue-button' : '#now'); await this.settled(); } await this.is(open ? 'what is playing is open' : 'it is closed', o => $('playing').hidden !== o, open); }

  /** Waits until nothing moves that will end by itself. */
  async settled() { await wait(120); await this.until('all is still', () => !document.getAnimations().some(a => a.playState === 'running' && a.effect.getComputedTiming().endTime !== Infinity)); }

  /** What the listener would find after switching off the computer in the middle of a song. */
  async restart() { await this.#end(); await this.launch(); await this.ready(); }

  async #end() {
    const port = fs.readFileSync(this.#portFile, 'utf8').split('\n')[0];
    this.#leave(); if (this.program.exitCode === null) { const gone = new Promise(r => this.program.once('exit', r)); this.program.kill(); await gone; }
    // The web view ends a moment after its app and keeps the folder until then.
    for (let i = 0; i < 100 && await fetch(`http://127.0.0.1:${port}/json`).then(() => true, () => false); i++) await wait(50);
  }

  async close() {
    await this.#end().catch(() => {}); this.server?.kill(); running.delete(this);
    for (let i = 0; i < 50; i++) try { return fs.rmSync(this.dir, { recursive: true, force: true }); } catch { await wait(100); }
    console.log('Left behind:', this.dir);
  }
}

/** One test: the app is started, the scene is played and the page must not have had an error. */
export const scene = (name, run, options = {}) => test(name, async t => {
  for (let again = 2; ; again--) {
    try { return await play(name, run, options); } catch (e) { if (!(e instanceof ViewLost) || !again) throw e; t.diagnostic(`${name}: the web view ended by itself, so this was played again`); }
  }
});

const play = async (name, run, { ready = true, ...options }) => {
  const app = new App(options);
  try {
    await app.start();
    await app.useOutput();
    if (ready) await app.ready();
    await run(app);
    const errors = app.errors.filter(e => !/art\.localhost/.test(e)); // one album has no cover, on purpose
    assert.deepEqual(errors, [], 'The page had errors');
  } catch (e) {
    await wait(500); // the page goes a moment before its program
    if (app.program.exitCode !== null || app.program.signalCode !== null) throw Error(`Tonearm itself ended, with ${app.program.exitCode ?? app.program.signalCode}, after: ${e.message}`);
    if (app.lost || e instanceof ViewLost) throw new ViewLost();
    const file = path.join(root, 'target/tests', name.replace(/\W+/g, '-') + '.png');
    try { const png = await app.picture(); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, png, 'base64'); e.message += `\nPicture: ${file}`; } catch { /* no page to take one of */ }
    throw e;
  } finally { await app.close(); }
};
