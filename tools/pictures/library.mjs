// An invented music library behind a stand-in Plex server, for the pictures of README.md. Names, covers
// and music are all made up here. It tells its port to the one who started it.
import http from 'node:http';

const names = `Paper Harbour|Ines Halloran|2021|Jazz
Low Season|The Quiet Ferry|2019|Electronic
Concrete Garden|Matsuda Trio|1974|Jazz
Night Bus Atlas|Oda & Finch|2023|Electronic
Seven Small Rooms|Klara Venn|2016|Classical
Orbit Radio|The Orbit Choir|1981|Electronic
Salt and Signal|Marrow Coast|2020|Folk
Halftone|Bureau of Echoes|2018|Electronic
The Long Afternoon|Ines Halloran|2017|Jazz
Field Notes for Piano|Klara Venn|2022|Classical
Tidal Clock|Marrow Coast|2014|Folk
Red Line, Blue Line|Matsuda Trio|1978|Jazz
Greenhouse|Oda & Finch|2015|Electronic
A Map of Weather|The Quiet Ferry|2024|Electronic
Copper Moon|Delphine Osei|2012|Soul
Understudy|Bureau of Echoes|2011|Electronic
Sunday Machines|Delphine Osei|2020|Soul
North Pier|Marrow Coast|2009|Folk
Glass Parade|The Orbit Choir|1984|Electronic
Etudes in Grey|Klara Venn|2010|Classical
Slow Traffic|Matsuda Trio|1971|Jazz
Velvet Arithmetic|Delphine Osei|2023|Soul
Winter Tiles|Oda & Finch|2019|Electronic
Letters Home|Ines Halloran|2013|Jazz`.split('\n').map(l => l.split('|'));
const songs = ['First Light', 'Paper Harbour', 'Eleven Bridges', 'The Cartographer', 'Warm Static', 'Blue Hour', 'Postcards', 'Undertow', 'Last Ferry'];
const artists = [...new Set(names.map(n => n[1]))];
const albums = names.map(([title, by, year, tag], i) => ({
  ratingKey: String(100 + i), title, parentTitle: by, parentRatingKey: String(1 + artists.indexOf(by)), year: +year,
  addedAt: 1700000000 - i * 1000, thumb: `/library/metadata/${100 + i}/thumb/1`, Genre: [{ tag }],
}));
const formats = [[96000, 24], [44100, 16], [192000, 24]];
const lengthOf = (a, n) => 170 + (a * 37 + n * 61) % 190;
const track = (a, n) => {
  const [rate, bits] = formats[a % 3], album = albums[a];
  return {
    ratingKey: String(10000 + a * 100 + n), title: songs[(a * 4 + n - 1) % songs.length], index: n, parentIndex: 1, duration: lengthOf(a, n) * 1000,
    parentRatingKey: album.ratingKey, parentTitle: album.title, grandparentTitle: album.parentTitle, thumb: album.thumb,
    Media: [{ audioCodec: 'pcm', Part: [{ file: `/music/${album.parentTitle}/${album.title}/${n}.wav`, size: rate * bits, key: `/library/parts/${a}/${n}/file.wav`, Stream: [{ streamType: 2, bitDepth: bits, samplingRate: rate }] }] }],
  };
};
const tracks = a => songs.slice(0, 7).map((_, i) => track(a, i + 1));
const playlists = [['501', 'Sunday, slowly', [0, 4, 8, 2]], ['502', 'Late trains', [3, 7, 12, 1]], ['503', 'Kitchen', [14, 16, 21, 10]]].map(([id, title, from]) => ({ id, title, songs: from.flatMap(a => [track(a, 1), track(a, 3), track(a, 5)]) }));

