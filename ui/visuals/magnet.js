// Charged dust between moving magnets. Every grain listens to one note: when that note sounds,
// the pull and push on the grain grow, and it lights up. After an idea by Robert Hodgin.
import { PALETTE } from './gl.js';
import { BANDS } from './sound.js';

const COUNT = 14000, MAGNETS = 5;

export default ({ gl, keep, program, target, fill, finish }) => {
  const move = program(`#version 300 es
precision highp float;
layout(location=0) in vec4 place; layout(location=1) in vec4 speed;
out vec4 outPlace, outSpeed;
uniform vec4 magnets[${MAGNETS}]; uniform float bands[${BANDS}], dt, time, beat, loud, energy;
void main() {
  float power = bands[int(speed.w * ${BANDS - 1}.)];
  vec3 p = place.xyz, v = speed.xyz, force = -p * (.35 + .8 * (1. - min(loud, 1.)) + .8 * max(0., energy - .5)); // quiet music is a small cloud, loud music a wide one
  for (int i = 0; i < ${MAGNETS}; i++) {
    vec3 d = magnets[i].xyz - p; float r = dot(d, d) + .015;
    force += d / (r * sqrt(r) + .02) * magnets[i].w * place.w * (.05 + .5 * power * loud);
    force += cross(d, vec3(.2, 1, .1)) / (r + .1) * .16;
  }
  force += vec3(sin(p.y * 4. + time), sin(p.z * 4. + time * 1.1), sin(p.x * 4. - time * .9)) * (.1 + .24 * energy);
  force += normalize(p + 1e-4) * beat * (.5 + power) * (.5 + .6 * energy) * loud;
  v = (v + force * dt) * exp(-dt * 1.5);
  float fast = length(v); if (fast > 2.5) v *= 2.5 / fast;
  outPlace = vec4(p + v * dt, place.w); outSpeed = vec4(v, speed.w);
}`, 'out vec4 o; void main() { o = vec4(0); }', ['outPlace', 'outSpeed']);
  const dust = program(`#version 300 es
precision highp float;
layout(location=0) in vec4 place; layout(location=1) in vec4 speed;
uniform float bands[${BANDS}], turn, pixels, loud, energy, back; uniform vec2 fit; ${PALETTE}
out vec3 light;
void main() {
  float power = bands[int(speed.w * ${BANDS - 1}.)], c = cos(turn), s = sin(turn);
  vec3 g = place.xyz - speed.xyz * back, p = vec3(g.x * c - g.z * s, g.y, g.x * s + g.z * c);
  float near = 1. / (2.6 - p.z);
  gl_Position = vec4(p.xy * near * 2.3 * fit / sqrt(min(fit.x, fit.y)), 0, 1); // a wide screen is filled a little more
  gl_PointSize = max(1.5, pixels * near * (.006 + .012 * power) * (1.2 - .4 * energy)); // calm: large and soft; lively: fine and sharp
  light = tint(speed.w * .8 + abs(place.w) * .2) * (.035 + .55 * power * power) * (.15 + .85 * pow(loud, 1.5)) * near / pow(1.2 - .4 * energy, 1.5);
}`, 'in vec3 light; out vec4 o; void main() { vec2 d = gl_PointCoord * 2. - 1.; o = vec4(light * exp(-dot(d, d) * 3.), 1); }');
  const fade = program(null, 'in vec2 uv; out vec4 o; uniform sampler2D t; uniform float left; void main() { o = vec4(max(texture(t, uv).rgb * left - .0004, 0.), 1); }');

  const start = new Float32Array(COUNT * 8);
  for (let i = 0; i < COUNT; i++) {
    const h = Math.random() * 2 - 1, a = Math.random() * 6.283, r = .4 + Math.random() * .6, s = Math.sqrt(1 - h * h);
    start.set([r * s * Math.cos(a), r * h, r * s * Math.sin(a), (Math.random() < .5 ? -1 : 1) * (.5 + Math.random() * .5), 0, 0, 0, Math.random()], i * 8);
  }
  const sides = [0, 1].map(() => {
    const buffer = keep('Buffer', gl.createBuffer()), list = keep('VertexArray', gl.createVertexArray()), feedback = keep('TransformFeedback', gl.createTransformFeedback());
    gl.bindVertexArray(list); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, start, gl.DYNAMIC_COPY);
    for (const i of [0, 1]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16); }
    gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, feedback); gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, buffer);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null); gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    return { list, feedback };
  });
  let [from, to] = sides, [old, now] = [target(), target()], turn = 0;
  const magnets = new Float32Array(MAGNETS * 4), signs = [1, -1, 1, -1, 1];

  return f => {
    const t = f.time * .3;
    turn += f.dt * f.pace * (.1 + f.level * .25);
    for (let i = 0; i < MAGNETS; i++) {
      const a = t * (.7 + i * .13) + i * 1.257, r = .35 + .25 * Math.sin(t * .9 + i * 2);
      magnets.set([Math.cos(a) * r, Math.sin(t * (.5 + i * .11) + i) * .4, Math.sin(a) * r, signs[i] * (.55 + .7 * f.bands[4 + i * 11])], i * 4);
    }
    move({ magnets, bands: f.bands, dt: f.dt * f.pace, time: f.time, beat: f.beat, loud: f.loud, energy: f.energy });
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.bindVertexArray(from.list); gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, to.feedback);
    gl.beginTransformFeedback(gl.POINTS); gl.drawArrays(gl.POINTS, 0, COUNT); gl.endTransformFeedback();
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null); gl.disable(gl.RASTERIZER_DISCARD);
    [from, to] = [to, from];

    old.size(f.width, f.height); now.size(f.width, f.height).into();
    fade({ t: old.texture, left: Math.exp(-f.dt / .16) }); fill();
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    gl.bindVertexArray(from.list);
    // Twice, here and half a frame back, so that fast grains leave lines and not dots.
    for (const part of [0, .5]) {
      dust({ bands: f.bands, turn, back: part * f.dt * f.pace, pixels: Math.min(f.width, f.height), fit: f.fit, loud: f.loud, energy: f.energy, colours: f.colours.flat() });
      gl.drawArrays(gl.POINTS, 0, COUNT);
    }
    gl.disable(gl.BLEND);
    finish(now.texture, f, 1.1);
    [old, now] = [now, old];
  };
};
