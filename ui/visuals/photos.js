// What a visualizer with the listener's own photos needs: photos that are ready before their time, the places
// in a song at which another should come, and light that is added up as light.

export const mix = (a, b, x) => a + (b - a) * x, between = (v, low, high) => Math.min(high, Math.max(low, v));
export const ease = x => x * x * x * (x * (x * 6 - 15) + 10), sum = l => l.reduce((a, b) => a + b, 0);

// ---- The photos: a few are always ready, so nothing waits for a file

const LOADED = 4, SLOTS = 9, RUN = 12; // photos ready to be shown, textures for all, photos that stay together

/** `shown` tells which photos are to be seen, `busy` whether one is taking the place of another. */
export const album = ({ gl, keep, later }, { photos, photo }, shown, busy) => {
  const slots = Array.from({ length: SLOTS }, () => keep('Texture', gl.createTexture()));
  const small = Object.assign(document.createElement('canvas'), { width: 16, height: 16 }).getContext('2d', { willReadFrequently: true });
  let found = null, deck = [], ready = [], loading = false, gone = false, bad = 0, copies = 0;
  later(() => { gone = true; });
  const using = () => [...ready, ...shown()];
  const deal = () => {
    const runs = [];
    found.parts.forEach((from, i) => { for (const to = found.parts[i + 1] ?? found.count; from < to; from += RUN) runs.push(Array.from({ length: Math.min(RUN, to - from) }, (_, k) => from + k)); });
    for (let i = runs.length - 1; i > 0; i--) { const k = Math.floor(Math.random() * (i + 1)); [runs[i], runs[k]] = [runs[k], runs[i]]; }
    deck = runs.flat();
  };
  // In strips, one in a frame: a whole photo at once would hold up the picture for a moment.
  const STRIP = 270, frame = () => new Promise(r => { const t = setTimeout(r, 60); requestAnimationFrame(() => { clearTimeout(t); r(); }); });
  const upload = async (image, slot) => {
    const { width, height } = image, bind = () => { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, slot); };
    for (let y = 0; y < height && !gone; y += STRIP) {
      const high = Math.min(STRIP, height - y), strip = await createImageBitmap(image, 0, y, width, high);
      await frame();
      if (gone) return;
      bind();
      if (!y) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y, width, high, gl.RGBA, gl.UNSIGNED_BYTE, strip);
      strip.close();
    }
    await frame();
    if (!gone) { bind(); gl.generateMipmap(gl.TEXTURE_2D); }
  };
  /** What we need to know about a photo, from a copy of 16 × 16 points. */
  const judge = async (image, number, slot) => {
    const tiny = await createImageBitmap(image, { resizeWidth: 16, resizeHeight: 16, resizeQuality: 'medium' });
    small.drawImage(tiny, 0, 0); tiny.close();
    const d = small.getImageData(0, 0, 16, 16).data, colour = [0, 0, 0], grey = [];
    for (let i = 0; i < d.length; i += 4) {
      const c = [0, 1, 2].map(k => (d[i + k] / 255) ** 2.2);
      c.forEach((v, k) => { colour[k] += v / 256; });
      grey.push(Math.sqrt(.2126 * c[0] + .7152 * c[1] + .0722 * c[2])); // about as light as it looks
    }
    const middle = sum(grey) / 256, spread = Math.hypot(...grey.map(v => v - middle)) || 1;
    // Where something is to be seen: the points that differ most from the rest, but never far from the middle.
    const weight = grey.map(v => (v - middle) ** 2 + 1e-4), eye = [i => i % 16, i => 15 - (i >> 4)].map(at => between(sum(weight.map((w, i) => w * at(i))) / sum(weight) / 7.5 - 1, -.4, .4));
    return { number, slot, shape: image.width / image.height, colour, eye, look: grey.map(v => (v - middle) / spread) };
  };
  return {
    /** How many are ready; `none` tells that there is nothing to wait for. */
    get ready() { return ready.length; },
    get none() { return bad >= 30; },
    async load(tall) {
      const slot = slots.find(s => !using().some(p => p.slot === s));
      if (loading || !slot || ready.length >= LOADED || bad >= 30) return;
      loading = true;
      try {
        found ??= await photos();
        if (gone || !found?.count) { bad = 99; return; }
        if (!deck.length) deal();
        const at = deck.findIndex(n => !using().some(p => p.number === n));
        if (at < 0) { deck = []; return; } // a small folder: all of it is in use
        const [number] = deck.splice(at, 1);
        // First as it is, then smaller: only so it is turned the right way before it is measured. It never becomes larger.
        let image = await createImageBitmap(new Blob([await photo(number)]));
        const less = tall / Math.min(image.height, image.width * 1.5);
        if (less < .95) { const large = image; image = await createImageBitmap(large, { resizeWidth: Math.round(large.width * less), resizeHeight: Math.round(large.height * less), resizeQuality: 'high' }); large.close(); }
        while (busy() && !gone) await new Promise(r => setTimeout(r, 60)); // or the movement would stumble
        if (!gone) {
          const p = await judge(image, number, slot);
          // Of several shots of the same thing one is enough, unless there is nothing else.
          if (copies > 5 || !using().some(o => sum(o.look.map((v, i) => v * p.look[i])) > .93)) { await upload(image, slot); if (!gone) ready.push(p); copies = 0; } else copies++;
          bad = 0;
        }
        image.close();
      } catch { bad++; } // a damaged one; there are others
      finally { loading = false; }
    },
    /** The next photo, or the next one that is `fit`. */
    take(fit = () => true) { const i = ready.findIndex(fit); return i < 0 ? null : ready.splice(i, 1)[0]; },
  };
};

