// A stand-in for a Plex server, for development: made-up albums with quiet
// generated tones. Usage: node tools/test-server.mjs [port, 0 for a free one]
import http from 'node:http';

const TOKEN = 'test-token';
const words = ['Harbour', 'Lantern', 'Slow Rivers', 'Paper Moon', 'North Room', 'Small Hours', 'Glass Garden', 'Long Division', 'Tidewater', 'Open Field'];
const artists = ['Ada Winter', 'The Low Tides', 'Marsh & Vale', 'Quiet Engines', 'Ólafur Bech', 'Nine Lamps'];
const albums = Array.from({ length: 60 }, (_, i) => ({
  ratingKey: String(100 + i), title: i === 7 ? 'A Very Long Album Title That Keeps Going Well Past the Edge of Its Cover' : `${words[i % 10]}${i > 9 ? ' ' + (1 + Math.floor(i / 10)) : ''}`,
  parentTitle: artists[i % 6], year: 1970 + i % 50, addedAt: 1700000000 + (i * 7919) % 100000, thumb: `/library/metadata/${100 + i}/thumb/1`,
}));
// Untidy ones, as in real libraries: a lesser version, one without a title and one with damaged files.
albums.push({ ...albums[1], ratingKey: '160' }, { ...albums[4], ratingKey: '161', title: '[Unknown Album]' }, { ...albums[3], ratingKey: '162', title: 'Broken Bells', thumb: undefined });
const genres = ['Jazz', 'Électronique, Dance', 'Pop/Rock', null, 'Classical'];
albums.forEach((a, i) => { a.parentRatingKey = String(1 + artists.indexOf(a.parentTitle)); if (genres[i % 5]) a.Genre = [{ tag: genres[i % 5] }]; });
let changed = 1;
// Playlists, kept in memory. Ids of places in a playlist begin at 900.
let spot = 900;
const playlists = [{ id: '501', title: 'Sunday Slow', about: 'Quiet things for a slow day.\n'.repeat(9), songs: [[1, 1], [2, 2], [3, 3]].map(x => [spot++, x]) }, { id: '502', title: 'Everything', smart: true, songs: [[5, 1]].map(x => [spot++, x]) }];
const songsOf = uri => uri.split('/').pop().split(',').map(id => [Math.floor((id - 10000) / 100), id % 100]);
const listed = p => ({ ratingKey: p.id, title: p.title, summary: p.about ?? '', smart: !!p.smart, leafCount: p.songs.length, duration: 8000 * p.songs.length, composite: `/playlists/${p.id}/composite/1` });
const formats = process.env.LONG ? Array(3).fill([44100, 16]) : [[44100, 16], [96000, 24], [48000, 24]]; // long ones would take too long to make in fine formats
// Songs by somebody else than the album: one by an artist of the library, one by nobody it knows.
const guests = { '2/4': 'Nine Lamps', '2/5': 'Marsh & Vale feat. Somebody' };
const track = (a, n, detail) => {
  const damaged = a === 62 && n > 3;
  const [rate, bits] = formats[a % 3], album = albums[a];
  return {
    ratingKey: String(10000 + a * 100 + n), title: `Part ${n}`, index: n, parentIndex: 1, duration: damaged ? undefined : LENGTH * 1000,
    parentRatingKey: album.ratingKey,
    parentTitle: album.title, grandparentTitle: album.parentTitle, originalTitle: guests[`${a}/${n}`], thumb: album.thumb,
    Media: [{ audioCodec: damaged ? undefined : 'pcm', Part: [{ file: `/music/Shop/${album.title === '[Unknown Album]' ? 'Blue Cellar Tapes' : album.title}/CD 1/${n}.wav`, size: rate * bits * LENGTH / 8, key: `/library/parts/${a}/${n}/file.wav`, ...(detail && { Stream: [{ streamType: 2, bitDepth: bits, samplingRate: rate }] }) }] }],
  };
};
// Something with a beat, a bass, chords and hats, to look at the visualizers with (MUSIC=1).
// With LONG=1 a song takes a minute and has a shape: calm, more from 12 s, it opens up at 30, sinks at 45 and is full again at 54.
const LENGTH = process.env.LONG ? 60 : 8;
const parts = t => !process.env.LONG || t >= 54 ? [1, 1, 1] : t < 12 ? [0, .35, 0] : t < 30 ? [0, .35, (t - 12) / 40] : t < 45 ? [1, 1, 1] : [0, .3, 0]; // drum and bass, chords, hats
const music = (t, n) => {
  const beat = t * 2 % 1, half = t * 4 % 1, eighth = Math.floor(t * 4), tone = f => Math.sin(2 * Math.PI * f * t), root = [55, 65.4, 49, 73.4][Math.floor(t / 2) % 4] * (1 + (n % 3) / 12);
  const kick = Math.sin(2 * Math.PI * (45 * beat / 2 + 9 * (1 - Math.exp(-beat * 18)))) * Math.exp(-beat * 6);
  const lead = [4, 5, 6, 8, 6, 5, 9, 8][eighth % 8] * root * 2, chord = (tone(root * 4) + tone(root * 5) + tone(root * 6)) / 3;
  const [low, mid, high] = parts(t);
  return low * (.45 * kick + .2 * tone(root) + .1 * tone(root * 2)) + mid * (.1 * chord + .12 * tone(lead) * Math.exp(-half * 3) + .05 * tone(lead * 3) * Math.exp(-half * 5)) + high * .06 * (Math.random() * 2 - 1) * Math.exp(-((t * 4 + .5) % 1) * 14);
};
// Making one takes a while, and players ask for the same song many times, so the last ones are kept.
const made = new Map();
const wav = (a, n) => {
  const name = `${a}/${n}`;
  if (!made.has(name)) { if (made.size > 30) made.delete(made.keys().next().value); made.set(name, make(a, n)); }
  return made.get(name);
};
const make = (a, n) => {
  const [rate, bits] = formats[a % 3], B = bits / 8, frames = rate * LENGTH, size = frames * 2 * B, b = Buffer.alloc(44 + size);
  b.write('RIFF', 0); b.writeUInt32LE(36 + size, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2 * B, 28); b.writeUInt16LE(2 * B, 32); b.writeUInt16LE(bits, 34); b.write('data', 36); b.writeUInt32LE(size, 40);
  if (process.env.SILENT) return b;
  const peak = 0.01 * 2 ** (bits - 1);
  for (let i = 0; i < frames; i++) {
    const v = Math.round(process.env.MUSIC ? 0.6 * 2 ** (bits - 1) * music(i / rate, n) : peak * Math.sin(2 * Math.PI * 110 * n * i / rate));
    b.writeIntLE(v, 44 + i * 2 * B, B); b.writeIntLE(v, 44 + i * 2 * B + B, B);
  }
  return b;
};
const cover = id => {
  const h = id * 47 % 360, k = id % 3;
  const shape = [`<circle cx="150" cy="170" r="90" fill="hsl(${h + 40} 70% 62%)"/>`, `<path d="M0 220 150 70 300 220V300H0Z" fill="hsl(${h + 30} 60% 60%)"/>`, `<rect x="60" y="60" width="90" height="180" fill="hsl(${h + 50} 65% 65%)"/><rect x="150" y="120" width="90" height="120" fill="hsl(${h + 180} 45% 55%)"/>`][k];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300" width="600" height="600"><rect width="300" height="300" fill="hsl(${h} 50% 32%)"/>${shape}</svg>`;
};