// Covers in the manner of old Swiss prints: few colours, plain shapes, small type.
const inks = [['#e9e2d3', '#d8432b', '#1d1b1a', '#e3a93b'], ['#12343b', '#e8d9b5', '#e2725b', '#2d6a6f'], ['#f0b429', '#1b1b1e', '#f7f1e3', '#c4391d'], ['#1c1b2e', '#6c63ff', '#f2a7c3', '#f7f3ea'], ['#d9e0dc', '#2b4c7e', '#e4572e', '#1a1d21'], ['#7a1f2b', '#f3d9b1', '#e58a5b', '#2a0d12']];
const shapes = [
  ([, a, b, c]) => `<circle cx="300" cy="330" r="190" fill="${a}"/><path d="M0 330h600v270H0z" fill="${b}"/><path d="M110 330a190 190 0 0 0 380 0" fill="${c}"/>`,
  ([, a, b]) => Array.from({ length: 11 }, (_, i) => `<rect x="${40 + i * 48}" y="${150 + 130 * Math.sin(i * .62) ** 2}" width="24" height="${300 - 150 * Math.sin(i * .62) ** 2}" fill="${i % 4 === 2 ? b : a}"/>`).join(''),
  ([, a, b, c]) => `<path d="M40 560V140h260z" fill="${a}"/><path d="M300 140h260v420z" fill="${b}"/><circle cx="300" cy="390" r="92" fill="${c}"/>`,
  ([, a, b]) => Array.from({ length: 9 }, (_, i) => `<circle cx="300" cy="345" r="${215 - i * 24}" fill="none" stroke="${i === 4 ? b : a}" stroke-width="11"/>`).join(''),
  ([, a, b, c]) => Array.from({ length: 36 }, (_, i) => `<circle cx="${84 + i % 6 * 86}" cy="${168 + Math.floor(i / 6) * 74}" r="${9 + 25 * Math.abs(Math.sin(i * .37))}" fill="${i % 7 === 3 ? b : i % 11 === 5 ? c : a}"/>`).join(''),
  ([, a, b, c]) => `<path d="M0 600 420 120h180v480z" fill="${a}"/><path d="M0 600 250 314 460 600z" fill="${b}"/><circle cx="170" cy="190" r="62" fill="${c}"/>`,
  ([, a, b, c]) => [a, b, c].map((x, i) => `<path d="M${40 + i * 90} 560a${260 - i * 90} ${260 - i * 90} 0 0 1 ${520 - i * 180} 0z" fill="${x}"/>`).join(''),
  ([, a, b]) => Array.from({ length: 14 }, (_, i) => `<path d="M0 ${150 + i * 30}q150 ${-70 + i * 9} 300 0t300 0" fill="none" stroke="${i === 6 ? b : a}" stroke-width="9"/>`).join(''),
];
const escaped = s => s.replace(/&/g, '&amp;');
const cover = i => {
  const ink = inks[(i * 5 + Math.floor(i / 6)) % 6], [title, by] = names[i];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="900" height="900"><rect width="600" height="600" fill="${ink[0]}"/>${shapes[i % 8](ink)}
    <g fill="${ink[1]}" font-family="Helvetica Neue,Arial,sans-serif" font-size="30" letter-spacing="-.6"><text x="40" y="62" font-weight="700">${escaped(title)}</text><text x="40" y="96">${escaped(by)}</text></g></svg>`;
};

// A slow piece in A minor: bass, chords that breathe, a plucked line, and soft drums that come and go.
const chords = [[55, 220, 261.6, 329.6], [43.65, 174.6, 220, 261.6], [65.4, 196, 261.6, 329.6], [49, 196, 246.9, 293.7]];
const tune = [659.3, 523.3, 587.3, 440, 784, 659.3, 493.9, 587.3];
const music = t => {
  const beat = t * 1.6, b = beat % 1, bar = beat / 4 % 1, [root, ...chord] = chords[Math.floor(beat / 8) % 4], sine = f => Math.sin(2 * Math.PI * f * t);
  const lively = .55 + .45 * Math.sin(t / 9), step = beat * 2, s = step % 1, note = tune[Math.floor(step) * 3 % 8];
  const kick = Math.sin(2 * Math.PI * (28 * b + 5 * (1 - Math.exp(-b * 20)))) * Math.exp(-b * 7), hiss = Math.sin(t * 91234.567) * Math.sin(t * 61234.321);
  return .34 * kick * lively + .2 * sine(root) + .07 * sine(root * 2) + .05 * chord.reduce((v, f) => v + sine(f) + .4 * sine(f * 2.003), 0) * (.6 + .4 * Math.sin(Math.PI * bar))
    + .13 * (sine(note) + .35 * sine(note * 2) + .15 * sine(note * 4)) * Math.exp(-s * 4) + .05 * hiss * Math.exp(-((step + 1) % 2) * 9) * lively;
};
const sound = (a, n, from, end) => { // bytes from..end of a WAV file, made when asked for
  const [rate, bits] = formats[a % 3], B = bits / 8, size = rate * lengthOf(a, n) * 2 * B, head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + size, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(2, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2 * B, 28); head.writeUInt16LE(2 * B, 32); head.writeUInt16LE(bits, 34); head.write('data', 36); head.writeUInt32LE(size, 40);
  if (end < 44) return head.subarray(from, end + 1);
  const first = Math.max(0, Math.floor((from - 44) / (2 * B))), last = Math.floor((end - 44) / (2 * B)), b = Buffer.alloc((last - first + 1) * 2 * B);
  for (let i = first, at = 0; i <= last; i++) { const v = Math.round(.7 * 2 ** (bits - 1) * music(i / rate)); at = b.writeIntLE(v, at, B); at = b.writeIntLE(v, at, B); }
  const start = from < 44 ? 0 : from - 44 - first * 2 * B, body = b.subarray(start, start + end + 1 - Math.max(44, from));
  return from < 44 ? Buffer.concat([head.subarray(from), body]) : body;
};

const server = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x'), p = u.pathname, json = c => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ MediaContainer: c })); };
  const page = list => { const s = +u.searchParams.get('X-Plex-Container-Start') || 0; json({ totalSize: list.length, Metadata: list.slice(s, s + (+u.searchParams.get('X-Plex-Container-Size') || 50)) }); };
  let m;
  if (p === '/identity') return json({ machineIdentifier: 'test' });
  if (p === '/library/sections') return json({ Directory: [{ key: '2', title: 'Music', type: 'artist', contentChangedAt: 1, Location: [{ path: '/music' }] }] });
  if (p === '/library/sections/2/all') return page({ 8: artists.map((title, i) => ({ ratingKey: String(1 + i), title, thumb: albums.find(a => a.parentTitle === title).thumb })), 10: albums.flatMap((_, a) => tracks(a)) }[u.searchParams.get('type')] ?? albums);
  if (p === '/playlists') return json({ Metadata: playlists.map(l => ({ ratingKey: l.id, title: l.title, summary: '', smart: false, leafCount: l.songs.length, duration: l.songs.reduce((s, x) => s + x.duration, 0), composite: l.songs[0].thumb })) });
  if ((m = /^\/playlists\/(\d+)\/items$/.exec(p))) return page(playlists.find(l => l.id === m[1]).songs.map((x, i) => ({ ...x, playlistItemID: 900 + i })));
  if ((m = /^\/library\/metadata\/(\d+)\/children$/.exec(p))) return json({ Metadata: tracks(m[1] - 100) });
  if ((m = /^\/library\/metadata\/([\d,]+)$/.exec(p))) return json({ Metadata: m[1].split(',').map(k => track(Math.floor((k - 10000) / 100), k % 100)) });
  if (p === '/photo/:/transcode') { r.setHeader('content-type', 'image/svg+xml'); return r.end(cover(u.searchParams.get('url').split('/')[3] - 100)); }
  if ((m = /^\/library\/parts\/(\d+)\/(\d+)\//.exec(p))) {
    const [a, n] = [+m[1], +m[2]], [rate, bits] = formats[a % 3], size = 44 + rate * lengthOf(a, n) * bits / 4, range = /bytes=(\d+)-(\d*)/.exec(q.headers.range ?? '');
    let at = range ? +range[1] : 0; const end = range?.[2] ? +range[2] : size - 1;
    r.writeHead(range ? 206 : 200, { 'accept-ranges': 'bytes', 'content-type': 'audio/wav', 'content-length': end - at + 1, ...(range && { 'content-range': `bytes ${at}-${end}/${size}` }) });
    const more = () => { while (at <= end && !r.destroyed) { const stop = Math.min(end, at + 262143), full = !r.write(sound(a, n, at, stop)); at = stop + 1; if (full) return r.once('drain', () => setImmediate(more)); } r.end(); };
    return more();
  }
  r.statusCode = 404; r.end();
}).listen(0, '127.0.0.1');
server.once('listening', () => process.send?.(server.address().port));