// ---- When: photos come with the bars of the music

// A picture is seen a moment after it is drawn.
const SCREEN = .015;

const SHORT = 3.5, LONG = 8.2; // seconds a photo stays, at least and as a rule at most

/** What is known of a song around the place that is heard, asked for about once a second; `fresh` is called when there is more. */
const listener = (outline, fresh) => {
  let asked = -1e9, asking = false, song = null;
  return f => {
    const now = performance.now();
    if (!asking && now - asked > 900 && f.reading) {
      asking = true; asked = now;
      outline({ reading: f.reading, place: f.place }).then(o => { if (o) { song = o; fresh(o); } }, () => {}).finally(() => { asking = false; });
    }
    return song?.reading === f.reading ? song : null;
  };
};

/**
 * When the photos of a slideshow change: every four to six seconds or so, always a whole number of bars, and so that a new
 * part of the song begins with a new photo. `length` tells how long the song is, `lead` how many seconds before the beat
 * a change has to begin.
 */
export const slides = (outline, { length = () => 0, lead = 0 }) => {
  let song = null, reading = 0, last = 0, place = 0, next = null;
  const listen = listener(outline, () => { if (next && next.at - place > 1.5 + lead) next = null; });
  /** What a photo that stays this long costs, next to the usual time. */
  const cost = (stays, usual) => stays < SHORT ? 9 : 1.6 * Math.abs(Math.log2(stays / usual)) ** 1.3 + 3 * Math.max(0, stays - LONG);
  const planned = f => {
    const soon = Math.max(place + lead + .05, last + SHORT), end = (length() || Infinity) - 4, want = mix(5.6, 4.4, f.energy);
    // The last photo of a song waits for the next one, which brings another.
    if (end < soon) return { at: Infinity, until: end + 4 };
    const near = song?.bars.filter(b => Math.abs(b.at - place) < 20) ?? [], gaps = near.slice(1).map((b, i) => b.at - near[i].at).sort((a, b) => a - b);
    // One, two, four or eight bars, whichever is about five seconds. Threes would soon fall beside the lines of the music.
    let usual = gaps[gaps.length >> 1] || want;
    if (gaps.length) { while (usual < 3.6) usual *= 2; while (usual > 7.2) usual /= 2; }
    // Where it may change, and what for. Where no bar is known, the music may still turn, or something is struck hard.
    const places = [], free = at => at > soon && at < end, lone = at => !song.bars.some(b => Math.abs(b.at - at) < 3);
    if (song) {
      for (const b of song.bars) if (free(b.at)) places.push({ at: b.at, worth: 2.2 * b.new + b.four + .45 * b.two });
      for (const t of song.turns) if (free(t.at) && lone(t.at)) places.push({ at: t.at, worth: 1.6 });
      for (const [at, strength] of song.hits) if (free(at) && strength > .55 && lone(at)) places.push({ at, worth: .4 * strength - .4 });
      places.sort((a, b) => a.at - b.at);
    }
    // The best row of changes as far as the song is known. Only the first of them is used, and by the next time more is known.
    places.forEach((p, i) => {
      p.sum = p.worth - cost(p.at - last, usual); p.first = p;
      for (let k = i - 1; k >= 0 && p.at - places[k].at < 12; k--) { const sum = places[k].sum + p.worth - cost(p.at - places[k].at, usual); if (sum > p.sum) { p.sum = sum; p.first = places[k].first; } }
    });
    const best = places.filter(p => p.at > places.at(-1).at - usual * 1.05).reduce((a, p) => p.sum > (a?.sum ?? -1e9) ? p : a, null)?.first;
    // Where nothing in the music stands out, the time alone has to do.
    const plain = Math.max(soon, last + usual);
    return { at: best && best.at < Math.max(plain, last + LONG) + 2 ? best.at : Math.min(plain, end) };
  };
  return {
    /** Seconds until the next change, as far as that is known. */
    get left() { return next ? (next.until ?? next.at) - place : null; },
    /** The picture has changed on its own; count from here. */
    now() { last = place; next = null; },
    /** Whether the next photo has to begin to come now. When none is `ready`, it comes at the next good place. */
    frame(f, ready = true) {
      // Another song or another place in this one: what was planned is off, but the photo keeps the time it has had.
      const other = reading && f.reading !== reading, before = place, shown = before - last;
      place = f.place; reading = f.reading; song = listen(f);
      if (other || Math.abs(place - before) > 1.5) {
        next = null; last = place - shown;
        if (!other || place > 3 || shown < SHORT || !ready) return false;
        last = place;
        return true;
      }
      if (!f.playing) return false;
      next ??= planned(f);
      if (place < next.at - lead - SCREEN) return false;
      if (ready) last = next.at;
      next = null;
      return ready;
    },
  };
};

