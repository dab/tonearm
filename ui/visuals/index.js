// The visualizers. To add one, write a file like the others here and put it on this list.
// It gets a kit of WebGL2 helpers once and returns a function that draws a frame:
//   f.bands (64 notes, low to high), f.wave (512 points), f.bass, f.mid, f.treble, f.level, f.beat: how it sounds now
//   f.loud: 1 in the loudest part of the song, half of it where it sounds half as loud
//   f.energy: 0 for calm music, 1 for the most lively, .5 in between; f.pace: how fast to move for it
//   f.colours: three colours of the cover, stronger for lively music; f.time, f.dt: seconds; f.width, f.height: pixels
//   f.reading, f.place: which reading of a song this is, and the seconds in it; f.loudest: decibels of its loudest part
//   f.step: seconds as they are, f.still: move as little as possible; set f.busy to be drawn on while the music rests
//   f.wide: how wide the room is that photos may use, if it is not all of the picture; f.glide: seconds to get there
//   f.fit: multiply x and y by it, and a circle stays a circle on any screen
import { follow } from './sound.js';
import { kit } from './gl.js';

export const visuals = [
  { id: 'magnet', name: 'Magnet', load: () => import('./magnet.js') },
  { id: 'flow', name: 'Flow', load: () => import('./flow.js') },
  { id: 'lathe', name: 'Lathe', load: () => import('./lathe.js') },
  { id: 'horizon', name: 'Horizon', load: () => import('./horizon.js') },
  { id: 'classic', name: 'Classic', load: async () => ({ default: (await import('./phosphor.js')).classic }) },
  { id: 'silk', name: 'Silk', load: async () => ({ default: (await import('./phosphor.js')).silk }) },
  { id: 'mirror', name: 'Mirror', load: async () => ({ default: (await import('./phosphor.js')).mirror }) },
  // This one needs a folder of the listener's photos.
  { id: 'drift', name: 'Drift', load: () => import('./drift.js'), photos: true },
];

/** Draws on this canvas. `ask` brings samples, `more` photos and what a song will do; `calm` tells whether to move less. */
export const stage = (canvas, ask, more, calm, broken) => {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const sound = follow(ask), f = { time: 0, dt: 0, width: 0, height: 0, cover: [[.6, .3, .2], [.8, .4, .3], [.9, .7, .6]], frames: 0 };
  let tools = null, draw = null, wanted = null, before = 0, timer = 0, late = 0, share = 1, photos = false, settled = 0;
  const step = now => {
    timer = requestAnimationFrame(step);
    // More than two pixels per point cannot be seen, only paid for.
    // A whole screen gets as many as a 1440p one, for photos as many as a 4K one, and fewer when the computer cannot keep up.
    const wide = canvas.clientWidth, high = canvas.clientHeight;
    if (!wide || !draw) return;
    const scale = Math.min(devicePixelRatio, 2, Math.sqrt((photos ? 8.4e6 : 3.7e6) / (wide * high))) * share, w = Math.round(wide * scale), h = Math.round(high * scale);
    const fresh = canvas.width !== w || canvas.height !== h; // a new size starts out black
    if (fresh) { canvas.width = w; canvas.height = h; settled = now + 1500; } // the change itself takes a few frames
    const dt = Math.min(.05, Math.max(.001, (now - before) / 1000));
    late = Math.max(0, late + (now > settled && now - before > 24 && now - before < 200 ? 1 : -.5));
    if (late > 40 && share > .5) { share *= .8; late = 0; }
    before = now;
    sound.frame(now, dt, f);
    if (f.quiet > 4 && !fresh && !f.busy) return; // paused: the picture has come to rest
    const slow = calm() ? .4 : 1;
    // The picture stays a little calmer than the music, so it goes with it and does not pull at the eye.
    f.pace = .6 + .8 * f.energy; f.colours = f.cover.map(c => strengthen(c, .6 + .8 * f.energy));
    f.step = dt; f.still = slow < 1; f.busy = false;
    f.dt = dt * slow; f.time += f.dt * f.pace; f.width = w; f.height = h; f.fit = [Math.min(1, h / w), Math.min(1, w / h)]; f.frames++;
    if (slow < 1) f.beat = 0;
    draw(f);
  };
  const stop = () => { cancelAnimationFrame(timer); timer = 0; };
  canvas.addEventListener('webglcontextlost', () => { stop(); wanted = tools = draw = null; broken(); });
  return {
    facts: f,
    /** The room the picture should use, as width by height, and how many seconds it may take to get there; without `wide` all of it. */
    room(wide, seconds) { f.wide = wide; f.glide = seconds; },
    /** Waits until all that was drawn is really there. */
    done() { gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); },
    async show(id, afresh) {
      if (!timer) { before = performance.now(); timer = requestAnimationFrame(step); }
      if (wanted === id && !afresh) return;
      wanted = id;
      const look = visuals.find(v => v.id === id), make = (await look.load()).default;
      if (wanted !== id) return;
      tools?.close();
      draw = null; photos = !!look.photos; share = 1;
      draw = make(tools = kit(gl), more);
    },
    stop,
  };
};

