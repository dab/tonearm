// The wave of the music draws a ring of light, and the picture before it flows outwards,
// slowly bent and turned. In the spirit of the classic visualizers.
import { PALETTE } from './gl.js';
import { WAVE } from './sound.js';

export default ({ gl, keep, program, texture, target, fill, finish }) => {
  const flow = program(null, `in vec2 uv; out vec4 o; uniform sampler2D t; uniform float dt, time, bass, left, pace; uniform vec2 fit;
void main() {
  vec2 p = (uv * 2. - 1.) / fit; float r = length(p) + 1e-4;
  // Back along the stream: out from the ring, with slow whirls that differ from place to place.
  vec2 v = p * (.34 + .75 * bass) * (1.15 - .4 * r);
  v += vec2(-p.y, p.x) * .5 * sin(time * .17 + r * 2.6);
  v += .15 * vec2(sin(p.y * 3.3 + time * .41), cos(p.x * 3.1 - time * .36));
  o = vec4(max(texture(t, (p - v * dt * pace) * fit * .5 + .5).rgb * left - .0005, 0.), 1);
}`);
  const ring = program(`#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D wave; uniform float width, bass, time, loud, soft; uniform vec2 fit; ${PALETTE}
out vec3 light; out float side;
float height(float u) { // calm music draws a smooth line
  float y = 0.;
  for (int k = -3; k <= 3; k++) y += texture(wave, vec2(clamp(u + float(k) * soft, 0., 1.), .5)).r / 7.;
  return y;
}
vec2 at(float i) {
  float u = fract(i / ${WAVE}.), y = mix(height(u), height(0.), smoothstep(.94, 1., u)); // the ends meet
  float a = u * 6.28318 + time * .11;
  return vec2(cos(a), sin(a)) * (.34 - .16 * (1. - loud) + .1 * bass * loud + .2 * y * loud);
}
void main() {
  float i = float(gl_VertexID / 2); side = float(gl_VertexID & 1) * 2. - 1.;
  vec2 p = at(i), d = normalize(at(i + 1.) - at(i - 1.) + 1e-6);
  gl_Position = vec4((p + vec2(-d.y, d.x) * side * width) * fit, 0, 1);
  light = tint(.5 + .5 * sin(i / ${WAVE}. * 6.28318 + time * .23));
}`, 'in vec3 light; in float side; out vec4 o; uniform float power; void main() { o = vec4(light * power * exp(-side * side * 4.), 1); }');
  const wave = texture(WAVE, 1, [gl.R16F, gl.RED, gl.FLOAT]);
  const none = keep('VertexArray', gl.createVertexArray());
  let [old, now] = [target(), target()];

  return f => {
    gl.bindTexture(gl.TEXTURE_2D, wave); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, WAVE, 1, gl.RED, gl.FLOAT, f.wave);
    old.size(f.width, f.height); now.size(f.width, f.height).into();
    flow({ t: old.texture, fit: f.fit, dt: f.dt, pace: f.pace, time: f.time, bass: f.bass * f.loud, left: Math.exp(-f.dt / (1.8 - f.energy)) }); fill();
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    // Light is counted per second, so a fast screen is not a brighter one.
    ring({ wave, fit: f.fit, width: .009 * (1.5 - f.energy), bass: f.bass, loud: f.loud, soft: .008 * Math.max(0, 1 - 2 * f.energy), time: f.time, colours: f.colours.flat(), power: f.dt * (2 + 26 * f.level * f.loud ** 1.5) / (1.5 - f.energy) * 1.3 / (1.8 - f.energy) });
    gl.bindVertexArray(none); gl.drawArrays(gl.TRIANGLE_STRIP, 0, (WAVE + 1) * 2);
    gl.disable(gl.BLEND);
    finish(now.texture, f, .7);
    [old, now] = [now, old];
  };
};