/**
 * For a picture that moves with the music: its beats, and when it should become another one. `rest` tells for a liveliness
 * how many seconds nothing changes, `floor` how many are enough for a big moment, and `length` how long the song is.
 */
export const moments = (outline, { rest: resting, floor, length = () => 0 }) => {
  let song = null, reading = 0, last = 0, place = 0, next = null, opening = null, big = -1e9, struck = -1e9;
  const level = (from, to) => { const l = song.loud.slice(Math.max(0, Math.round((from - song.from) / song.step)), Math.max(1, Math.round((to - song.from) / song.step))); return l.length ? sum(l) / l.length : -70; };
  const listen = listener(outline, o => { song = prepare(o); if (next && next.at - place > 1.5) next = null; });
  /** Adds the places where something may happen: the beats, and the hard hits where there is no beat. */
  const prepare = o => {
    const beats = o.beats.map(([at, strength, first]) => ({ at, strength, first })), near = at => beats.some(b => Math.abs(b.at - at) < 1.3);
    const hits = o.hits.filter(([at, strength]) => strength > .55 && !near(at)).map(([at, strength]) => ({ at, strength }));
    o.strokes = [...beats, ...hits].sort((a, b) => a.at - b.at);
    // A turn is heard where the new bar begins, even if something louder is struck beside it.
    for (const t of o.turns) { const bar = beats.filter(b => b.first && Math.abs(b.at - t.at) < .7).sort((a, b) => Math.abs(a.at - t.at) - Math.abs(b.at - t.at))[0] ?? beats.find(b => Math.abs(b.at - t.at) < .25); if (bar) t.at = bar.at; }
    return o;
  };
  const planned = f => {
    const rest = resting(f.energy), soon = place + .05, from = Math.max(soon, last + rest), late = Math.max(soon + 4, last + rest * 2), end = length() || Infinity;
    // Where nothing in the music stands out. It counts from the last change, so asking again does not put it off.
    const plain = Math.max(from, last + rest * 1.4);
    const turn = t => ({ at: t.at, what: t === opening ? 'opens' : t.lift < -5 ? 'sinks' : 'turns' });
    if (song?.reading !== f.reading) { opening = null; return { at: plain, what: 'step' }; }
    // The big moment: it gets much louder and stays near the loudest of the song, and the last one is a while ago.
    opening = song.turns.find(t => t.at > Math.max(soon, last + floor - .05) && t.lift > 3.5 && t.at - big > 30 && level(t.at, t.at + 4) > f.loudest - 5) ?? null;
    // What would leave too little time until the big moment, or until the next song begins, waits for it.
    if (opening && opening.at < from + rest) return turn(opening);
    if (end < from + rest) return { at: Infinity, until: end };
    const free = at => at > from - .05 && at < late && !(opening && at > opening.at - rest) && at < end - rest;
    // Music is made of four and eight bars. They are counted from where it last turned, or from the last change.
    const bars = song.strokes.filter(b => b.first), turns = song.turns.filter(t => free(t.at)), zero = at => bars.findIndex(b => Math.abs(b.at - at) < .1);
    const worth = (b, i) => {
      if (turns.some(t => Math.abs(t.at - b.at) < .1)) return 2;
      const start = [...song.turns.filter(t => t.at < b.at).map(t => zero(t.at)), zero(last)].filter(k => k >= 0), n = start.length ? i - Math.max(...start) : 1;
      return n % 8 ? n % 4 ? n % 2 ? 0 : .3 : .7 : 1;
    };
    const best = bars.map((b, i) => [b, free(b.at) ? worth(b, i) + .2 * b.strength - .6 * (b.at - from) / rest : -9]).reduce((a, b) => b[1] > a[1] ? b : a, [null, -9])[0];
    const here = turns.find(t => !best || Math.abs(t.at - best.at) < .1);
    if (here) return turn(here);
    // Without bars the hardest hit has to do, and without that the time alone.
    const at = best?.at ?? song.strokes.filter(b => free(b.at) && b.at < from + rest * .6).reduce((a, b) => b.strength > (a?.strength ?? 0) ? b : a, null)?.at ?? Math.min(plain, end - rest, (opening?.at ?? Infinity) - rest);
    return { at, what: 'step' };
  };
  return {
    /** Seconds until the next change, as far as that is known. */
    get left() { return next ? (next.until ?? next.at) - place : null; },
    /** The picture has changed on its own; count from here. */
    now() { last = place; next = null; },
    /**
     * What this frame brings. `stroke`: a beat is struck now, with its strength and whether a bar begins.
     * `change`: now the picture should be another one, because of a step, or because the music opens, turns or sinks.
     */
    frame(f) {
      listen(f);
      // Another song or another place in this one: what was planned is off, but the photo keeps the time it has had.
      const other = reading && f.reading !== reading, before = place, shown = before - last;
      place = f.place; reading = f.reading;
      if (other || Math.abs(place - before) > 1.5) {
        struck = place; next = opening = null; big = -1e9; last = place - shown;
        if (other && place < 3 && shown >= floor) { last = place; return { change: { what: 'begins' } }; }
        return {};
      }
      if (!f.playing) return {};
      const out = {}, passed = at => at - SCREEN > before && at - SCREEN <= place;
      if (song?.reading === f.reading) {
        // More than three in a second would only flicker, so of a quick beat every other one counts.
        const now = song.strokes.find(b => passed(b.at));
        if (now && now.strength > 0 && now.at - struck > .32) { out.stroke = now; struck = now.at; }
      }
      next ??= planned(f);
      if (place >= next.at - SCREEN) { out.change = { what: next.what }; if (next.what === 'opens') big = next.at; last = next.at; next = planned(f); }
      return out;
    },
  };
};

