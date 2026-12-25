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
const ease = (dt, seconds) => 1 - Math.exp(-dt / seconds);

export const follow = ask => {
  const store = new Float32Array(KEEP), re = new Float32Array(SIZE), im = new Float32Array(SIZE);
  const raw = new Float32Array(BANDS), bands = new Float32Array(BANDS), wave = new Float32Array(WAVE);
  let reading = 0, begin = 0, end = 0, playing = false;
  let place = 0, since = 0, asked = 0, busy = false; // the clock: this place in the song, at that moment
  let peak = .02, loud = .02, slow = 0, rest = 0, level = 0, beat = 0, quiet = 0;
  const at = now => place + (playing ? (now - since) / 1000 : 0);

  const take = (buffer, sent) => {
    const now = performance.now(), head = new Float64Array(buffer, 0, 4), data = new Int16Array(buffer, 32);
    const fresh = head[0] !== reading, was = at(now);
    playing = !!head[1];
    const is = head[2] + (playing ? (now - sent) / 2000 : 0), off = is - was;
    // Small differences are taken up slowly, so the picture never stutters.
    place = fresh || Math.abs(off) > .06 || !playing ? is : was + off * .15;
    since = now;
    if (!data.length) return;
    if (fresh || head[3] !== end) begin = head[3];
    reading = head[0];
    for (let i = 0; i < data.length; i++) store[head[3] + i & KEEP - 1] = data[i] / 32768;
    end = head[3] + data.length;
    begin = Math.max(begin, end - KEEP);
  };

  const poll = now => {
    if (busy || now - asked < 100) return;
    busy = true; asked = now;
    const here = at(now) * RATE; // nothing kept counts when the place is outside of it
    ask({ reading, after: here >= begin && here <= end + RATE ? end : 0 }).then(b => take(b, asked), () => {}).finally(() => { busy = false; });
  };

  return {
    /** What is heard at this moment. The same object is filled again for every frame. */
    frame(now, dt, out) {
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
      // Quiet and loud records fill the picture alike; silence stays silent.
      peak = Math.max(.012, high, peak * Math.exp(-dt / 7));
      let sum = 0, bass = 0, mid = 0, treble = 0, low = 0;
      for (let b = 0; b < BANDS; b++) {
        const v = Math.min(1, Math.max(0, 1 + Math.log10(raw[b] / peak + 1e-6) / 1.9)) ** 1.6;
        bands[b] += (v - bands[b]) * ease(dt, v > bands[b] ? .018 : .16);
        sum += bands[b];
        if (b < 14) { bass += bands[b] / 14; low += v / 14; } else if (b < 42) mid += bands[b] / 28; else treble += bands[b] / 22;
      }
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
      loud = Math.max(.02, swing, loud * Math.exp(-dt / 4));
      for (let i = 0; i < WAVE; i++) wave[i] += (get(start + i) / loud - wave[i]) * ease(dt, .004);
      quiet = playing ? 0 : quiet + dt;
      return Object.assign(out, { bands, wave, bass, mid, treble, level, beat, quiet, playing, heard: there, place: at(now) });
    },
  };
};
