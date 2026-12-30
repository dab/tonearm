// One of the listener's own photos at a time, filling all of the picture, while the camera slowly moves closer, moves away
// or glides along. It keeps one speed and does not follow the music. The music only decides when the next photo comes.
import { album, between, ease, mix, pinned, placed, screen, slides, tall } from './photos.js';

const GAP = .008, FADE = .8; // between two photos side by side; seconds in which one takes the place of another

/** The part of a photo that a room of this shape shows when it is filled: [of its width, of its height]. */
const part = (shape, room) => room > shape ? [1, shape / room] : [room / shape, 1];

/**
 * Where the camera begins and ends, each as [middle x, middle y, closeness]; the photo is 1 wide and 1 high around 0,
 * and at closeness 1 it just fills the room. `ahead` is how many seconds there are for it.
 */
export const route = ({ kind, way, far, eye }, shape, room, ahead) => {
  const [w, h] = part(shape, room), at = (x, y, z) => [[x, w], [y, h]].map(([v, p]) => between(v, (p / z - 1) / 2, (1 - p / z) / 2)).concat(z);
  const spot = eye.map(v => v / 2);
  if (kind !== 'along') { const wide = at(spot[0] * .3, spot[1] * .3, 1.02), close = at(...spot, 1.02 * far); return kind === 'in' ? [wide, close] : [close, wide]; }
  // Along the side on which more of it is hidden, and not faster than the eye likes to follow.
  const z = mix(1.08, far, .4), free = [1 - w / z, 1 - h / z], tilt = free[1] / h > free[0] / w * room, k = tilt ? 1 : 0;
  const go = Math.min(free[k], (tilt ? .045 : .03) * ahead * [w, h][k] / z), middle = between(spot[k], (go - free[k]) / 2, (free[k] - go) / 2);
  const end = (side, z) => tilt ? at(spot[0] * .6, middle + side * go / 2, z) : at(middle + side * go / 2, spot[1] * .6, z);
  return [end(-way, z), end(way, z * mix(1.03, far, .25))];
};
/** The camera on its way, 0 to 1. What it moves towards stays in its place meanwhile. */
export const along = ([a, b], s) => { const z = a[2] * (b[2] / a[2]) ** s, k = Math.abs(a[2] - b[2]) < 1e-4 ? s : (1 / z - 1 / a[2]) / (1 / b[2] - 1 / a[2]); return [mix(a[0], b[0], k), mix(a[1], b[1], k), z]; };