// ---- Colours

const lin = v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
export const toLab = ([r, g, b]) => {
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b), m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b), s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
  return [.2104542553 * l + .793617785 * m - .0040720468 * s, 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, .0259040371 * l + .7827717662 * m - .808675766 * s];
};
const toRgb = ([L, a, b]) => {
  const l = (L + .3963377774 * a + .2158037573 * b) ** 3, m = (L - .1055613458 * a - .0638541728 * b) ** 3, s = (L - .0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + .2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s, -.0041960863 * l - .7034186147 * m + 1.707614701 * s].map(v => Math.max(0, v));
};
// The same hue and lightness with more or less colour in it.
const strengthen = (rgb, by) => { const [L, a, b] = toLab(rgb); return toRgb([L, a * by, b * by]); };
/** Three colours from a cover: its own hues, made light enough to glow in the dark. */
export const coloursOf = image => {
  const n = 24, c = Object.assign(document.createElement('canvas'), { width: n, height: n }).getContext('2d', { willReadFrequently: true });
  c.drawImage(image, 0, 0, n, n);
  const d = c.getImageData(0, 0, n, n).data, dots = [];
  for (let i = 0; i < d.length; i += 4) { const lab = toLab([d[i], d[i + 1], d[i + 2]].map(v => lin(v / 255))); dots.push([...lab, .01 + Math.hypot(lab[1], lab[2]) * (lab[0] > .12 ? 1 : .2)]); }
  const far = (p, q) => (p[0] - q[0]) ** 2 * .3 + (p[1] - q[1]) ** 2 * 4 + (p[2] - q[2]) ** 2 * 4;
  // Three groups: start from the strongest colour, then from what is farthest from the others.
  let mids = [dots.reduce((a, b) => b[3] > a[3] ? b : a)];
  while (mids.length < 3) { const value = p => Math.min(...mids.map(m => far(p, m))) * p[3]; mids.push(dots.reduce((a, b) => value(b) > value(a) ? b : a)); }
  for (let k = 0; k < 6; k++) {
    const sums = mids.map(() => [0, 0, 0, 1e-6]);
    for (const p of dots) { const s = sums[mids.reduce((a, m, i) => far(p, m) < far(p, mids[a]) ? i : a, 0)]; for (const i of [0, 1, 2]) s[i] += p[i] * p[3]; s[3] += p[3]; }
    mids = sums.map((s, i) => s[3] < 1e-5 ? mids[i] : [s[0] / s[3], s[1] / s[3], s[2] / s[3]]);
  }
  mids.sort((a, b) => a[0] - b[0]);
  return mids.map(([, a, b], i) => { const has = Math.hypot(a, b), want = has < .02 ? has : Math.min(.17, Math.max(.09, has)); return toRgb([[.62, .72, .84][i], a / (has || 1) * want, b / (has || 1) * want]); });
};
