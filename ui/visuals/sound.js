// Follows the music: keeps the samples around the place that is heard, and turns them into
// numbers to draw with. The samples come early, so nothing here lags behind the sound.

const RATE = 22050, KEEP = 1 << 17, SIZE = 2048;
export const BANDS = 64, WAVE = 512;

// A plain FFT, in place. `re` and `im` hold SIZE numbers each.
const cos = new Float32Array(SIZE / 2), sin = new Float32Array(SIZE / 2), hann = new Float32Array(SIZE), swap = new Uint16Array(SIZE);
for (let i = 0; i < SIZE / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / SIZE); sin[i] = Math.sin(2 * Math.PI * i / SIZE); }
for (let i = 0; i < SIZE; i++) { hann[i] = .5 - .5 * Math.cos(2 * Math.PI * i / SIZE); swap[i] = swap[i >> 1] >> 1 | (i & 1 ? SIZE / 2 : 0); }
const fft = (re, im) => {
  for (let i = 0; i < SIZE; i++) { const j = swap[i]; if (j > i) { const t = re[i]; re[i] = re[j]; re[j] = t; } }
  for (let half = 1; half < SIZE; half *= 2) for (let i = 0, step = SIZE / 2 / half; i < SIZE; i += 2 * half) for (let k = 0; k < half; k++) {
    const a = i + k, b = a + half, c = cos[k * step], s = sin[k * step], x = re[b] * c + im[b] * s, y = im[b] * c - re[b] * s;
    re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
  }
};
// Bands are evenly spaced to the ear, from 35 Hz to 10.5 kHz.
const edge = i => 35 * 300 ** (i / BANDS) * SIZE / RATE;
const between = (v, low, high) => Math.min(high, Math.max(low, v));
const ease = (dt, seconds) => 1 - Math.exp(-dt / seconds);