export default (kit, { photos, photo, outline, length }) => {
  const { gl, program } = kit;
  const print = program(placed, `in vec2 at; out vec4 o;
${pinned}uniform vec3 view; uniform vec2 seen; uniform float there;
// Enlarged, a photo would look soft: this looks at more of its points around each place (Catmull-Rom).
vec3 sharp(vec2 uv) {
  vec2 n = vec2(textureSize(t, 0)), p = uv * n, m = floor(p - .5) + .5, f = p - m;
  vec2 a = f * (-.5 + f * (1. - .5 * f)), b = 1. + f * f * (-2.5 + 1.5 * f), c = f * (.5 + f * (2. - 1.5 * f)), d = f * f * (-.5 + .5 * f), e = b + c;
  vec2 u = (m - 1.) / n, v = (m + c / e) / n, w = (m + 2.) / n;
  vec4 s = vec4(textureLod(t, v, 0.).rgb, 1) * e.x * e.y + vec4(textureLod(t, vec2(v.x, u.y), 0.).rgb, 1) * e.x * a.y + vec4(textureLod(t, vec2(v.x, w.y), 0.).rgb, 1) * e.x * d.y
    + vec4(textureLod(t, vec2(u.x, v.y), 0.).rgb, 1) * a.x * e.y + vec4(textureLod(t, vec2(w.x, v.y), 0.).rgb, 1) * d.x * e.y;
  return max(s.rgb / s.a, 0.);
}
void main() {
  vec2 s = vec2(.5 + view.x, .5 - view.y) + at * vec2(.5, -.5) * seen / view.z, n = vec2(textureSize(t, 0));
  vec3 c = fwidth(s.x) * n.x < 1. ? sharp(s) : texture(t, s, -.6).rgb;
  o = vec4(c, 1) * edge(at) * there;
}`);
  const picture = screen(kit);
  let shots = [], room = 1.6, glide = null, count = 0, side = 1, pace = 1;
  const last = () => shots.at(-1);
  // The camera always moves, so new photos only wait until one has taken the place of another.
  const shelf = album(kit, { photos, photo }, () => shots.flatMap(s => s.photos), () => shots.length > 1);
  // Half of the new photo is there on the beat: a picture that only begins to change then looks late.
  const song = slides(outline, { length, lead: FADE / 2 });

  /** Standing photos are shown in twos where the picture is wide: alone, only a strip of one would be seen. */
  const strip = photo => photo.shape < room * .5;
  const change = () => {
    const one = shelf.take(), two = strip(one) ? shelf.take(strip) : null, [w, h] = part(one.shape, room);
    // A photo of quite another shape than the picture has to be travelled along. The others take turns.
    const kind = Math.max(1 / w, 1 / h) > 1.45 ? 'along' : ['in', 'along', 'out', 'along'][count++ % 4], ahead = between(song.left ?? 5, 4, 26) + FADE;
    side = -side;
    // It ends where there is something to see.
    const way = Math.abs(one.eye[h < w ? 1 : 0]) > .08 ? Math.sign(one.eye[h < w ? 1 : 0]) : h < w ? 1 : side;
    shots.push({ photos: [one, two].filter(Boolean), kind, way, far: between(1 + .014 * ahead, 1.07, 1.32), ahead, on: 0, speed: 1 / ahead, there: 0 });
  };

  return f => {
    const wide = f.wide ?? f.width / f.height;
    if (Math.abs(wide - (glide?.to ?? room)) > .001) { if (f.glide && !f.still && shots.length) glide = { from: room, to: wide, now: 0, time: f.glide }; else { room = wide; glide = null; } }
    if (glide) { glide.now = Math.min(1, glide.now + f.step / glide.time); room = mix(glide.from, glide.to, ease(glide.now)); if (glide.now === 1) glide = null; }
    shelf.load(Math.min(2592, tall() * 1.2)); // it comes closer
    // While one is still coming, the next one waits.
    const due = song.frame(f, shelf.ready > 0 && shots.length === 1);
    if (!shots.length) { if (shelf.ready) { change(); song.now(); } } else if (due) change();
    pace += ((f.playing ? 1 : 0) - pace) * (1 - Math.exp(-f.step / .4)); // it comes to rest when the music is paused
    for (const s of shots) {
      s.there = Math.min(1, s.there + f.step / FADE);
      // When the next photo has to wait longer than it seemed, the camera takes its time, so that it never stands.
      if (s === last() && song.left !== null) s.speed += (between((1 - s.on) / Math.max(2, song.left + FADE), .25 / s.ahead, 1 / s.ahead) - s.speed) * (1 - Math.exp(-f.step / 2));
      s.on = Math.min(1, s.on + s.speed * pace * f.step);
    }
    // What a new photo covers is no longer needed.
    if (last()?.there === 1) shots = shots.slice(-1);

    picture.begin(f, last()?.photos ?? []);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const s of shots) {
      const n = s.photos.length, w = (room - GAP * (n - 1)) / n;
      s.photos.forEach((p, i) => {
        // The second of two goes the other way.
        const [x, y, z] = along(route({ ...s, way: i ? -s.way : s.way, eye: p.eye }, p.shape, w, s.ahead), f.still ? .5 : s.on);
        print({ t: p.slot, place: [(i - (n - 1) / 2) * (w + GAP), 0, w, 1], size: [f.width, f.height], view: [x, y, z], seen: part(p.shape, w), there: s.there * s.there * (3 - 2 * s.there) });
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      });
    }
    picture.end(f);
    f.busy = shots.length > 1 || !!glide || (!shots.length && !shelf.none);
  };
};
