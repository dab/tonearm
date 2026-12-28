// The wave of the music draws on a screen that glows on. Each frame the picture before it flows a little further
// and fades, and only at the end does a scale of colours turn brightness into colour, so that bands of colour
// travel along with the stream. Shape, stream and colours change one by one, on the start of a bar.
// In the spirit of the visualizers of the nineties. Classic has colours of its own; Silk and Mirror take those of
// the cover, one with light and shadow on it, the other folded like a kaleidoscope.
import { WAVE, BANDS } from './sound.js';
import { toLab } from './index.js';
import { mix, fading, moments } from './photos.js';

const SHAPES = 8, FLOWS = 10, STOPS = 8, DOTS = 7, TRAIL = 12, COPIES = 7;

// How light each step of a scale is: a plain glow, bands, a bright edge on dark, a hollow one.
const LIGHTS = [[0, .13, .27, .4, .53, .67, .82, .97], [0, .34, .13, .52, .2, .7, .42, .98], [0, .06, .16, .29, .44, .61, .82, .98], [0, .24, .48, .64, .46, .24, .66, 1]];
// Its own colours, each as three hues with how much colour there is.
const OWN = [[262, .24, 335, .26, 440, .17], [10, .22, 45, .2, 105, .18], [105, .19, 180, .15, 268, .22], [320, .26, 250, .2, 160, .18], [195, .14, 290, .25, 385, .22], [385, .22, 300, .25, 215, .14], [140, .22, 70, .17, -15, .24]];

const pick = n => Math.floor(Math.random() * n), other = (n, not) => (not + 1 + pick(n - 1)) % n;
const chance = () => Float32Array.from({ length: 4 }, () => Math.random());