export const follow = ask => {
  const store = new Float32Array(KEEP), re = new Float32Array(SIZE), im = new Float32Array(SIZE);
  const total = new Float64Array(KEEP); // total: power added up, so any stretch is measured at once
  const raw = new Float32Array(BANDS), now64 = new Float32Array(BANDS), then64 = new Float32Array(BANDS), bands = new Float32Array(BANDS), wave = new Float32Array(WAVE);
  let reading = 0, begin = 0, end = 0, playing = false;
  let place = 0, since = 0, asked = 0, busy = false; // the clock: this place in the song, at that moment
  let peak = .02, reach = .02, crest = 1, spread = 1, slow = 0, rest = 0, level = 0, beat = 0, quiet = 0;
  let sum = 0, top = 0, wanted = 0, known = 0, loud = 1, energy = .5, stir = .3, tick = 0;
  const at = now => place + (playing ? (now - since) / 1000 : 0);

  const take = (buffer, sent) => {
    const now = performance.now(), head = new Float64Array(buffer, 0, 5), data = new Int16Array(buffer, 40);
    const fresh = head[0] !== reading, was = at(now);
    playing = !!head[1];
    const is = head[2] + (playing ? (now - sent) / 2000 : 0), off = is - was;
    // Small differences are taken up slowly, so the picture never stutters.
    place = fresh || Math.abs(off) > .06 || !playing ? is : was + off * .15;
    since = now;
    if (fresh) known = 0;
    wanted = head[4];
    if (!data.length) return;
    if (fresh || head[3] !== end) begin = head[3];
    reading = head[0];
    for (let i = 0; i < data.length; i++) { const at = head[3] + i & KEEP - 1, v = data[i] / 32768; store[at] = v; total[at] = sum += v * v; }
    end = head[3] + data.length;
    begin = Math.max(begin, end - KEEP);
  };

  const poll = now => {
    if (busy || now - asked < 100) return;
    busy = true; asked = now;
    const here = at(now) * RATE; // nothing kept counts when the place is outside of it
    ask({ reading, after: here >= begin && here <= end + RATE ? end : 0 }).then(b => take(b, asked), () => {}).finally(() => { busy = false; });
  };

  /** The mean power around a place, in decibels. It looks ahead as far as back, so it is never late. */
  const power = (middle, seconds) => {
    const from = Math.max(begin, Math.round(middle - seconds * RATE)), to = Math.min(end - 1, Math.round(middle + seconds * RATE));
    return playing && to > from + 500 ? 10 * Math.log10(Math.max(1e-10, (total[to & KEEP - 1] - total[from & KEEP - 1]) / (to - from))) : -100;
  };

  return {
    /** What is heard at this moment. The same object is filled again for every frame. */
    frame(now, dt, out, even) {
      poll(now);
      const middle = Math.round(at(now) * RATE), from = middle - SIZE / 2, there = playing && from >= begin && middle + SIZE / 2 <= end;
      const get = i => playing && i >= begin && i < end ? store[i & KEEP - 1] : 0;
      raw.fill(0);
      let high = 0;
      if (there || playing) {
        for (let i = 0; i < SIZE; i++) { re[i] = get(from + i) * hann[i]; im[i] = 0; }
        fft(re, im);
        const size = i => Math.hypot(re[i], im[i]);
        for (let b = 0; b < BANDS; b++) {
          const lo = edge(b), hi = edge(b + 1);
          let v = 0;
          if (hi - lo < 1.5) { const i = Math.floor(lo), t = lo - i; v = size(i) * (1 - t) + size(i + 1) * t; }
          else for (let i = Math.floor(lo); i < hi; i++) v = Math.max(v, size(i));
          raw[b] = v * 4 / SIZE * (1 + b / 9); // high notes carry less energy, yet are heard as well
          high = Math.max(high, raw[b]);
        }
      }
      // How loud it is, next to the loudest part of this song: a quiet song fills the picture as well
      // as a loud one, but its verse stays smaller than its chorus. Ten decibels less sound half as loud.
      // The chorus as a whole counts as full, not only its loudest moment: hence the 1.5.
      known += dt;
      top += (wanted - top) * (known < 3 ? 1 : ease(dt, 6));
      loud += ((even ? 1 : between(2 ** ((power(middle, .3) - top + 1.5) / 10), 0, 1.1)) - loud) * ease(dt, .1);
      // The bands and the wave show the shape of the sound, whatever its loudness.
      const near = Math.max(.003, 10 ** (power(middle, 1) / 20));
      crest = Math.max(1, high / near, crest * Math.exp(-dt / 7));
      peak = Math.max(.012, high, peak * Math.exp(-dt / 7));
      const full = even ? peak : crest * near;
      let sum = 0, sharp = 0, bass = 0, mid = 0, treble = 0, low = 0;
      for (let b = 0; b < BANDS; b++) {
        const v = Math.min(1, Math.max(0, 1 + Math.log10(raw[b] / full + 1e-6) / 1.9)) ** 1.6;
        bands[b] += (v - bands[b]) * ease(dt, v > bands[b] ? .018 : .16);
        now64[b] = v;
        sum += bands[b];
        if (b < 14) { bass += bands[b] / 14; low += v / 14; } else if (b < 42) mid += bands[b] / 28; else treble += bands[b] / 22;
      }
      // How lively it is: how much starts anew each moment, how bright it sounds, and how loud.
      tick += dt;
      if (tick > .04) {
        for (let b = 0; b < BANDS; b++) { sharp += Math.max(0, now64[b] - then64[b]) / BANDS; then64[b] = now64[b]; }
        stir += (sharp / tick - stir) * ease(tick, 2.5); tick = 0;
      }
      energy += ((even ? .5 : between(.83 * (stir - .12) + .3 * loud - .05, 0, 1)) - energy) * ease(dt, .8);
      // A beat: the low notes jump above their own average.
      slow += (low - slow) * ease(dt, .35);
      rest -= dt;
      beat *= Math.exp(-dt / .28);
      if (low - slow > .13 && rest < 0) { beat = 1; rest = .22; }
      level += (sum / BANDS - level) * ease(dt, .25);
      // The wave starts where it rises through zero, so it stands still on a steady note.
      let start = middle - WAVE / 2, swing = 0;
      for (let i = 0; i < 400; i++) if (get(start - i - 1) < 0 && get(start - i) >= 0) { start -= i; break; }
      for (let i = 0; i < WAVE; i++) swing = Math.max(swing, Math.abs(get(start + i)));
      reach = Math.max(.02, swing, reach * Math.exp(-dt / 4));
      spread = Math.max(1, swing / near, spread * Math.exp(-dt / 4));
      const tall = even ? reach : spread * near;
      for (let i = 0; i < WAVE; i++) wave[i] += (get(start + i) / tall - wave[i]) * ease(dt, .004);
      quiet = playing ? 0 : quiet + dt;
      return Object.assign(out, { bands, wave, bass, mid, treble, level, loud, energy, beat, quiet, playing, heard: there, place: at(now) });
    },
  };
};