/** What jumps up when something is struck and dies away: at once there, gone after `fall` seconds. */
export const fading = (value, f, fall) => value * Math.exp(-f.step / fall);

// ---- Light

/** A picture in which light is added up as light. It becomes the numbers of a screen only at the end, so photos keep their colours. */
export const screen = ({ gl, keep, program, target, fill }) => {
  const last = program(null, `in vec2 uv; out vec4 o; uniform sampler2D t; uniform float seed;
void main() {
  vec3 x = clamp(texture(t, uv).rgb, 0., 1.);
  x = mix(x * 12.92, 1.055 * pow(x, vec3(1. / 2.4)) - .055, step(.0031308, x));
  o = vec4(x + (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233)) + seed) * 43758.5453) - .5) / 255., 1);
}`);
  const none = keep('VertexArray', gl.createVertexArray()), scene = target();
  let back = [0, 0, 0];
  return {
    /** Behind the photos it is nearly black, with a breath of their colour. */
    begin(f, photos) {
      const to = [0, 1, 2].map(i => photos.length ? sum(photos.map(p => p.colour[i])) / photos.length * .01 : 0);
      back = back.map((v, i) => v + (to[i] - v) * (1 - Math.exp(-f.step / 1.5)));
      scene.size(f.width, f.height).into();
      gl.clearColor(...back, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.BLEND); gl.bindVertexArray(none);
    },
    end(f) {
      gl.disable(gl.BLEND); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, f.width, f.height);
      last({ t: scene.texture, seed: f.time % 10 }); fill();
    },
  };
};

/** How high photos are loaded: as many points as the whole screen has, for the small picture may grow to that at any moment. */
export const tall = () => between(Math.round(points() / 60) * 60, 1080, 2160);
const points = () => Math.min(window.screen.width, window.screen.height) * devicePixelRatio;

/** Places a photo; `at` goes from -1 to 1 over it, and `place` is [middle x, middle y, width, height] where the picture is 1 high. */
export const placed = `#version 300 es
precision highp float;
uniform vec4 place; uniform vec2 size; out vec2 at;
void main() {
  at = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2. - 1.;
  at *= 1. + 2. / (place.zw * size.y); // a pixel more, for a smooth edge
  gl_Position = vec4((place.xy + at * place.zw * .5) * 2. * vec2(size.y / size.x, 1), 0, 1);
}`;
/** For the fragment: `edge` is 1 on the photo and 0 beside it. */
export const pinned = `uniform sampler2D t; uniform vec4 place; uniform vec2 size;
float edge(vec2 at) { vec2 p = place.zw * size.y * .5, q = abs(at) * p - p; return clamp(.5 - max(q.x, q.y), 0., 1.); }
`;
