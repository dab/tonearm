// A dark shape on a lathe, cut by the music: each ring is the sound of one moment, from low
// notes to high ones and back, and moves along as time goes by.
import { PALETTE } from './gl.js';
import { BANDS } from './sound.js';

const RINGS = 72, STEPS = 128, PACE = 26; // rings per second

export default ({ gl, keep, program, texture, target, finish }) => {
  const shape = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D past; uniform float row, part, turn, size; uniform vec2 fit; ${PALETTE}
out vec3 light;
void main() {
  int ring = LINES == 1 ? gl_InstanceID : gl_InstanceID + (gl_VertexID & 1);
  int step = LINES == 1 ? gl_VertexID : gl_VertexID >> 1;
  float a = float(step) / ${STEPS}. * 6.28318;
  float note = abs(1. - 2. * fract(float(step) / ${STEPS}.)); // the same on both sides
  float x = note * ${BANDS - 1}.; int i = int(x);
  int y = int(mod(row - float(ring) + ${RINGS}., ${RINGS}.));
  float h = mix(texelFetch(past, ivec2(i, y), 0).r, texelFetch(past, ivec2(min(i + 1, ${BANDS - 1}), y), 0).r, fract(x));
  float age = (float(ring) + part) / ${RINGS}.;
  float ends = smoothstep(0., .06, age) * smoothstep(1., .8, age);
  float r = (.2 + .62 * h) * mix(.55, 1., ends) * size;
  vec3 p = vec3(age * 2.5 - 1.25, sin(a + turn) * r, cos(a + turn) * r);
  float c = .80, s = .60; p = vec3(p.x * c + p.z * s, p.y, p.z * c - p.x * s); // seen from the side
  c = .94; s = .34; p = vec3(p.x, p.y * c - p.z * s, p.z * c + p.y * s); // and a little from above
  float w = 2.9 - p.z;
  gl_Position = vec4((p.xy * 1.95 + vec2(.2 , .12) * w * .5) * fit / pow(min(fit.x, fit.y), .35), (w - 2.6) * w * .3, w);
  light = tint(h * .85 + age * .15) * (.09 + 2.6 * h * h) * ends * smoothstep(4.2, 1.8, w);
}`;
  const solid = program(shape.replaceAll('LINES', '0'), 'in vec3 light; out vec4 o; void main() { o = vec4(light * .035, 1); }');
  const lines = program(shape.replaceAll('LINES', '1'), 'in vec3 light; out vec4 o; void main() { o = vec4(light, 1); }');
  const past = texture(BANDS, RINGS, [gl.R8, gl.RED, gl.UNSIGNED_BYTE], gl.NEAREST);
  const none = keep('VertexArray', gl.createVertexArray()), picture = target([gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE]); // the same kind as the smooth one, or it cannot be copied
  // Fine lines need smooth edges, which only a buffer of several samples gives.
  const smooth = keep('Framebuffer', gl.createFramebuffer()), out = keep('Framebuffer', gl.createFramebuffer());
  const colour = keep('Renderbuffer', gl.createRenderbuffer()), depth = keep('Renderbuffer', gl.createRenderbuffer());
  const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES)), bytes = new Uint8Array(BANDS);
  let row = 0, part = 0, turn = 0, w = 0, h = 0;

  return f => {
    // Loud music cuts high ridges, and calm music rounds them off between its neighbours.
    const near = (1 - Math.min(1, 2 * f.energy)) / 3, b = f.bands, tall = 255 * f.loud;
    const height = i => Math.min(255, tall * (b[i] * (1 - 2 * near) + near * (b[Math.max(0, i - 1)] + b[Math.min(BANDS - 1, i + 1)])));
    if (w !== f.width || h !== f.height) {
      w = f.width; h = f.height; picture.size(w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, smooth);
      for (const [b, kind, place] of [[colour, gl.RGBA8, gl.COLOR_ATTACHMENT0], [depth, gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]]) {
        gl.bindRenderbuffer(gl.RENDERBUFFER, b); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, kind, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, place, gl.RENDERBUFFER, b);
      }
    }
    for (let i = 0; i < BANDS; i++) bytes[i] = Math.max(part > 0 ? bytes[i] : 0, height(i));
    part += f.dt * PACE * f.pace;
    gl.bindTexture(gl.TEXTURE_2D, past); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row, BANDS, 1, gl.RED, gl.UNSIGNED_BYTE, bytes);
    while (part >= 1) {
      part -= 1; row = (row + 1) % RINGS;
      for (let i = 0; i < BANDS; i++) bytes[i] = height(i);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row, BANDS, 1, gl.RED, gl.UNSIGNED_BYTE, bytes);
    }
    turn += f.dt * f.pace * (.12 + .3 * f.level);
    gl.bindFramebuffer(gl.FRAMEBUFFER, smooth); gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.bindVertexArray(none);
    const values = { past, fit: f.fit, row, part, turn, size: 1 + .05 * f.beat, colours: f.colours.flat() };
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);
    solid(values); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (STEPS + 1) * 2, RINGS - 1);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    lines(values); gl.drawArraysInstanced(gl.LINE_STRIP, 0, STEPS + 1, RINGS);
    gl.disable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, smooth); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, out);
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, picture.texture, 0);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    finish(picture.texture, f, 1.3);
  };
};
