// A record as wide as a galaxy, seen from just above its surface. The needle writes what sounds
// into the groove as light; it drifts away with the turning record and comes round again, one
// groove further out. So the last minutes lie in the foreground, beat by beat. The needle swings
// with the music and leaves its swing in the groove; the cartridge that holds it is only smoke.
import { PALETTE } from './gl.js';
import { BANDS } from './sound.js';

const STEPS = 2048, TURNS = 32, TURN = 26; // seconds for one turn, at a pace of 1
const NEEDLE = .71, GAP = .0068, STARS = 20000, SWING = .0026; // how far the needle moves to a side

export default ({ gl, keep, program, texture, target, fill, finish }) => {
  const SCENE = `uniform sampler2D groove; uniform vec3 eye, ahead, right, up; uniform float zoom, at; uniform vec2 shift, fit; uniform float bands[${BANDS}], loud; ${PALETTE}
const float TAU = 6.2831853;
// What the needle wrote so many turns ago: how loud, how bright it sounded, and where it stood.
vec3 written(float age) {
  float x = (at - age + ${TURNS}.) * ${STEPS}. - .5; int i = int(floor(x));
  ivec2 a = ivec2(i % ${STEPS}, i / ${STEPS} % ${TURNS}); i++;
  return mix(texelFetch(groove, a, 0).rgb, texelFetch(groove, ivec2(i % ${STEPS}, i / ${STEPS} % ${TURNS}), 0).rgb, fract(x));
}
// Turns since this side of the record passed the needle, which stands nearest to the eye.
float since(vec2 p) { return fract(-atan(p.y, p.x) / TAU - .25); }
`;
  const plane = program(null, `in vec2 uv; out vec4 o; uniform float swell, glow; uniform vec2 needle, heart; ${SCENE}
float hash(vec2 p) { p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 97.); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y); }
void main() {
  vec2 q = (uv * 2. - 1.) / fit - shift; vec3 dir = normalize(ahead * zoom + right * q.x + up * q.y), c = vec3(0);
  // The sky: far stars, and light where the record ends.
  vec2 s = q * 38., id = floor(s), d = fract(s) - .5 - (vec2(hash(id + 3.), hash(id + 9.)) - .5) * .7; float h = hash(id);
  if (dir.z > 0.) c += step(.86, h) * exp(-dot(d, d) * (300. + 900. * hash(id + 5.))) * 2.4 * (h - .86) * mix(vec3(1), colours[2], .5);
  float rise = abs(dir.z) * (dir.z < 0. ? 5. : 1.);
  c += (colours[1] * exp(-rise * 14.) * .2 + colours[2] * exp(-rise * 60.) * .3) * (.5 + .7 * swell) * exp(-q.x * q.x * .5);
  vec2 e = (q + shift - heart) * vec2(1, dir.z < 0. ? 5. : 2.4); c += mix(colours[2], vec3(1), .35) * exp(-length(e) * 5.5) * (.25 + .6 * swell);

  float far = -eye.z / dir.z; vec2 p = eye.xy + dir.xy * far; float r = length(p);
  if (dir.z < -1e-4 && r < .97) {
    float past = since(p), row = (r - ${NEEDLE}) / ${GAP} - past, k = floor(row + .5), line = row - k, age = k + past;
    float wide = far / max(-dir.z, 1e-3) / zoom * PIXEL * abs(dot(p, normalize(dir.xy))) / max(r, 1e-4) / ${GAP}; // grooves per pixel
    float old = smoothstep(${TURNS - 2}., ${TURNS - 10}., age), played = step(0., age) * old;
    vec3 w = played > 0. ? written(age) : vec3(0, 0, .5); w.xy *= old;
    // Between two grooves the light of both meets, so there is no edge.
    float next = age + sign(line); vec3 w2 = next >= 0. && played > 0. ? written(next) : vec3(0, 0, .5); w2.xy *= old;
    float body = w.x * w.x, around = mix(body, w2.x * w2.x, abs(line)), fresh = exp(-max(age, 0.) * 16.) * played;
    // Each groove lies where the needle stood when it wrote it, though it settles with time.
    float far_ = smoothstep(.4, 1.1, wide), swing = ${2 * SWING / GAP} * mix(1., .5, smoothstep(.05, .4, age)) * old * (1. - smoothstep(.12, .5, wide));
    vec2 side = (vec2(line, line - sign(line)) - (vec2(w.z, w2.z) - .5) * swing) / max(.15 + .07 * vec2(w.x, w2.x), wide * .7), both = mix(exp(-side * side), vec2(.32), far_);
    float thread = both.x, lit = body * both.x + w2.x * w2.x * both.y * (1. - far_);
    float note = clamp((r - .36) / .6, 0., 1.), live = bands[int(note * ${BANDS - 1}.)] * loud, dust = noise(p * 23. + noise(p * 9.) * 3.);
    vec3 hue = tint(.02 + .5 * mix(w.y, w2.y, abs(line)) + .5 * (dust - .5) + .2 * mix(w.x, w2.x, abs(line)));
    c += hue * (lit * 1.7 + around * .2) * (.75 + .5 * dust) * (.75 + .5 * live);
    c += mix(hue, vec3(1), .45) * (fresh * thread * (.1 + 1.6 * body) + exp(-max(next, 0.) * 16.) * step(0., next) * played * both.y * (1. - far_) * (.1 + 1.6 * w2.x * w2.x));
    // The smooth groove shines a little everywhere, with the notes of this moment.
    c += mix(colours[0], colours[1], note) * (.04 * thread + .05 * dust * dust) * (.7 + 1.5 * live) * smoothstep(.97, .9, r);
    float near = length(p - needle); c += mix(colours[2], vec3(1), .6) * (exp(-near * near * 7e5) * 5. + exp(-near * 230.) * .45) * glow;
  }
  o = vec4(c, 1);
}`.replace('PIXEL', '(2. * max(dFdx(uv.x), dFdy(uv.y)))'));
  // Star dust just above the surface; the music beneath lights it.
  const stars = program(`#version 300 es
precision highp float; precision highp sampler2D;
${SCENE} uniform float size;
out vec3 light;
uint seed; float next() { seed = seed * 747796405u + 2891336453u; uint w = ((seed >> ((seed >> 28u) + 4u)) ^ seed) * 277803737u; return float((w >> 22u) ^ w) / 4294967295.; }
void main() {
  seed = uint(gl_VertexID) * 1973u + 9277u; next();
  // Only the side that can be seen has stars; they leave on the left and come back on the right.
  float across = (.5 - fract(next() + at * 2.5)) * TAU / 2.5, side = next() * 2. - 1., r = ${NEEDLE} + side * abs(side) * .26, a = across - TAU / 4., kind = next(), big = pow(next(), 40.);
  vec2 flat_ = vec2(cos(a), sin(a)) * r; vec3 p = vec3(flat_, .0015 + .012 * pow(next(), 3.)) - eye; float depth = dot(p, ahead);
  gl_Position = depth < .02 ? vec4(3, 3, 0, 1) : vec4((vec2(dot(p, right), dot(p, up)) * zoom / depth + shift) * fit, 0, 1);
  float past = since(flat_), age = floor((r - ${NEEDLE}) / ${GAP} - past + .5) + past; vec3 w = age < 0. || age > ${TURNS - 3}. ? vec3(0) : written(age);
  float edge = smoothstep(.5, .4, abs(across) / TAU * 2.5);
  gl_PointSize = clamp(size * (1. + 2.2 * big) / depth, 1.5, 30.);
  light = mix(tint(w.y * .7 + kind * .3), vec3(1), .3 + .4 * big) * (.045 + 1.3 * pow(w.x, 2.4)) * (.4 + 1.3 * bands[int(kind * ${BANDS - 1}.)] * loud) * (1. + 6. * big) * edge * smoothstep(.02, .06, depth);
}`, 'in vec3 light; out vec4 o; void main() { vec2 d = gl_PointCoord * 2. - 1.; o = vec4(light * exp(-dot(d, d) * 4.5), 1); }');
  // A thin rod with a diamond at its end, held by a cartridge of smoke. The smoke has the shape of
  // a cut stone with a mount at the back; it drifts all the time, and the needle lights it from below.
  const PICKUP = `in vec2 uv; out vec4 o; uniform vec3 eye, ahead, right, up, tip, hold; uniform float zoom, glow, time, px; uniform vec2 shift, fit; ${PALETTE}`;
  const smoke = program(null, `${PICKUP}
float hash(vec3 p) { p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); vec2 e = vec2(0, 1);
  return mix(mix(mix(hash(i), hash(i + e.yxx), f.x), mix(hash(i + e.xyx), hash(i + e.yyx), f.x), f.y), mix(mix(hash(i + e.xxy), hash(i + e.yxy), f.x), mix(hash(i + e.xyy), hash(i + 1.), f.x), f.y), f.z);
}
// How far a point is from the skin of the cartridge; x runs back from the needle, z up. Unit: a thousandth.
float skin(vec3 p) {
  p.y = abs(p.y);
  float stone = max(max(max(p.z - 29., 6. - p.z), max(dot(p - vec3(1, 0, 13), vec3(-.88, 0, .47)), dot(p - vec3(1, 0, 13), vec3(-.72, 0, -.69)))), max(p.x - 33., dot(p - vec3(1, 5, 0), vec3(-.22, .975, 0))));
  stone = max(stone, dot(p - vec3(14, 12, 17), vec3(-.1, .8, .6)));
  vec3 q = abs(p - vec3(31, 0, 29)) - vec3(7, 9, 5);
  return min(stone, length(max(q, 0.)) + min(max(q.x, max(q.y, q.z)), 0.) - 2.);
}
void main() {
  vec2 q = (uv * 2. - 1.) / fit; vec3 dir = normalize(ahead * zoom + right * (q.x - shift.x) + up * (q.y - shift.y)), c = vec3(0);
  vec3 body = hold + vec3(.003, 0, .009), m = eye - body; float b = dot(m, dir), h = b * b - dot(m, m) + .0021;
  if (h > 0.) {
    h = sqrt(h); float len = 2. * h / 26., s = -b - h + len * hash(vec3(gl_FragCoord.xy, fract(time) * 61.)), much = 0.; vec3 light = vec3(0);
    for (int i = 0; i < 26; i++, s += len) {
      vec3 p = (eye + dir * s - body) * 1000. + vec3(18, 0, 16), n = p * .085 + vec3(time * .16, -time * .05, -time * .22);
      // Slow air pulls the shape about, more so at the top and the back.
      vec3 pull = vec3(noise(n), noise(n + 17.), noise(n + 41.)) - .5; float loose = 2.4 + .2 * max(0., p.x - 14.) + .16 * max(0., p.z - 14.);
      float d = skin(p + pull * loose), veil = noise(n * 2.1 + pull * 2.) * .65 + noise(n * 5.3 - pull * 3.) * .35;
      float thick = (.8 * exp(-abs(d + .5) * .75) + .16 * smoothstep(1., -5., d)) * smoothstep(.25, .75, veil) * smoothstep(.0, 3., p.z);
      float near = length(p - vec3(0, 0, 2)); much += thick; light += thick * (mix(colours[1], colours[2], veil) * (.3 + .25 * glow) + mix(colours[2], vec3(1), .5) * exp(-near * .09) * 1.6 * glow);
    }
    c += light * len * 1000. * .034 * exp(-much * len * 1000. * .02);
  }
  o = vec4(c, 1);
}`);
  // The smoke is soft, so it is drawn at half the size.
  const pickup = program(null, `${PICKUP} uniform sampler2D mist;
vec3 see(vec3 p) { p -= eye; float depth = dot(p, ahead); return vec3(vec2(dot(p, right), dot(p, up)) * zoom / depth + shift, zoom / depth); }
// A rod between two points on the screen: how much of it is here, and how far across.
vec3 rod(vec2 q, vec3 a, vec3 b, float ra, float rb) {
  vec2 d = b.xy - a.xy; float along = clamp(dot(q - a.xy, d) / dot(d, d), 0., 1.), r = max(mix(ra * a.z, rb * b.z, along), px * .6), off = dot(q - a.xy - d * along, normalize(vec2(-d.y, d.x)));
  return vec3(smoothstep(r + px, r - px * .5, length(q - a.xy - d * along)), off / r, along);
}
void main() {
  vec2 q = (uv * 2. - 1.) / fit; vec3 c = texture(mist, uv).rgb;
  vec3 top = tip + (hold - tip) * .035 + vec3(0, 0, .0021), at = see(tip), knee = see(top), end = see(hold);
  vec3 r = rod(q, knee, end, .00042, .00085), g = rod(q, at, knee, .00006, .00044);
  vec3 metal = mix(colours[2], vec3(1), .6);
  c += metal * r.x * (.16 + .95 * exp(-pow(abs(r.y + .3) * 2.2, 2.))) * (.5 + .5 * glow) * smoothstep(1., .55, r.z);
  c += (metal * .5 + .5) * g.x * (.5 + 1.1 * step(0., g.y)) * (.5 + .7 * glow);
  o = vec4(c, 1);
}`);
  const picture = target(), mist = target(), none = keep('VertexArray', gl.createVertexArray()), cell = new Uint8Array(STEPS * 3), usual = new Float32Array(BANDS);
  const groove = texture(STEPS, TURNS, [gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE], gl.NEAREST, new Uint8Array(STEPS * TURNS * 3).fill(128).map((v, i) => i % 3 < 2 ? 0 : v));
  const minus = (a, b) => a.map((v, i) => v - b[i]), dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0), unit = v => v.map(x => x / Math.hypot(...v));
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const needle = [0, -NEEDLE, 0];
  const sway = [0, 0], push = [0, 0]; // to the side and up, and how fast
  let side = 1, rest = 0;
  let at = 0, last = [0, 0, 128], speed = 0, swell = 0, glow = 0, most = .05;

  return f => {
    // A turntable takes a moment to start and to stop.
    speed += ((f.playing ? 1 : 0) - speed) * (1 - Math.exp(-f.dt / .5));
    glow += ((f.playing ? .75 + .5 * f.level * f.loud : .3) - glow) * (1 - Math.exp(-f.dt / .25));
    swell += (f.bass * f.loud - swell) * (1 - Math.exp(-f.dt / .3));
    // What sounds now, into every step the needle has passed since the last picture.
    let low = 0, high = 0, fresh = 0;
    const slow = 1 - Math.exp(-f.dt / .35);
    for (let i = 0; i < BANDS; i++) {
      const v = f.bands[i], more = v - usual[i];
      if (more > 0) fresh += more / BANDS;
      usual[i] += more * slow;
      if (i < 26) low += v / 26; else high += v / (BANDS - 26);
    }
    // What starts anew is written brightest, next to the strongest beats of late. So beats stay
    // apart in dense music as well.
    most = Math.max(.02, fresh, most * Math.exp(-f.dt / 6));
    const now = [Math.min(1, (.55 * (.72 * low + .45 * high) + .85 * Math.min(1, fresh / most / .8) ** 1.3) * Math.min(1, f.loud) ** .8), Math.min(1, high * 1.7 / (low + high + .15)), .5].map(v => 255 * v);
    // A needle on a spring: every beat pushes it, by turns to one side and the other; low notes shake
    // it slowly, high ones fast. Real grooves move it just so, only far less.
    const beat = Math.min(1, fresh / most), loud = Math.min(1, f.loud) * speed;
    rest -= f.dt;
    if (beat > .55 && rest < 0) { side = -side; rest = .16; }
    const pull = [side * beat * 1.5 + low * 1.1 * Math.sin(f.time * 17) + high * 1.2 * Math.sin(f.time * 31 + 1), beat * 1.2 + low * .5 * Math.sin(f.time * 13 + 2) + high * .7 * Math.sin(f.time * 27)];
    for (const i of [0, 1]) {
      push[i] += ((pull[i] * loud - sway[i]) * 700 - push[i] * 20) * Math.min(f.dt, .02);
      sway[i] += push[i] * Math.min(f.dt, .02);
    }
    now[2] = 127.5 + 127.5 * Math.max(-1, Math.min(1, sway[0]));
    const from = Math.floor(at * STEPS), next = at + f.dt * f.pace * speed / TURN, count = Math.floor(next * STEPS) - from;
    gl.bindTexture(gl.TEXTURE_2D, groove); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (let i = 1; i <= count; i++) {
      for (const k of [0, 1, 2]) cell[k] = last[k] + (now[k] - last[k]) * i / count;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, (from + i) % STEPS, Math.floor((from + i) / STEPS) % TURNS, 1, 1, gl.RGB, gl.UNSIGNED_BYTE, cell);
    }
    if (count) last = now;
    at = next % TURNS;

    const eye = [-.05 + .008 * Math.sin(f.time * .13), needle[1] - .085, .03 + .003 * Math.sin(f.time * .2)], zoom = 1.3, shift = [0, .1];
    const ahead = unit(minus([.03, needle[1] + .14, .012], eye)), right = unit(cross(ahead, [0, 0, 1])), up = cross(right, ahead);
    // The tip follows the groove; the cartridge gives way only a little, and rides the slow waves of the record.
    const wave = .0007 * Math.sin(f.time * .9), aside = SWING * Math.max(-1, Math.min(1, sway[0]));
    const tip = [needle[0], needle[1] - aside, .0002 + .0016 * Math.max(0, Math.min(1.2, sway[1]))], hold = [.0155, needle[1] - aside * .12, .0085 + wave + tip[2] * .15];
    const see = p => { const v = minus(p, eye); return [dot(v, right) * zoom / dot(v, ahead) + shift[0], dot(v, up) * zoom / dot(v, ahead) + shift[1]]; };
    const scene = { groove, eye, ahead, right, up, zoom, shift, at, fit: f.fit, bands: f.bands, loud: f.loud, colours: f.colours.flat() }, small = Math.min(f.width, f.height);
    const held = { ...scene, tip, hold, glow, time: f.time, px: 2 / small };
    mist.size(Math.ceil(f.width / 2), Math.ceil(f.height / 2)).into(); smoke(held); fill();
    picture.size(f.width, f.height).into();
    plane({ ...scene, swell, glow, needle: tip.slice(0, 2), heart: see([0, 0, 0]) }); fill();
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    stars({ ...scene, size: small * .0007 }); gl.bindVertexArray(none); gl.drawArrays(gl.POINTS, 0, STARS);
    pickup({ ...held, mist: mist.texture }); fill();
    gl.disable(gl.BLEND);
    finish(picture.texture, f, 1.2);
  };
};