let refuse = false;
http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x'), p = u.pathname;
  const json = c => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ MediaContainer: c })); };
  if (p === '/identity') return json({ machineIdentifier: 'test' });
  if (q.headers['x-plex-token'] !== TOKEN) { r.statusCode = 401; return r.end(); }
  let m;
  if (p === '/playlists' && q.method === 'POST') { const n = { id: String(503 + playlists.length), title: u.searchParams.get('title'), songs: songsOf(u.searchParams.get('uri')).map(x => [spot++, x]) }; playlists.push(n); return json({ Metadata: [listed(n)] }); }
  if (p === '/playlists') return json({ Metadata: playlists.map(listed) });
  if ((m = p.match(/^\/playlists\/(\d+)$/))) {
    const i = playlists.findIndex(x => x.id === m[1]);
    if (q.method === 'PUT') playlists[i].title = u.searchParams.get('title');
    if (q.method === 'DELETE') playlists.splice(i, 1);
    return r.end();
  }
  if ((m = p.match(/^\/playlists\/(\d+)\/items\/(\d+)\/move$/))) {
    const l = playlists.find(x => x.id === m[1]).songs, [moved] = l.splice(l.findIndex(x => x[0] === +m[2]), 1), after = u.searchParams.get('after');
    l.splice(after ? l.findIndex(x => x[0] === +after) + 1 : 0, 0, moved);
    return r.end();
  }
  if ((m = p.match(/^\/playlists\/(\d+)\/items(?:\/(\d+))?$/))) {
    const list = playlists.find(x => x.id === m[1]);
    if (q.method === 'PUT' && refuse) { refuse = false; r.statusCode = 500; return r.end(); }
    if (q.method === 'PUT') { list.songs.push(...songsOf(u.searchParams.get('uri')).map(x => [spot++, x])); return json({ Metadata: [listed(list)] }); }
    if (q.method === 'DELETE') { list.songs = list.songs.filter(x => x[0] !== +m[2]); return r.end(); }
    return json({ totalSize: list.songs.length, Metadata: list.songs.map(([id, [a, n]]) => ({ ...track(a, n), playlistItemID: id })) });
  }
  if (p === '/test/refuse') { refuse = true; return json({}); } // the next songs for a playlist
  if (p === '/test/rename') { albums[0].title = 'Renamed Harbour'; changed++; return json({}); }
  if (p === '/library/sections') return json({ Directory: [{ key: '1', title: 'Films', type: 'movie' }, { key: '2', title: 'Music', type: 'artist', contentChangedAt: changed, Location: [{ path: '/music' }] }] });
  if (p === '/library/sections/2/all') {
    const s = +u.searchParams.get('X-Plex-Container-Start') || 0, n = +u.searchParams.get('X-Plex-Container-Size') || 50;
    const type = u.searchParams.get('type');
    const list = type === '8' ? artists.map((title, i) => ({ ratingKey: String(1 + i), title, thumb: `/library/metadata/${1 + i}/thumb/1` }))
      : type === '10' ? albums.flatMap((_, a) => [1, 2, 3, 4, 5].map(n => track(a, n, true)))
      : albums.slice().sort((a, b) => a.parentTitle.localeCompare(b.parentTitle) || a.year - b.year);
    // Slow enough to see the app work while tracks are being read.
    return setTimeout(() => json({ totalSize: list.length, Metadata: list.slice(s, s + n) }), type === '10' ? 700 : 0);
  }
  if ((m = p.match(/^\/library\/metadata\/(\d+)\/children$/))) return json({ Metadata: [1, 2, 3, 4, 5].map(n => track(m[1] - 100, n)) });
  if ((m = p.match(/^\/library\/metadata\/([\d,]+)$/))) return json({ Metadata: m[1].split(',').map(k => track(Math.floor((k - 10000) / 100), k % 100, true)) });
  if (p === '/photo/:/transcode') { r.setHeader('content-type', 'image/svg+xml'); return r.end(cover(+u.searchParams.get('url').split('/')[3])); }
  if ((m = p.match(/^\/library\/parts\/(\d+)\/(\d+)\//))) {
    const b = wav(+m[1], +m[2]), range = q.headers.range?.match(/bytes=(\d+)-(\d*)/);
    r.setHeader('accept-ranges', 'bytes'); r.setHeader('content-type', 'audio/wav');
    if (!range) { r.setHeader('content-length', b.length); return r.end(b); }
    const s = +range[1], e = range[2] ? +range[2] : b.length - 1;
    r.statusCode = 206; r.setHeader('content-range', `bytes ${s}-${e}/${b.length}`); r.setHeader('content-length', e - s + 1);
    return r.end(b.subarray(s, e + 1));
  }
  r.statusCode = 404; r.end();
}).listen(+(process.argv[2] ?? 32499), '127.0.0.1', function () { console.log('http://127.0.0.1:' + this.address().port); });