const phosphor = ({ own = false, silk = false, mirror = false }) => ({ gl, keep, program, texture, target, fill, finish }, { outline, length }) => {
  const flow = program(null, `in vec2 uv; out vec4 o;
uniform sampler2D t; uniform float dt, time, left, less, w, was, now; uniform vec2 fit, before; uniform vec4 a, b;
vec2 turn(vec2 p, float x) { float c = cos(x), s = sin(x); return vec2(p.x * c - p.y * s, p.x * s + p.y * c); }
vec2 stream(float kind, vec2 p, vec4 q) {
  float r = length(p) + 1e-4, a = atan(p.y, p.x), way = q.x < .5 ? -1. : 1.; vec2 round = vec2(-p.y, p.x) * way;
  if (kind < .5) return p * .62 + round * (.1 + .6 * q.y);                                        // a tunnel
  if (kind < 1.5) return p * .36 + round * 1.1 * sin(r * (2.5 + 3. * q.y) + q.z * 6.28);           // whirls within whirls
  if (kind < 2.5) { float n = floor(3. + q.y * 5.); return p * (.32 + .5 * cos(n * a + way * r * 3.)) + round * .3; } // petals
  if (kind < 3.5) return -p * .42 + round * .5 / (.35 + r);                                        // a drain
  if (kind < 4.5) { vec2 d = turn(p, q.y * 3.14); return turn(vec2(d.x * .3, sign(d.y) * (.12 + abs(d.y) * .85)), -q.y * 3.14); } // two planes
  if (kind < 5.5) { float k = 2.2 + 2. * q.y; return vec2(sin(k * p.y + q.z * 6.), sin(k * p.x + q.w * 6.)) * .42 + p * .2; } // cells
  if (kind < 6.5) return p / r * .2 * sin(r * (8. + 5. * q.y)) + p * .42 + round * .35;             // rings; none so strong that light is caught in it
  if (kind < 7.5) { vec2 d = turn(p, q.y * 3.14 + time * .05); return turn(vec2(d.x * .75, -d.y * .45), -q.y * 3.14 - time * .05); } // a saddle
  if (kind < 8.5) { float s = 6.28318 / floor(4. + q.y * 5.), m = (floor(a / s) + .5) * s; return vec2(cos(m), sin(m)) * (.12 + .5 * r) + round * .12; } // facets
  vec2 c = vec2(.55 + .3 * q.y, 0), u = p - c, v = p + c;                                         // two whirls
  return (vec2(-u.y, u.x) / (dot(u, u) + .12) - vec2(-v.y, v.x) / (dot(v, v) + .12)) * .26 * way + p * .2;
}
void main() {
  vec2 p = (uv * 2. - 1.) / fit, v = mix(stream(was, p, a), stream(now, p, b), w), q = (p - v * dt) * before * .5 + .5;
  float inside = step(0., q.x) * step(q.x, 1.) * step(0., q.y) * step(q.y, 1.);
  o = vec4(max(texture(t, q).r * left - less, 0.) * inside, 0, 0, 1);
}`);
  const line = program(`#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D wave, notes; uniform float width, time, loud, kick, soft, w, was, now; uniform vec2 fit; uniform vec4 a, b;
out float side, bright;
const float P = 6.28318;
float height(float u) { float y = 0.; for (int k = -3; k <= 3; k++) y += texture(wave, vec2(clamp(u + float(k) * soft, 0., 1.), .5)).r / 7.; return y; }
float closed(float u) { return mix(height(u), height(0.), smoothstep(.92, 1., u)); } // the ends meet
vec2 turn(vec2 p, float x) { float c = cos(x), s = sin(x); return vec2(p.x * c - p.y * s, p.x * s + p.y * c); }
float copies(float kind, vec4 q) { return kind == 4. ? floor(3. + q.y * 5.) : kind == 6. ? floor(1. + q.y * 3.) : kind == 7. ? 2. : kind == 2. ? floor(1. + q.y * 3.) : 1.; }
vec2 shape(float kind, float u, vec4 q) {
  float tall = .05 + .3 * loud, big = 1. + .36 * kick, spin = time * (q.w - .5) * .7; vec2 p;
  if (kind == 0.) p = vec2(cos(P * u), sin(P * u)) * (.34 * big + tall * closed(u));                      // a ring
  else if (kind == 1.) { p = vec2((u * 2. - 1.) * 1.7, tall * 1.7 * big * height(u) * sin(3.1416 * u)); spin = spin * .5 + q.z * 3.; } // a line
  else if (kind == 2.) { float o = sin(3.1416 * u); p = vec2(height(u * .85), height(u * .85 + .06 + .09 * q.z)) * tall * 1.9 * big * o + vec2(.12 * step(1.5, copies(2., q)), 0); } // the wave against itself
  else if (kind == 3.) { float n = 1. + floor(q.y * 3.), r = (.06 + .8 * u) * big; p = vec2(cos(P * u * n), sin(P * u * n)) * (r + tall * .6 * height(u) * u); } // a spiral
  else if (kind == 4.) p = vec2((.1 + .7 * u) * big, tall * height(u) * sin(3.1416 * u));                 // rays
  else if (kind == 5.) { float m = 1. + floor(q.y * 3.), n = m + 1.; p = vec2(sin(P * u * m + time * .3), sin(P * u * n + time * .19)) * .62 * (1. + tall * closed(u)) * big; } // a knot
  else if (kind == 6.) { float n = texture(notes, vec2(abs(u * 2. - 1.), .5)).r; p = vec2(cos(P * u), sin(P * u)) * (.2 * big + .55 * n * (.3 + .7 * loud)); } // the notes, round
  else p = vec2((u * 2. - 1.) * .9, (.4 + .1 * q.y) * big + tall * height(u));                          // two lines
  return turn(p, spin + (kind == 1. ? 0. : q.x * P));
}
vec2 at(float i) {
  float u = clamp(i / ${WAVE}., 0., 1.), k = float(gl_InstanceID), m = copies(was, a), n = copies(now, b);
  return mix(turn(shape(was, u, a), P * mod(k, m) / m), turn(shape(now, u, b), P * mod(k, n) / n), w);
}
void main() {
  float i = float(gl_VertexID / 2); side = float(gl_VertexID & 1) * 2. - 1.;
  vec2 p = at(i), d = normalize(at(i + 1.) - at(i - 1.) + 1e-6);
  gl_Position = vec4((p + vec2(-d.y, d.x) * side * width) * fit, 0, 1);
  bright = .82 + .18 * sin(i / ${WAVE}. * P * 2. + time * .7);
}`, 'in float side, bright; out vec4 o; uniform float pen; void main() { o = vec4(pen * bright * smoothstep(1., .35, abs(side)), 0, 0, 1); }');
  const spark = program(`#version 300 es
precision highp float;
uniform vec4 dots[${DOTS * TRAIL}]; uniform vec2 fit; uniform float pixels; out float bright;
void main() { vec4 d = dots[gl_VertexID]; gl_Position = vec4(d.xy * fit, 0, 1); gl_PointSize = max(1., d.z * pixels); bright = d.w; }`,
  'in float bright; out vec4 o; void main() { o = vec4(bright * smoothstep(1., .5, length(gl_PointCoord * 2. - 1.)), 0, 0, 1); }');
  const paint = program(null, `in vec2 uv; out vec4 o;
uniform sampler2D t; uniform vec3 scale[${STOPS}]; uniform vec2 fit, pixel; uniform float time, run, silk, mirror, sides, before, w;
vec3 colour(float x) {
  x = clamp(x, 0., 1.); x += run * x * (1. - x) * sin(12.6 * x - time * 1.1);
  float s = clamp(x, 0., .9999) * ${STOPS - 1}.; int i = int(s); vec3 c = mix(scale[i], scale[i + 1], smoothstep(0., 1., s - float(i)));
  vec3 m = c.x + vec3(dot(c.yz, vec2(.3963377774, .2158037573)), dot(c.yz, vec2(-.1055613458, -.0638541728)), dot(c.yz, vec2(-.0894841775, -1.291485548))); m *= m * m;
  return clamp(vec3(4.0767416621 * m.x - 3.3077115913 * m.y + .2309699292 * m.z, -1.2684380046 * m.x + 2.6097574011 * m.y - .3413193965 * m.z, -.0041960863 * m.x - .7034186147 * m.y + 1.707614701 * m.z), 0., .97);
}
vec2 fold(vec2 p, float n) {
  float s = 6.28318 / n, a = atan(p.y, p.x) + time * .04; a = abs(mod(a, s) - s * .5);
  return vec2(cos(a), sin(a)) * length(p) * .84;
}
float height(vec2 q) { return texture(t, q * fit * .5 + .5).r; }
void main() {
  vec2 p = (uv * 2. - 1.) / fit; float x;
  if (mirror > .5) x = mix(height(fold(p, before)), height(fold(p, sides)), w); else x = height(p);
  vec3 c = colour(x);
  if (silk > .5) { // the brightness taken as a height, with a light from above
    vec2 e = pixel * 1.6 * 2. / fit; float l = height(p - vec2(e.x, 0)), r = height(p + vec2(e.x, 0)), d = height(p - vec2(0, e.y)), u = height(p + vec2(0, e.y));
    vec3 n = normalize(vec3((l - r) * 9., (d - u) * 9., 1.)), h = normalize(vec3(-.35, .6, 1.2));
    float seen = smoothstep(.01, .2, x);
    c = c * (.45 + .7 * max(0., dot(n, normalize(vec3(-.4, .7, .8))))) + seen * .4 * pow(max(0., dot(n, h)), 40.) * (.25 + c);
  }
  o = vec4(-log(1. - min(c, .97)), 1); // the last step turns this back
}`);

  const wave = texture(WAVE, 1, [gl.R16F, gl.RED, gl.FLOAT]), notes = texture(BANDS, 1, [gl.R16F, gl.RED, gl.FLOAT]);
  const none = keep('VertexArray', gl.createVertexArray()), picture = target();
  let [old, next] = [target(), target()], before = null;

  // Shape, stream and colours, each on its way from one to the next.
  const part = (n, seconds) => ({ n, seconds, was: pick(n), now: 0, a: chance(), b: chance(), x: 1 });
  const shapes = part(SHAPES, .5), flows = part(FLOWS, 1.1), scales = part(1e6, .9);
  shapes.now = other(SHAPES, shapes.was); flows.now = other(FLOWS, flows.was);
  const fresh = p => { p.was = p.now; p.a = p.b; p.now = other(p.n, p.was); p.b = chance(); p.x = 0; };
  // It starts at once and comes to rest slowly, so the eye finds the change on the beat.
  const share = p => 1 - (1 - Math.min(1, p.x)) ** 2.5;

  const steps = (q, colours) => {
    const light = LIGHTS[Math.floor(q[0] * LIGHTS.length)], three = own
      ? (h => [0, 2, 4].map(i => [h[i], h[i + 1]]))(OWN[Math.floor(q[1] * OWN.length)])
      : colours.map(c => toLab(c).slice(1).map(v => v * 1.15));
    if (q[2] < .5) three.reverse();
    if (!own && q[3] < .5) three.push(three.shift());
    return light.map((l, i) => {
      const at = Math.min(1, Math.max(0, i - 1) / (STOPS - 3)) * 2, k = Math.min(1, Math.floor(at)), f = at - k, full = Math.min(1, l * 3.2) * (l > .9 ? .35 : l > .78 ? .8 : 1);
      const [u, v] = [0, 1].map(n => mix(three[k][n], three[k + 1][n], f));
      return own ? [l, Math.cos(u / 57.2958) * v * full, Math.sin(u / 57.2958) * v * full] : [l, u * full, v * full]; // its own go through the hues between
    });
  };
  const song = moments(outline, { rest: energy => mix(6, 3, energy), floor: 2, length });
  let kick = 0, beat = 0, turn = 0, sides = [6, 6], dots = [], bars = 0;
  const list = new Float32Array(DOTS * TRAIL * 4);

  const change = all => {
    if (all) { fresh(shapes); fresh(flows); fresh(scales); } else { fresh([shapes, flows, scales][turn % 3]); if (turn % 2) fresh([flows, scales, shapes][turn % 3]); turn++; }
    sides = [sides[1], scales.x ? sides[1] : [4, 6, 8, 10][pick(4)]]; // the folds change with the colours
  };
  return f => {
    const { stroke, change: at } = song.frame(f);
    // Where the beats are not known yet, the low notes tell.
    const hit = stroke ? .55 + .45 * stroke.strength : f.beat > beat + .3 ? .8 : 0;
    beat = f.beat;
    if (at) change(at.what !== 'step');
    kick = fading(kick, f, .17);
    if (hit) {
      kick = Math.max(kick, hit * (f.still ? .25 : 1) * Math.min(1, .35 + .75 * f.loud));
      if (f.loud > .3 && f.energy > .25 && !f.still && (!stroke || stroke.first && bars++ % 2 === 0)) { const n = 5 + pick(3), from = Math.random() * 6.283, r = .15 + Math.random() * .2; dots = Array.from({ length: n }, (_, i) => ({ a: from + i / n * 6.283, r, out: 1.5, x: 0 })); }
    }
    for (const p of [shapes, flows, scales]) p.x += f.step / p.seconds;

    for (const [t, n, v] of [[wave, WAVE, f.wave], [notes, BANDS, f.bands]]) { gl.bindTexture(gl.TEXTURE_2D, t); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, 1, gl.RED, gl.FLOAT, v); }
    // The picture before may be of another size, on the way to the whole screen; it goes on in the new one.
    if (!old.texture) old.size(f.width, f.height);
    next.size(f.width, f.height).into();
    const life = mix(4.2, 2.6, f.energy);
    flow({ t: old.texture, fit: f.fit, before: before ?? f.fit, time: f.time, dt: f.dt * f.pace * (.5 + .75 * f.bass * f.loud + 2.4 * kick), left: Math.exp(-f.dt / life), less: f.dt * .1, w: share(flows), was: flows.was, now: flows.now, a: flows.a, b: flows.b }); fill();
    // The brightest wins, so lines that cross stay lines.
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.blendEquation(gl.MAX);
    const pen = f.playing ? Math.min(1, (.4 + .28 * Math.min(1, f.loud) + .45 * kick) * Math.min(1, f.loud * 6)) : 0;
    if (pen > .01) {
      line({ wave, notes, fit: f.fit, width: .006 + .006 * kick, time: f.time, loud: Math.min(1, f.loud), kick, soft: .0025 + .008 * (1 - f.energy), w: share(shapes), was: shapes.was, now: shapes.now, a: shapes.a, b: shapes.b, pen });
      gl.bindVertexArray(none); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (WAVE + 1) * 2, COPIES);
      list.fill(0);
      dots = dots.filter(d => (d.x += f.dt / 1.1) < 1);
      // Several on the way since the last frame and a little before it, so that a fast one leaves a line and not beads.
      dots.forEach((d, i) => {
        const { a, r } = d;
        d.r += d.out * f.dt; d.out *= Math.exp(-f.dt * 1.6); d.a += f.dt * .9;
        for (let k = 1; k <= TRAIL; k++) { const x = 1.6 * k / TRAIL - .6, at = mix(a, d.a, x), far = mix(r, d.r, x); list.set([Math.cos(at) * far, Math.sin(at) * far, .022 * (1 - d.x) ** .5, .9 - d.x * .5], (i * TRAIL + k - 1) * 4); }
      });
      if (dots.length) { spark({ dots: list, fit: f.fit, pixels: Math.min(f.width, f.height) * .5 }); gl.drawArrays(gl.POINTS, 0, dots.length * TRAIL); }
    }
    gl.blendEquation(gl.FUNC_ADD); gl.disable(gl.BLEND);

    const from = steps(scales.a, f.colours), to = steps(scales.b, f.colours), x = share(scales);
    picture.size(f.width, f.height).into();
    paint({ t: next.texture, scale: from.flatMap((c, i) => c.map((v, k) => mix(v, to[i][k], x))), fit: f.fit, pixel: [1 / f.width, 1 / f.height], time: f.time, run: silk ? .15 : .45, silk: +silk, mirror: +mirror, before: sides[0], sides: sides[1], w: share(scales) }); fill();
    finish(picture.texture, f, silk ? .2 : .4, own ? [0, 0, 0] : undefined);
    [old, next] = [next, old]; before = f.fit;
  };
};

export const classic = phosphor({ own: true }), silk = phosphor({ silk: true }), mirror = phosphor({ mirror: true });
