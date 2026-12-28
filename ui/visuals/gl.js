// A little help with WebGL2. Everything made through a kit goes when the kit is closed.

const FULL = `#version 300 es
out vec2 uv;
void main() { uv = vec2(gl_VertexID << 1 & 2, gl_VertexID & 2); gl_Position = vec4(uv * 2. - 1., 0, 1); }`;
const HEAD = '#version 300 es\nprecision highp float; precision highp sampler2D;\n';

export const kit = gl => {
  const made = [];
  const keep = (kind, thing) => { made.push(() => gl[`delete${kind}`](thing)); return thing; };
  // Light adds up beyond white; where a computer cannot draw that, 8 bits have to do.
  const deep = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
  gl.getExtension('OES_texture_float_linear');

  const program = (vertex, fragment, feedback) => {
    const p = keep('Program', gl.createProgram());
    for (const [kind, text] of [[gl.VERTEX_SHADER, vertex ?? FULL], [gl.FRAGMENT_SHADER, fragment]]) {
      const s = gl.createShader(kind);
      gl.shaderSource(s, text.startsWith('#version') ? text : HEAD + text);
      gl.compileShader(s); gl.attachShader(p, s); gl.deleteShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw Error(gl.getShaderInfoLog(s));
    }
    if (feedback) gl.transformFeedbackVaryings(p, feedback, gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw Error(gl.getProgramInfoLog(p));
    const uniforms = {}, count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) ?? 0;
    for (let i = 0, unit = 0; i < count; i++) {
      const u = gl.getActiveUniform(p, i), name = u.name.replace('[0]', ''), at = gl.getUniformLocation(p, u.name);
      if (u.type === gl.SAMPLER_2D) { const n = unit++; uniforms[name] = t => { gl.activeTexture(gl.TEXTURE0 + n); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(at, n); }; }
      else {
        const set = { [gl.FLOAT]: 'uniform1fv', [gl.FLOAT_VEC2]: 'uniform2fv', [gl.FLOAT_VEC3]: 'uniform3fv', [gl.FLOAT_VEC4]: 'uniform4fv' }[u.type];
        uniforms[name] = v => gl[set](at, typeof v === 'number' ? [v] : v);
      }
    }
    return values => { gl.useProgram(p); for (const k in values) uniforms[k]?.(values[k]); };
  };

  const texture = (w, h, [inner, format, type], filter = gl.LINEAR, data = null) => {
    const t = keep('Texture', gl.createTexture());
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, inner, w, h, 0, format, type, data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  };
  const LIGHT = deep ? [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT] : [gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE];

  // A picture that can be drawn into and read from.
  const target = (kind = LIGHT) => {
    const f = keep('Framebuffer', gl.createFramebuffer());
    let w = 0, h = 0, t = null;
    return {
      get texture() { return t; },
      size(nw, nh) {
        nw = Math.max(1, Math.round(nw)); nh = Math.max(1, Math.round(nh));
        if (w === nw && h === nh) return this;
        if (t) gl.deleteTexture(t);
        t = texture(w = nw, h = nh, kind);
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
        gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        return this;
      },
      into() { gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.viewport(0, 0, w, h); return this; },
    };
  };
  const empty = keep('VertexArray', gl.createVertexArray());
  const fill = () => { gl.bindVertexArray(empty); gl.drawArrays(gl.TRIANGLES, 0, 3); };

  // The last step of every picture: a soft glow, gentle whites and a trace of grain against banding.
  const [a, b] = [target(), target()];
  const blur = program(null, `in vec2 uv; out vec4 o; uniform sampler2D t; uniform vec2 d;
void main() { o = texture(t, uv) * .227; for (int i = 0; i < 4; i++) { vec2 s = d * (float[4](1.41, 3.29, 5.18, 7.08))[i]; o += (texture(t, uv + s) + texture(t, uv - s)) * (float[4](.194, .121, .054, .016))[i]; } }`);
  const last = program(null, `in vec2 uv; out vec4 o; uniform sampler2D t, g; uniform float glow, seed; uniform vec3 back;
void main() {
  vec2 c = uv - .5;
  vec3 x = back * (1. - dot(c, c)) + texture(t, uv).rgb + texture(g, uv).rgb * glow;
  x *= 1. - .55 * dot(c, c);
  x = 1. - exp(-x);
  o = vec4(pow(x, vec3(1. / 2.2)) + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233)) + seed) * 43758.5453) - .5) / 170., 1);
}`);
  const finish = (picture, f, glow = .8, back = f.colours[0].map(v => .004 + v * .012)) => {
    a.size(f.width / 4, f.height / 4); b.size(f.width / 4, f.height / 4);
    let from = picture;
    for (const r of [1, 2.2]) {
      a.into(); blur({ t: from, d: [r * 4 / f.width, 0] }); fill();
      b.into(); blur({ t: a.texture, d: [0, r * 4 / f.height] }); fill();
      from = b.texture;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, f.width, f.height);
    last({ t: picture, g: b.texture, glow, seed: f.time % 10, back }); fill();
  };
  return { gl, keep, later: drop => made.push(drop), program, texture, target, fill, finish, close() { for (const drop of made.splice(0)) drop(); } };
};

// Turns a list of three colours into a smooth scale for 0 to 1.
export const PALETTE = `uniform vec3 colours[3];
vec3 tint(float x) { x = clamp(x, 0., 1.) * 2.; return x < 1. ? mix(colours[0], colours[1], x) : mix(colours[1], colours[2], x - 1.); }
`;
