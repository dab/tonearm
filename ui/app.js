{
const { invoke, convertFileSrc } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = id => document.getElementById(id);

const make = (tag, { tip, ...props } = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  if (tip) e.dataset.tip = tip;
  e.append(...children);
  return e;
};
// The accent. The record on the first screen stays red, like the icon.
const setAccent = name => {
  const all = [...$('accents').querySelectorAll('input')], pick = all.find(i => i.value === name) ?? all[0];
  pick.checked = true;
  document.documentElement.dataset.accent = pick.value;
  $('accent-name').textContent = pick.dataset.tip;
};
$('ai-apps').onchange = async e => { e.target.checked = await invoke('ai_apps', { on: e.target.checked }); };
setAccent(localStorage.accent);
$('accents').onchange = e => setAccent(localStorage.accent = e.target.value);
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const art = (path, size) => path ? `${convertFileSrc(path, 'art')}?${size}` : '';
// Covers fade in when they have arrived, over an empty sleeve.
document.addEventListener('load', e => { if (e.target.tagName === 'IMG') e.target.classList.add('in'); }, true);
const setArt = (img, src) => {
  if (img.getAttribute('src') === src) return;
  img.classList.remove('in');
  src ? img.src = src : img.removeAttribute('src');
};
const cover = src => make('span', { className: 'cover' }, make('img', { src, alt: '', loading: 'lazy', decoding: 'async' }));
const still = matchMedia('(prefers-reduced-motion: reduce)');
const khz = rate => `${+(rate / 1000).toFixed(1)} kHz`;
const codecName = c => /^pcm/i.test(c) ? 'WAV' : c.toUpperCase();

let albums = [], byId = new Map(), versions = new Map(), artists = [], complete = false, section = null;
let shown = [], drawn = 0, card = null;
let album = null, tracks = [];
let queue = [];
let playlists = [];
let status = { playing: false, index: null, position: 0, duration: 0, signal: null };
let out = { devices: [], device: '', profile: { pure: false, volume: 100 }, equalizer: { available: true, eq: { on: false, name: '', source: '', bands: [] }, preamp: 0 } };
let seeking = false;

// ---- Messages and errors

let noticeTimer;
const say = (text, undo) => {
  $('notice-text').textContent = text;
  $('notice-undo').hidden = !undo;
  $('notice-undo').onclick = () => { $('notice').hidden = true; undo(); };
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => $('notice').hidden = true, undo ? 12000 : 7000);
};
$('notice-close').onclick = () => $('notice').hidden = true;

const call = async (name, args) => {
  try { return await invoke(name, args); } catch (e) {
    if (e?.signedOut) { connected = false; welcome(e.message, { signedIn: hasAccount }); }
    else say(e?.message ?? String(e));
    throw e;
  }
};
// For buttons: the error has been shown already.
const run = (name, args) => call(name, args).catch(() => {});

// ---- Choosing a server

const intro = 'Tonearm plays the music on your Plex server. No Plex Pass needed.';
let connected = false, search = 0;

// The first screen. It never leaves only one way forward: every choice is always there.
const welcome = (text, { retry = false, signedIn = false } = {}) => {
  closeSheets();
  showPlaying(false, null, false);
  $('app').hidden = true;
  $('welcome').hidden = false;
  $('welcome').classList.remove('busy');
  $('welcome-text').textContent = text ?? intro;
  $('choices').hidden = false;
  $('waiting').hidden = true;
  $('retry').hidden = !retry;
  $('sign-in').textContent = signedIn ? 'Use another account' : 'Sign in with Plex';
  $('sign-in').dataset.switching = signedIn ? 1 : '';
  $('sign-in').className = retry ? 'quiet' : 'primary';
  $('stay').hidden = !connected;
  look();
};
const look = async () => {
  const mine = ++search;
  $('nearby').replaceChildren(make('p', { textContent: 'Looking for servers on your network…' }));
  const list = await invoke('nearby').catch(() => []);
  if (mine !== search) return;
  $('nearby').replaceChildren(...list.map(s => {
    if (!s.open) return make('p', { textContent: `${s.name} is on your network, but it asks for a sign-in with the account it belongs to.` });
    const b = make('button', { className: 'server' }, make('b', { textContent: `Play from ${s.name}` }), make('small', { textContent: 'On your network, no account needed' }));
    b.onclick = () => useServer('use_local', { base: s.base, id: s.id, name: s.name });
    return b;
  }));
  if (list.some(s => s.open)) $('sign-in').className = $('retry').className = 'quiet';
};
const busy = text => {
  search++;
  $('welcome').classList.add('busy'); // the record turns
  $('welcome-text').textContent = text;
  $('nearby').replaceChildren();
  $('choices').hidden = $('waiting').hidden = $('address-form').hidden = true;
  $('by-address').setAttribute('aria-expanded', false);
};
const useServer = async (command, args) => {
  busy('Connecting…');
  try { await invoke(command, args); } catch (e) { return welcome(e.message); }
  forgetMusic();
  await start();
};
const forgetMusic = () => { connected = false; queue = []; drawVisual(); playlists = []; canUndo = false; $('queue-facts').textContent = ''; $('queue-empty').hidden = false; $('queue-clear').hidden = $('queue-save').hidden = $('queue-undo').hidden = true; arrange({ albums: [], artists: [], complete: false }); section = null; $('search').value = ''; $('queue-list').replaceChildren(); show(status); };

$('retry').onclick = () => start();
$('stay').onclick = () => { search++; $('welcome').hidden = true; $('app').hidden = false; };
$('by-address').onclick = () => {
  const open = $('address-form').hidden;
  $('address-form').hidden = !open;
  $('by-address').setAttribute('aria-expanded', open);
  if (open) $('address').focus();
};
$('address-form').onsubmit = e => { e.preventDefault(); useServer('use_address', { address: $('address').value }); };

let page = '';
$('sign-in').onclick = async () => {
  const switching = !!$('sign-in').dataset.switching;
  busy('Asking Plex for a sign-in…');
  try {
    page = await invoke('begin_sign_in');
    // A browser that is signed in to the wrong account would just approve that one again.
    if (!switching) await invoke('open_sign_in');
    $('welcome-text').textContent = switching
      ? 'Your browser may still be signed in to the other account. Copy this link and open it in a private window. This page carries on by itself.'
      : 'Approve the sign-in in your browser. This page carries on by itself. If the wrong account shows up there, copy the link into a private window.';
    $('open-page').className = switching ? 'quiet' : 'primary';
    $('copy-page').className = switching ? 'primary' : 'quiet';
    $('open-page').textContent = switching ? 'Open in browser' : 'Open again';
    $('copy-page').textContent = 'Copy link';
    $('waiting').hidden = false;
    if (!await invoke('finish_sign_in')) return; // cancelled: the screen has moved on already
  } catch (e) { return welcome(e.message, { signedIn: switching }); }
  forgetMusic();
  await start();
};
$('open-page').onclick = () => invoke('open_sign_in').catch(e => say(e.message));
$('copy-page').onclick = async () => {
  try { await navigator.clipboard.writeText(page); $('copy-page').textContent = 'Copied'; } catch { say('The link could not be copied. Use Open in browser instead.'); }
};
$('cancel').onclick = () => { invoke('cancel_sign_in'); welcome(undefined, { signedIn: hasAccount }); };
$('switch').onclick = () => welcome('Choose where to play from. Nothing changes until you pick something.', { signedIn: hasAccount });
$('sign-out').onclick = async () => { await run('sign_out'); hasAccount = false; forgetMusic(); welcome(); };

let hasAccount = false;
const start = async server => {
  if (!server) busy('Connecting to your Plex server…');
  let library;
  try { library = await invoke('connect', { server: server ?? null }); } catch (e) {
    if (server) { say(e.message); return; }
    hasAccount = true; // or a remembered server: either way, offer something else
    return welcome(e.message, { retry: true, signedIn: true });
  }
  if (!library) { hasAccount = false; return welcome(); }
  connected = true;
  hasAccount = library.account !== null;
  $('account').textContent = !hasAccount ? 'Connected over your network, without an account.' : library.account ? `Signed in as ${library.account}` : 'Signed in to Plex';
  $('sign-out').textContent = hasAccount ? 'Sign out' : 'Disconnect';
  $('server').replaceChildren(...library.servers.map(s => new Option(s.name, s.id, false, s.id === library.server)));
  $('section').replaceChildren(...library.sections.map(s => new Option(s.name, s.id, false, s.id === library.section)));
  $('welcome').hidden = true;
  $('app').hidden = false;
  await bringBack();
  if (library.section) await openLibrary(library.section);
  else { arrange({ albums: [], artists: [], complete: true }); goTo('albums'); }
};
$('section').onchange = () => { closeSheets(); openLibrary($('section').value); };
$('server').onchange = () => { closeSheets(); start($('server').value); };

// ---- The library

const plain = s => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

// One cover stands for all versions of an album; the best version leads.
const arrange = library => {
  complete = library.complete;
  byId = new Map(library.albums.map(a => [a.id, a]));
  albums = library.albums.filter(a => !a.lead);
  versions = new Map(albums.map(a => [a.id, [a]]));
  for (const a of library.albums) if (a.lead) versions.get(a.lead).push(a);
  for (const list of versions.values()) if (list.length > 1) list.sort((a, b) => !!a.lead - !!b.lead || b.bits - a.bits || b.rate - a.rate || b.bitrate - a.bitrate);
  for (const a of albums) a.key = plain([a.title, a.artist, a.issues.includes('unnamed') ? a.folder : ''].join(' '));
  const art = new Map(library.artists.map(a => [a.id, a.art])), found = new Map();
  for (const a of albums) { // the albums come in artist order
    if (!found.has(a.artist_id)) found.set(a.artist_id, { id: a.artist_id, name: a.artist, key: plain(a.artist), art: art.get(a.artist_id), albums: 0 });
    found.get(a.artist_id).albums++;
  }
  artists = [...found.values()];
  drawFilters();
};

let refreshed = 0;
const openLibrary = async id => {
  section = id;
  arrange({ albums: [], artists: [], complete: false });
  clearFilters();
  goTo('albums');
  $('empty').textContent = 'Reading your library…';
  let library;
  try { library = await call('open_library', { id }); } catch { $('empty').textContent = 'The library could not be read.'; return; }
  if (section !== id) return;
  arrange(library);
  goTo(place.tab);
  refresh();
};
// Asks the server whether anything changed, and reads the library again if so.
const refresh = async () => {
  const id = section;
  refreshed = Date.now();
  try {
    const library = await invoke('refresh_library', { id });
    if (library && section === id) {
      arrange(library);
      if (album) stale = true; // the list is drawn again when it is next seen
      else draw(drawn);
    }
  } catch (e) { if (!complete && section === id) say(`Songs and formats could not be read. ${e.message}`); }
  if (section === id) $('reading').hidden = true;
};
window.addEventListener('focus', () => { if (section && connected && Date.now() - refreshed > 60000) refresh(); });
const reading = p => {
  $('reading').hidden = $('summary').hidden = false;
  $('reading').textContent = `${complete ? 'Updating' : 'Reading songs and formats'}… ${Math.floor(100 * p.done / (p.total || 1))}%`;
};

// ---- Moving around: a tab, an artist or an album, with the way back

let place = { tab: 'albums', artist: null, album: null, playlist: null }, trail = [], stale = false;
const enter = next => {
  trail.push({ ...place, scroll: $('view').scrollTop, drawn });
  place = { ...place, ...next };
  showPlace(!next.album && !next.playlist);
};
const goBack = () => {
  const last = trail.pop();
  if (!last) return;
  const other = place.artist !== last.artist;
  place = { tab: last.tab, artist: last.artist, album: last.album, playlist: last.playlist };
  showPlace(other || stale, last.scroll, last.drawn);
};
const goTo = tab => { trail = []; place = { tab, artist: null, album: null, playlist: null }; showPlace(true); if (tab === 'playlists') loadPlaylists(); };
const showPlace = (redraw, scroll = 0, least = 0) => {
  for (const b of $('tabs').children) b.setAttribute('aria-pressed', b.dataset.tab === place.tab);
  $('back').hidden = !trail.length;
  const page = place.album || place.playlist;
  $('album').hidden = !page; $('albums').hidden = !!page;
  if (place.album) { showAlbum(place.album, scroll); return; }
  album = null;
  if (place.playlist) { showPlaylist(place.playlist, scroll); return; }
  if (redraw) draw(least);
  $('view').scrollTop = scroll;
};
$('back').onclick = goBack;
$('tabs').onclick = e => { if (e.target.dataset.tab) { $('search').value = ''; goTo(e.target.dataset.tab); } };

// ---- Filters

const filter = { genre: '', decade: '', quality: '', tidy: '' };
const tidy = {
  damaged: ['Damaged files', a => versions.get(a.id).some(v => v.issues.includes('damaged'))],
  copy: ['Likely duplicates', a => versions.get(a.id).some(v => v.issues.includes('copy'))],
  unnamed: ['No album title', a => a.issues.includes('unnamed')],
  cover: ['No cover', a => !a.art],
};
const none = '-'; // chosen to find albums without a genre or year
const decadeOf = a => a.year ? String(Math.floor(a.year / 10) * 10) : none;
const passes = a => (!filter.genre || (filter.genre === none ? !a.genres.length : a.genres.includes(filter.genre)))
  && (!filter.decade || decadeOf(a) === filter.decade)
  && (!filter.quality || a.quality === filter.quality)
  && (!filter.tidy || tidy[filter.tidy][1](a));
const tally = lists => { const n = new Map(); for (const l of lists) for (const x of l) n.set(x, (n.get(x) ?? 0) + 1); return n; };
const drawFilters = () => {
  const option = (id, list) => {
    $(id).replaceChildren(new Option('Any', ''), ...list.map(([value, name, n]) => new Option(`${name} (${n.toLocaleString()})`, value)));
    if (![...$(id).options].some(o => o.value === filter[id])) filter[id] = '';
    $(id).value = filter[id];
  };
  const last = (a, b) => (a[0] === none) - (b[0] === none);
  option('genre', [...tally(albums.map(a => a.genres.length ? a.genres : [none]))].map(([g, n]) => [g, g === none ? 'No genre' : g, n]).sort((a, b) => last(a, b) || b[2] - a[2] || a[1].localeCompare(b[1])));
  option('decade', [...tally(albums.map(a => [decadeOf(a)]))].map(([d, n]) => [d, d === none ? 'No year' : d + 's', n]).sort((a, b) => last(a, b) || b[0] - a[0]));
  option('tidy', Object.entries(tidy).map(([id, [name, test]]) => [id, name, albums.filter(test).length]).filter(t => t[2]));
  $('tidy').options[0].text = 'Show everything';
  $('quality').value = filter.quality;
  $('quality').disabled = $('tidy').disabled = !complete;
};
const clearFilters = () => { for (const id in filter) { filter[id] = ''; $(id).value = ''; } };
for (const id in filter) $(id).onchange = () => { filter[id] = $(id).value; goTo('albums'); };
$('clear').onclick = () => { clearFilters(); goTo('albums'); };
$('sort').value = localStorage.sort ?? 'added';
if (!$('sort').value) $('sort').value = 'added';
$('sort').onchange = () => { localStorage.sort = $('sort').value; goTo('albums'); };
const byTitle = (a, b) => a.title.localeCompare(b.title);
const sorts = {
  added: (a, b) => b.added - a.added,
  artist: null, // the order the server gave
  title: byTitle,
  newest: (a, b) => (b.year ?? 0) - (a.year ?? 0) || byTitle(a, b),
  oldest: (a, b) => (a.year ?? 9999) - (b.year ?? 9999) || byTitle(a, b),
};

// ---- The list: albums, artists, one artist, or what a search found

const sleeve = a => {
  const b = make('button', { className: 'sleeve', tip: `${a.title} – ${a.artist}` },
    cover(art(a.art, 360)), make('b', { textContent: a.title }), make('small', { textContent: place.artist ? a.year ?? '' : a.artist }));
  b.onclick = () => enter({ album: a });
  b.oncontextmenu = e => menuAt(e, { name: a.title, list: () => call('tracks', { album: a.id }), from: a });
  return b;
};
const person = p => {
  const b = make('button', { className: 'person' }, make('img', { src: art(p.art, 120), alt: '', loading: 'lazy', decoding: 'async' }),
    make('span', {}, make('b', { textContent: p.name }), make('small', { textContent: count(p.albums, 'album') })));
  b.onclick = () => openArtist(p);
  return b;
};
const inArtist = p => place.artist?.id === p.id && !place.album && !place.playlist;
const openArtist = p => { if (inArtist(p)) return; $('search').value = ''; enter({ artist: p, album: null, playlist: null }); $('artist-name').focus({ preventScroll: true }); };
const openAlbum = a => { if (place.album?.id !== a.id) enter({ album: a }); };
// Where a song comes from. On a compilation its own artist counts, if there is a page for them.
const albumOf = t => byId.get(t.album_id);
const artistOf = x => {
  const a = albumOf(x) ?? x, by = plain(x.artist);
  return (by !== plain(a.artist) && artists.find(p => p.key === by)) || artists.find(p => p.id === a.artist_id);
};

// Opens one of those on the shelf, and none twice before all had their turn.
const had = new Set();
$('random').onclick = () => {
  let left = shown.filter(x => !had.has(x.id));
  if (!left.length) { for (const x of shown) had.delete(x.id); left = shown; }
  const x = left[Math.floor(Math.random() * left.length)];
  had.add(x.id);
  card === person ? openArtist(x) : openAlbum(x);
};

const draw = (least = 0) => {
  stale = false;
  const words = plain($('search').value).split(/\s+/).filter(Boolean), searching = words.length > 0;
  const has = x => words.every(w => x.key.includes(w));
  const artist = place.artist, people = !searching && !artist && place.tab === 'artists', lists = !searching && !artist && place.tab === 'playlists';
  if (artist) shown = albums.filter(a => a.artist_id === artist.id).sort(sorts.oldest);
  else if (people) shown = artists;
  else if (lists) shown = playlists;
  else {
    shown = albums.filter(a => has(a) && passes(a));
    const order = sorts[$('sort').value];
    if (order) shown.sort(order);
  }
  card = people ? person : lists ? playlistCard : sleeve;
  drawn = 0;
  $('grid').replaceChildren();
  $('grid').className = people ? 'people' : '';
  $('artist-name').hidden = !artist;
  $('artist-name').textContent = artist?.name ?? '';
  const plainList = !!artist || people || lists; // nothing to filter
  $('filter-button').hidden = plainList;
  $('count').textContent = shown.length && !searching ? count(shown.length, people ? 'artist' : lists ? 'playlist' : 'album') : '';
  $('random').hidden = searching || !!artist || lists || shown.length < 2;
  $('random-text').textContent = people ? 'Random artist' : 'Random album';
  const names = { genre: v => v === none ? 'No genre' : v, decade: v => v === none ? 'No year' : v + 's', quality: v => $('quality').querySelector(`[value=${v}]`).text.split(',')[0], tidy: v => tidy[v][0] };
  const active = plainList ? [] : Object.keys(filter).filter(id => filter[id]);
  $('filter-button').classList.toggle('on', active.length > 0);
  $('chips').replaceChildren(...active.map(id => {
    const name = names[id](filter[id]), b = make('button', { className: 'chip', textContent: name + ' ×' });
    b.setAttribute('aria-label', `Remove filter ${name}`);
    b.onclick = () => { filter[id] = $(id).value = ''; goTo('albums'); };
    return b;
  }));
  const found = searching ? artists.filter(has).slice(0, 8) : [];
  $('people').hidden = !found.length;
  $('people').replaceChildren(...found.map(person));
  drawSongs(searching ? $('search').value : '', 5);
  $('albums-title').hidden = !searching || !shown.length;
  $('albums-title').textContent = shown.length === 1 ? 'Album' : `${shown.length.toLocaleString()} albums`;
  $('summary').hidden = searching && !active.length && $('reading').hidden;
  drawEmpty();
  do drawMore(); while (drawn < least && drawn < shown.length);
};
const drawEmpty = () => {
  const nothing = !shown.length && $('people').hidden && $('songs').hidden;
  $('empty').hidden = !nothing;
  $('empty').textContent = place.tab === 'playlists' && !$('search').value ? 'No playlists yet. Open an album and choose “Add to playlist” to make one.' : albums.length ? 'Nothing matches that.' : complete ? 'There is no music in this library yet.' : 'Reading your library…';
};
const drawMore = () => {
  const next = shown.slice(drawn, drawn + 80);
  drawn += next.length;
  $('grid').append(...next.map(card));
};
const moreWatcher = new IntersectionObserver(seen => { if (seen[0].isIntersecting && drawn < shown.length) drawMore(); }, { root: $('view'), rootMargin: '900px' });
moreWatcher.observe($('more'));

let asked = 0;
const drawSongs = async (text, limit) => {
  const mine = ++asked;
  if (!text.trim() || !complete) { $('songs').hidden = true; return; }
  const { total, songs } = await invoke('find_songs', { text, limit }).catch(() => ({ total: 0, songs: [] }));
  if (mine !== asked) return; // something else was typed meanwhile
  $('songs').hidden = !songs.length;
  $('song-list').replaceChildren(...songs.map(({ track: t, index }) => {
    const b = make('button', { className: 'track' }, make('img', { src: art(t.art, 120), alt: '', loading: 'lazy' }),
      make('span', {}, t.title, make('small', { textContent: `${t.artist} – ${byId.get(t.album_id)?.title ?? t.album}` })), make('span', { textContent: clock(t.seconds) }));
    b.dataset.id = t.id;
    b.onclick = async () => { try { await playFrom(await call('tracks', { album: t.album_id }), index); } catch {} };
    return make('li', { oncontextmenu: e => menuAt(e, { name: t.title, list: [t], from: t }) }, b, adder(t));
  }));
  $('more-songs').hidden = songs.length >= Math.min(total, 200);
  $('more-songs').textContent = total > 200 ? 'Show the first 200 songs' : `Show all ${total} songs`;
  $('more-songs').onclick = () => drawSongs(text, 200);
  drawEmpty();
  mark();
};

let searchTimer;
$('search').oninput = () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => goTo(place.tab), 80);
};

// ---- One album

const format = a => a.codec ? [codecName(a.codec), a.quality !== 'compressed' && a.bits && a.bits > 1 && `${a.bits}-bit`, a.quality === 'compressed' ? a.bitrate && `${a.bitrate} kbps` : a.rate && khz(a.rate)].filter(Boolean).join(' ') : 'Unknown format';
const drawVersions = a => {
  const list = versions.get(a.lead ?? a.id) ?? [a];
  $('versions').hidden = list.length < 2;
  $('versions').replaceChildren(...list.map(v => {
    const notes = [count(v.tracks, 'track'), v.issues.includes('copy') && 'same size as another version', v.issues.includes('damaged') && 'has damaged files', v.folder].filter(Boolean).join(' · ');
    const b = make('button', { className: 'device' }, make('span', {}, format(v), make('small', { textContent: notes })));
    b.setAttribute('aria-pressed', v === a);
    b.onclick = () => { place.album = v; showAlbum(v, $('view').scrollTop); };
    return b;
  }));
};
$('album-artist').onclick = () => { const p = artists.find(p => p.id === album.artist_id); if (p) openArtist(p); };

const canPlay = yes => { for (const id of ['play-album', 'shuffle-album', 'add-album']) $(id).disabled = !yes; };
const showAlbum = async (a, scroll = 0) => {
  album = a; tracks = [];
  $('album-artist').hidden = false;
  $('about').hidden = $('about-more').hidden = $('edit-playlist').hidden = true;
  $('tracks').className = '';
  $('play-album').textContent = 'Play album';
  $('view').scrollTop = scroll;
  drawVersions(a);
  $('folder').hidden = !a.folder || !$('versions').hidden; // versions name their own folders
  $('folder').textContent = `On your server: ${a.folder}`;
  setArt($('album-art'), art(a.art, 900));
  $('album-title').textContent = a.title;
  $('album-artist').textContent = a.artist;
  $('album-facts').textContent = a.year ?? '';
  $('tracks').replaceChildren();
  canPlay(false);
  if (!$('versions').contains(document.activeElement)) $('album-title').focus({ preventScroll: true });
  let list;
  try { list = await call('tracks', { album: a.id }); } catch { return; }
  if (album !== a) return; // another album was opened meanwhile
  tracks = list;
  const first = tracks[0], total = tracks.reduce((n, t) => n + t.seconds, 0);
  const format = first?.codec && codecName(first.codec) + (first.rate ? ` ${first.bits ? first.bits + '-bit ' : ''}${khz(first.rate)}` : '');
  $('album-facts').textContent = [a.year, `${tracks.length} ${tracks.length === 1 ? 'track' : 'tracks'}`, `${Math.max(1, Math.round(total / 60))} min`, format].filter(Boolean).join(' · ');
  canPlay(tracks.length);
  const discs = new Set(tracks.map(t => t.disc)).size > 1;
  let disc = null;
  $('tracks').replaceChildren(...tracks.flatMap((t, i) => {
    const b = make('button', { className: 'track' }, make('span', { textContent: t.number || '' }),
      make('span', {}, t.title, ...(t.artist && t.artist !== a.artist ? [make('small', { textContent: t.artist })] : []), ...(t.codec && t.seconds ? [] : [make('small', { textContent: 'This file looks damaged' })])),
      make('span', { textContent: clock(t.seconds) }));
    b.dataset.id = t.id;
    b.onclick = () => playFrom(tracks, i);
    const row = [make('li', { oncontextmenu: e => menuAt(e, { name: t.title, list: [t], from: t }) }, b, adder(t))];
    if (discs && t.disc !== disc) { disc = t.disc; row.unshift(make('li', { className: 'disc-name', textContent: `Disc ${disc}` })); }
    return row;
  }));
  mark();
  $('view').scrollTop = scroll;
};
const playFrom = async (list, index, shuffled = false) => {
  if (await changeQueue('play', { tracks: list, index, shuffled }) && canUndo) sayQueue('Playing something else. Your queue can be brought back.');
};
// Changes the queue on the engine's side first, then shows the result. Meanwhile
// status messages wait, or their index would be read in the wrong version of the queue.
let changing = 0, canUndo = false;
const changeQueue = async (command, args) => {
  changing++;
  try { await setQueue(await call(command, args)); return true; } catch { return false; } finally { changing--; }
};
// With the queue in view the change speaks for itself, and Undo is right there.
const sayQueue = text => { if ($('playing').hidden) say(text, undoQueue); };
const undoQueue = () => { $('notice').hidden = true; return changeQueue('queue_undo'); };
$('queue-undo').onclick = undoQueue;
// The queue of last time, paused where it was.
const bringBack = async () => {
  if (queue.length) return;
  const view = await invoke('resume').catch(() => null);
  if (view?.tracks.length) await setQueue(view);
};
const removeFromQueue = async i => {
  if (changing || i === status.index) return;
  const title = queue[i].title;
  if (await changeQueue('queue_remove', { index: i })) sayQueue(`Removed “${title}”.`);
};
const setQueue = async view => {
  const now = await invoke('status');
  queue = view.tracks;
  canUndo = view.undo;
  $('shuffle').setAttribute('aria-pressed', !!view.shuffled);
  const scroll = $('queue-scroll').scrollTop;
  const mixed = new Set(queue.map(t => t.album_id)).size > 1; // one album needs its cover only once
  $('queue-list').replaceChildren(...queue.map((t, i) => {
    const b = make('button', { className: 'track' }, ...(mixed ? [cover(art(t.art, 120))] : []), make('span', {}, t.title, make('small', { textContent: t.artist })), make('span', { textContent: clock(t.seconds) }));
    b.dataset.index = i;
    b.onclick = () => run('jump', { index: i });
    const grip = gripFor($('queue-list'), $('queue-scroll'), i, t.title, (from, to) => !changing && changeQueue('queue_move', { from, to }));
    const x = iconButton('extra remove', 'M6 6l12 12M18 6L6 18', 'Remove from queue', `Remove ${t.title} from the queue`);
    x.onclick = () => removeFromQueue(i);
    const row = make('li', { tip: t.title }, b, grip, x);
    row.oncontextmenu = e => menuAt(e, { name: t.title, list: [t], from: t, queued: true });
    row.onkeydown = e => { if (e.key === 'Delete') removeFromQueue(i); };
    return row;
  }));
  $('queue-list').classList.toggle('mixed', mixed);
  $('queue-scroll').scrollTop = scroll;
  $('queue-empty').hidden = queue.length > 0;
  $('queue-clear').hidden = $('queue-save').hidden = !queue.length;
  $('queue-undo').hidden = !canUndo;
  shownTrack = null; // places have moved, so mark them again
  show(now);
  mark();
};
$('queue-clear').onclick = async () => {
  const all = status.index !== null && status.index >= queue.length - 1;
  if (await changeQueue('queue_clear')) sayQueue(all ? 'Queue cleared.' : 'Cleared what was still to come.');
};
$('queue-save').onclick = () => pick('the queue', queue);
// What is left to hear, by the minute.
const drawLeft = () => {
  if (!queue.length) { $('queue-facts').textContent = ''; return; }
  const next = queue.slice((status.index ?? 0) + 1), now = queue[status.index ?? 0];
  const left = next.reduce((n, t) => n + t.seconds, Math.max(0, now.seconds - status.position));
  const text = `${next.length ? `${next.length.toLocaleString()} next · ` : ''}${length(left)} left`;
  if ($('queue-facts').textContent !== text) $('queue-facts').textContent = text;
  $('queue-clear').textContent = next.length ? 'Clear next' : 'Clear all';
};

const iconButton = (kind, path, tip, label) => {
  const b = make('button', { className: `icon ${kind}`, tip, innerHTML: `<svg viewBox="0 0 24 24"><path d="${path}"/></svg>` });
  b.setAttribute('aria-label', label);
  return b;
};
// A handle that moves its row, by dragging or with the arrow keys. `moved` makes the
// change and answers whether it worked.
const gripFor = (list, scroller, i, title, moved) => {
  const grip = iconButton('grip', 'M6 9h12M6 15h12', 'Drag to reorder', `Move ${title}. Use the up and down arrow keys.`);
  grip.onpointerdown = e => drag(e, list, scroller, i, moved);
  grip.onkeydown = async e => {
    const to = i + ({ ArrowUp: -1, ArrowDown: 1 }[e.key] ?? 0);
    if (to === i) return;
    e.preventDefault();
    e.stopPropagation();
    if (to >= 0 && to < list.children.length && await moved(i, to)) list.children[to]?.querySelector('.grip')?.focus();
  };
  return grip;
};
// The row follows the pointer through the list; the queue itself changes on release.
const drag = (e, list, scroller, from, moved) => {
  if (e.button !== 0) return;
  e.preventDefault();
  const row = list.children[from], home = row.nextSibling;
  // Places are taken from the layout, so rows that are still moving do not confuse it.
  const top = el => list.getBoundingClientRect().top + el.offsetTop - list.offsetTop;
  // A row can carry a heading; only the song itself counts.
  const middle = el => { const song = el.querySelector('.track') ?? el; return top(el) + (song === el ? 0 : song.offsetTop) + song.offsetHeight / 2; };
  const before = top(row);
  row.classList.add('dragged'); // without its heading it may be lower
  let y = e.clientY;
  const held = Math.min(Math.max(y - before, 0), row.offsetHeight);
  const pass = (near, put) => {
    const was = near.offsetTop;
    put();
    if (!still.matches) near.animate([{ transform: `translateY(${was - near.offsetTop}px)` }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
  };
  const move = () => {
    for (let near; (near = row.previousElementSibling) && y < middle(near);) pass(near, () => near.before(row));
    for (let near; (near = row.nextElementSibling) && !near.classList.contains('disc-name') && y > middle(near);) pass(near, () => near.after(row));
    const end = list.offsetHeight - row.offsetHeight, start = row.offsetTop - list.offsetTop;
    row.style.transform = `translateY(${Math.min(Math.max(y - held - top(row), -start - 6), end - start + 6)}px)`;
  };
  const follow = e => { if (e.buttons & 1) { y = e.clientY; move(); } };
  const over = scroller === $('view') ? document.querySelector('header').offsetHeight : 0, under = over && $('bar').offsetHeight;
  const edge = setInterval(() => {
    const r = scroller.getBoundingClientRect(), by = y < r.top + over + 50 ? -14 : y > r.bottom - under - 50 ? 14 : 0;
    if (by) { scroller.scrollTop += by; move(); }
  }, 30);
  const stop = keep => {
    clearInterval(edge);
    const lifted = row.style.transform;
    row.style.transform = '';
    row.classList.remove('dragged');
    if (lifted && !still.matches) row.animate([{ transform: lifted }, { transform: 'none' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
    document.removeEventListener('pointermove', follow);
    document.removeEventListener('pointerup', drop);
    document.removeEventListener('pointercancel', cancel);
    const to = [...list.children].indexOf(row);
    const back = () => { if (row.parentNode === list) list.insertBefore(row, home); };
    if (!keep) back();
    else if (to !== from) Promise.resolve(moved(from, to)).then(done => { if (!done) back(); });
  };
  const drop = () => stop(true), cancel = () => stop(false);
  document.addEventListener('pointermove', follow);
  document.addEventListener('pointerup', drop);
  document.addEventListener('pointercancel', cancel);
};
$('play-album').onclick = () => playFrom(tracks, 0);
$('shuffle-album').onclick = () => playFrom(tracks, 0, true);

// ---- Playlists

const loadPlaylists = async () => {
  try { playlists = await call('playlists'); } catch { return; }
  if (place.tab === 'playlists' && !place.album && !place.playlist && !place.artist) draw(drawn);
};
const length = seconds => seconds < 3600 ? `${Math.max(1, Math.round(seconds / 60))} min` : `${Math.floor(seconds / 3600)} h ${Math.round(seconds % 3600 / 60)} min`;
const playlistCard = p => {
  const b = make('button', { className: 'sleeve', tip: p.title }, cover(art(p.art, 360)),
    make('b', { textContent: p.title }), make('small', { textContent: count(p.songs, 'song') }));
  b.onclick = () => enter({ playlist: p });
  b.oncontextmenu = e => menuAt(e, { name: p.title, list: async () => (await call('playlist', { id: p.id })).map(e => e.track) });
  return b;
};
const showPlaylist = async (p, scroll = 0) => {
  tracks = [];
  $('view').scrollTop = scroll;
  setArt($('album-art'), art(p.art, 900));
  $('album-title').textContent = p.title;
  $('album-artist').hidden = $('versions').hidden = $('folder').hidden = true;
  $('album-facts').textContent = [count(p.songs, 'song'), length(p.seconds), p.smart && 'Smart playlist'].filter(Boolean).join(' · ');
  $('edit-playlist').hidden = p.smart;
  $('tracks').className = p.smart ? '' : 'sortable';
  $('about').textContent = p.about;
  $('about').className = 'short';
  $('about').hidden = !p.about;
  $('about-more').hidden = $('about').scrollHeight <= $('about').clientHeight + 2;
  $('play-album').textContent = 'Play';
  canPlay(false);
  $('tracks').replaceChildren();
  $('album-title').focus({ preventScroll: true });
  let list;
  try { list = await call('playlist', { id: p.id }); } catch { return; }
  if (place.playlist !== p || place.album) return; // the listener has moved on
  tracks = list.map(e => e.track);
  canPlay(tracks.length);
  $('tracks').replaceChildren(...list.map(({ track: t, place: spot }, i) => {
    const b = make('button', { className: 'track' }, make('span', { textContent: i + 1 }),
      make('span', {}, t.title, make('small', { textContent: `${t.artist} – ${t.album}` })), make('span', { textContent: clock(t.seconds) }));
    b.dataset.id = t.id;
    b.onclick = () => playFrom(tracks, i);
    const row = make('li', {}, b, adder(t));
    row.oncontextmenu = e => menuAt(e, { name: t.title, list: [t], from: t });
    if (!p.smart && spot) {
      row.prepend(gripFor($('tracks'), $('view'), i, t.title, async (from, to) => {
        const others = list.filter((_, n) => n !== from); // after which place it goes now
        try { await call('move_in_playlist', { id: p.id, place: list[from].place, after: to ? others[Math.min(to, others.length) - 1].place : null }); } catch { return false; }
        await playlistChanged(p);
        return true;
      }));
      const x = iconButton('extra remove', 'M6 6l12 12M18 6L6 18', 'Remove from playlist', `Remove ${t.title} from this playlist`);
      x.onclick = async () => {
        x.disabled = true;
        try { await call('remove_from_playlist', { id: p.id, place: spot }); } catch { x.disabled = false; return; }
        say(`Removed “${t.title}”.`, async () => {
          // Plex can only add at the end, so it is added there and then moved back.
          try {
            await call('add_to_playlist', { id: p.id, songs: [t.id] });
            const last = (await call('playlist', { id: p.id })).at(-1);
            if (last.place && last.track.id === t.id) await call('move_in_playlist', { id: p.id, place: last.place, after: i ? list[i - 1].place : null });
          } catch {}
          await playlistChanged(p);
        });
        await playlistChanged(p);
      };
      row.append(x);
    }
    return row;
  }));
  if (p.songs > tracks.length && tracks.length) $('tracks').append(make('li', { className: 'disc-name', textContent: `These are the first ${tracks.length.toLocaleString()} songs.` }));
  mark();
  $('view').scrollTop = scroll;
};
// Shows a playlist as the server now has it, keeping the place on the page.
const playlistChanged = async p => {
  try { playlists = await call('playlists'); } catch { return; }
  stale = true;
  if (place.playlist?.id !== p.id || place.album) return;
  place.playlist = playlists.find(x => x.id === p.id) ?? p;
  await showPlaylist(place.playlist, $('view').scrollTop);
};
$('edit-playlist').onclick = () => {
  if (!$('editor').hidden) return closeSheets();
  const p = place.playlist, at = $('edit-playlist').getBoundingClientRect();
  closeSheets();
  $('rename-to').value = p.title;
  $('delete').hidden = false; $('delete-sure').hidden = true;
  $('editor').hidden = false;
  $('edit-playlist').setAttribute('aria-expanded', true);
  $('editor').style.top = `${at.bottom + 6}px`;
  $('editor').style.left = `${Math.max(8, Math.min(at.left, innerWidth - $('editor').offsetWidth - 8))}px`;
  $('rename-to').select();
};
$('rename').onsubmit = async e => {
  e.preventDefault();
  const p = place.playlist, title = $('rename-to').value.trim();
  if (!title) return;
  if (title !== p.title) { try { await call('rename_playlist', { id: p.id, title }); } catch { return; } await playlistChanged(p); }
  closeSheets();
};
$('delete').onclick = () => {
  $('delete-text').textContent = `Delete “${place.playlist.title}” from your server? The songs stay in your library, but the playlist cannot be brought back.`;
  $('delete').hidden = true; $('delete-sure').hidden = false;
  $('delete-no').focus();
};
$('delete-no').onclick = () => closeSheets();
$('delete-yes').onclick = async () => {
  const p = place.playlist;
  try { await call('delete_playlist', { id: p.id }); } catch { return; }
  closeSheets();
  say(`Deleted “${p.title}”.`);
  goTo('playlists');
};
$('about-more').onclick = () => { $('about').className = ''; $('about-more').hidden = true; };

// A sheet to choose the playlist that songs go to. The one used last comes first.
let adding = null;
const pick = async (name, list) => {
  adding = { name, songs: list.map(t => t.id) };
  closeSheets();
  $('picker-title').textContent = name === 'the queue' ? 'Save the queue' : `Add “${name}”`;
  $('new-name').value = '';
  $('picker-twice').hidden = true;
  $('picker-list').hidden = $('new-playlist').hidden = false;
  const draw = () => {
    const recent = p => p.id === localStorage.lastPlaylist;
    $('picker-list').replaceChildren(...playlists.filter(p => !p.smart).sort((a, b) => recent(b) - recent(a)).map(p => {
      const b = make('button', { className: 'choice' }, make('b', { textContent: p.title }), make('small', { textContent: count(p.songs, 'song') }));
      b.onclick = () => addTo(p);
      return b;
    }));
  };
  draw();
  $('picker').hidden = false;
  $('new-name').focus();
  try { playlists = await call('playlists'); draw(); } catch {}
};
const once = async work => { // one click, one change
  for (const b of $('picker').querySelectorAll('button')) b.disabled = true;
  try { await work(); } catch {}
  for (const b of $('picker').querySelectorAll('button')) b.disabled = false;
};
const addTo = p => once(async () => {
  const { name, songs } = adding;
  const finish = async list => {
    await call('add_to_playlist', { id: p.id, songs: list });
    done(name, p.title, p.id);
  };
  const there = new Set((await call('playlist', { id: p.id })).map(e => e.track.id)), fresh = songs.filter(id => !there.has(id));
  if (fresh.length === songs.length) return finish(songs);
  const twice = songs.length - fresh.length;
  $('twice-text').textContent = songs.length === 1 ? `“${name}” is already in ${p.title}.` : fresh.length ? `${twice} of these ${songs.length} songs are already in ${p.title}.` : `All of these songs are already in ${p.title}.`;
  $('twice-new').hidden = !fresh.length;
  $('twice-new').onclick = () => once(() => finish(fresh));
  $('twice-all').onclick = () => once(() => finish(songs));
  $('picker-list').hidden = $('new-playlist').hidden = true;
  $('picker-twice').hidden = false;
});
$('twice-none').onclick = () => closeSheets();
const done = (name, title, id) => {
  localStorage.lastPlaylist = id;
  closeSheets();
  say(name === 'the queue' ? `Saved the queue to ${title}.` : `Added “${name}” to ${title}.`);
  stale = true;
  if (place.tab === 'playlists') place.playlist?.id === id ? playlistChanged(place.playlist) : loadPlaylists();
};
// An AI app made a new playlist. Undo takes away that one and no other.
const madePlaylist = ({ id, text }) => {
  const draw = () => { stale = true; if (place.tab === 'playlists') place.playlist?.id === id ? goTo('playlists') : loadPlaylists(); };
  draw();
  say(text, async () => { try { await call('delete_playlist', { id }); } catch { return; } draw(); });
};
$('new-playlist').onsubmit = e => {
  e.preventDefault();
  const title = $('new-name').value.trim(), { name, songs } = adding;
  if (title) once(async () => done(name, title, await call('new_playlist', { title, songs })));
};

// The small menu behind every + and right click: play next, play last, or a playlist.
// A right click also offers the way to the artist and the album, unless that is where you are.
let adds = null;
const openAt = (sheet, x, top, bottom) => {
  closeSheets();
  sheet.hidden = false;
  // Its size without the opening animation, which starts a little smaller.
  const width = sheet.offsetWidth, height = sheet.offsetHeight, below = bottom + height + 8 < innerHeight;
  sheet.style.left = `${Math.max(8, Math.min(x, innerWidth - width - 8))}px`;
  sheet.style.top = `${below ? bottom + 4 : Math.max(8, top - height - 4)}px`;
  sheet.style.transformOrigin = `${x + width > innerWidth - 8 ? 'right' : 'left'} ${below ? 'top' : 'bottom'}`;
};
const addMenu = (x, top, bottom, target) => {
  const { from, queued } = target, artist = from && artistOf(from), its = from && albumOf(from);
  $('add-next').hidden = $('add-last').hidden = !!queued;
  $('go-artist').hidden = !artist || (!opened && inArtist(artist));
  $('go-album').hidden = !its || (!opened && place.album?.id === its.id);
  $('go-line').hidden = $('go-artist').hidden && $('go-album').hidden;
  $('go-artist').onclick = () => go(() => openArtist(artist));
  $('go-album').onclick = () => go(() => openAlbum(its));
  openAt($('adding'), x, top, bottom);
  adds = target;
  inMenu($('adding'))[0].focus({ preventScroll: true });
};
const go = there => { closeSheets(); opened ? showPlaying(false, there) : there(); };
const inMenu = menu => [...menu.querySelectorAll('button:not([hidden])')];
const walk = e => {
  const by = { ArrowDown: 1, ArrowUp: -1 }[e.key], all = inMenu(e.currentTarget);
  if (by) { e.preventDefault(); e.stopPropagation(); all[(all.indexOf(document.activeElement) + by + all.length) % all.length].focus(); }
};
$('adding').onkeydown = $('visuals').onkeydown = walk;
const menuBelow = (button, target) => { const at = button.getBoundingClientRect(); addMenu(at.left, at.top, at.bottom, target); };
const menuAt = (e, target) => { e.preventDefault(); addMenu(e.clientX, e.clientY, e.clientY, target); };
// What the menu was opened for; an album on the shelf reads its songs only now.
const chosen = async () => { const { name, list } = adds; return { name, list: typeof list === 'function' ? await list() : list }; };
const addToQueue = async next => {
  let what;
  try { what = await chosen(); } catch { return; }
  closeSheets();
  if (what.list.length && await changeQueue('queue_add', { tracks: what.list, next })) say(next ? `“${what.name}” plays next.` : `Added “${what.name}” to the end of the queue.`);
};
$('add-next').onclick = () => addToQueue(true);
$('add-last').onclick = () => addToQueue(false);
$('add-playlist').onclick = async () => { try { const { name, list } = await chosen(); pick(name, list); } catch {} };
$('add-album').onclick = () => { menuBelow($('add-album'), { name: (album ?? place.playlist).title, list: tracks }); $('add-album').setAttribute('aria-expanded', true); };
const adder = t => {
  const b = iconButton('extra', 'M12 5v14M5 12h14', 'Add to queue or playlist', `Add ${t.title} to the queue or a playlist`);
  b.onclick = () => menuBelow(b, { name: t.title, list: [t] });
  return b;
};

// ---- What is playing

const bars = () => make('i', { className: 'bars' }, make('i'), make('i'), make('i'));
const mark = () => {
  const now = queue[status.index]?.id;
  for (const old of document.querySelectorAll('#tracks .bars')) old.remove();
  for (const b of document.querySelectorAll('#tracks .track, #song-list .track')) {
    b.setAttribute('aria-current', b.dataset.id === now);
    if (b.dataset.id === now && b.closest('#tracks')) b.firstElementChild.append(bars());
  }
  [...$('queue-list').children].forEach((row, i) => {
    const at = i - (status.index ?? 0);
    row.querySelector('.track').setAttribute('aria-current', at === 0);
    row.className = at < 0 ? 'played' : at === 0 ? 'now' : '';
    // A heading belongs to the row above it, so it stays when the first song below is dragged.
    row.dataset.above = i ? '' : at < 0 ? 'Played' : 'Now playing';
    row.dataset.below = at === -1 ? 'Now playing' : at === 0 && i < queue.length - 1 ? 'Next' : '';
  });
};
const fill = input => input.style.setProperty('--fill-to', `${100 * (input.value - input.min) / ((input.max - input.min) || 1)}%`);
let shownTrack;
const show = s => {
  status = s;
  const t = queue[s.index];
  if (t !== shownTrack) {
    shownTrack = t;
    $('now-title').textContent = t?.title ?? 'Nothing playing';
    $('now-artist').textContent = t?.artist ?? 'Pick an album to start';
    $('now-cover').hidden = !t;
    setArt($('now-art'), art(t?.art, 120));
    drawPlaying(t);
    for (const id of ['now', 'shuffle', 'previous', 'toggle', 'next', 'seek']) $(id).disabled = !t;
    document.title = t ? `${t.title} – ${t.artist}` : 'Tonearm';
    mark();
    follow(true);
  }
  const act = s.playing ? 'Pause' : 'Play';
  if ($('toggle').getAttribute('aria-label') !== act) {
    $('toggle').setAttribute('aria-label', act);
    $('toggle-shape').setAttribute('d', s.playing ? 'M7.500 6h2.500v12H7.500zM14 6h2.500v12H14z' : 'M8.700 6v12l9.500-6z');
    if (!still.matches) $('toggle-shape').animate([{ transform: 'scale(.7)', opacity: .2 }, { transform: 'none', opacity: 1 }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
  if ($('app').classList.toggle('sounding', s.playing) !== !!lock) keepLit();
  const length = s.duration || t?.seconds || 0;
  if (!seeking) { $('seek').max = length || 1; $('seek').value = s.position; }
  $('seek').setAttribute('aria-valuetext', `${clock(+$('seek').value)} of ${clock(length)}`);
  $('time').textContent = t ? `${clock(+$('seek').value)} / ${clock(length)}` : '';
  fill($('seek'));
  drawSignal();
  drawLeft();
};
$('toggle').onclick = () => run('control', { action: 'toggle' });
$('next').onclick = () => run('control', { action: 'next' });
$('previous').onclick = () => run('control', { action: 'previous' });
$('shuffle').onclick = () => { if (!changing) changeQueue('queue_shuffle', { on: $('shuffle').ariaPressed !== 'true' }); };
const repeats = { off: ['all', 'Repeat is off'], all: ['one', 'Repeating the queue'], one: ['off', 'Repeating this song'] };
const drawRepeat = mode => {
  $('repeat').dataset.mode = mode;
  $('repeat').dataset.tip = repeats[mode][1];
  $('repeat').setAttribute('aria-label', repeats[mode][1]);
};
$('repeat').onclick = async () => { try { drawRepeat(await call('repeat', { mode: repeats[$('repeat').dataset.mode][0] })); } catch {} };
$('now').onclick = () => filling ? setFill(false) : showPlaying(!opened);
$('seek').oninput = () => { seeking = true; fill($('seek')); $('time').textContent = `${clock(+$('seek').value)} / ${clock(+$('seek').max)}`; };
$('seek').onchange = async () => { await run('seek', { seconds: +$('seek').value }); seeking = false; };

// The time under the pointer, before anything is clicked.
$('seek').onpointermove = e => {
  const w = $('seek').offsetWidth, at = Math.min(1, Math.max(0, (e.offsetX - 7) / (w - 14)));
  $('seek-tip').textContent = clock(at * +$('seek').max);
  $('seek-tip').hidden = $('seek').disabled;
  $('seek-tip').style.left = `${Math.min(w - 32, Math.max(32, e.offsetX))}px`;
};
$('seek').onpointerleave = () => $('seek-tip').hidden = true;

// ---- Now playing: the cover and the queue, over the library

const drawPlaying = t => {
  $('playing-title').textContent = t?.title ?? 'Nothing playing';
  const by = t && artistOf(t), from = t && albumOf(t);
  $('playing-artist').textContent = t?.artist ?? '';
  $('playing-artist').disabled = !by;
  $('playing-artist').onclick = () => go(() => openArtist(by));
  $('playing-album').textContent = [t?.album || from?.title, from?.year].filter(Boolean).join(' · ');
  $('playing-album').disabled = !from;
  $('playing-album').onclick = () => go(() => openAlbum(from));
  drawArt();
  if (t) wake(4000); // on a filled screen a new song shows itself for a moment
  drawVisual();
  const src = art(t?.art, 120), last = $('ambient').lastElementChild;
  if ((last?.getAttribute('src') ?? '') === src) return;
  // The colours of the next cover fade in over the last ones.
  const next = make('img', { alt: '' });
  if (src) { next.src = src; $('ambient').append(next); }
  setTimeout(() => { while ($('ambient').firstElementChild && $('ambient').firstElementChild !== next) $('ambient').firstElementChild.remove(); }, src ? 1200 : 0);
};
let touched = 0;
for (const e of ['wheel', 'pointerdown', 'keydown']) $('queue').addEventListener(e, () => { touched = Date.now(); }, { passive: true });
// Keeps the current song at the top of the list, unless the listener is busy there.
const follow = smooth => {
  const now = $('queue-list').querySelector('.now');
  if (!now || $('playing').hidden || (smooth && Date.now() - touched < 5000)) return;
  const by = now.getBoundingClientRect().top - $('queue-scroll').getBoundingClientRect().top - (now.previousElementSibling ? 38 : 2); // with its heading
  $('queue-scroll').scrollBy({ top: by, behavior: smooth && !still.matches ? 'smooth' : 'instant' });
};
// Animates from the old picture to the new one. The change is made even when the animation cannot be.
const morph = async change => {
  if (still.matches || !document.startViewTransition || document.hidden) return change();
  const t = document.startViewTransition(change);
  // During the change a picture of the page lies on top and would swallow a click: hand it on.
  const through = async e => {
    if (e.target !== document.documentElement) return;
    t.skipTransition();
    await t.finished.catch(() => {});
    document.elementFromPoint(e.clientX, e.clientY)?.closest('button')?.click();
  };
  document.addEventListener('click', through);
  t.finished.catch(() => {}).then(() => document.removeEventListener('click', through));
  t.ready.catch(() => {}); // the window changed its size meanwhile, or the next one began
  await t.finished.catch(() => {});
};
let opened = false; // known at once, while the view itself changes a moment later
const showPlaying = (open, then, move = true) => {
  const change = () => {
    open = opened; // of several quick changes the last one counts, in whatever order they are drawn
    $('playing').hidden = !open;
    $('app').classList.toggle('playing', open);
    $('view').inert = document.querySelector('header').inert = open;
    for (const id of ['now', 'queue-button']) $(id).setAttribute('aria-expanded', open);
    $('now').setAttribute('aria-label', open ? 'Back to the library' : 'Show what is playing');
    if (open) { $('notice').hidden = true; follow(false); }
    drawVisual();
    then?.();
  };
  if (open === opened) return;
  opened = open;
  if (filling) setFill(false);
  closeSheets();
  // The small cover in the player grows into the big one, and back.
  move ? morph(change) : change();
};
// On a filled screen the queue is one step back, in the player that still has the whole screen.
$('queue-button').onclick = () => filling ? setFill(false, true) : showPlaying(!opened);
$('playing-close').onclick = () => showPlaying(false);
const drawArt = () => setArt($('playing-art'), art(queue[status.index]?.art, full ? 1600 : 900));

// ---- Full screen: the whole player (F11), or only the visualizer or cover (F)

let full = false, filling = false, fullBefore = false, awake = 0, lock = null;
const setFull = on => run('full_screen', { on });
let filled = Promise.resolve(); // the changes, one after the other
const setFill = (on, keep = fullBefore) => {
  if (on === filling || (on && !queue.length)) return;
  if (on) {
    if ($('playing').hidden) showPlaying(true, null, false);
    fullBefore = full;
  }
  filling = on;
  closeSheets();
  return filled = filled.then(async () => {
    if ($('app').classList.contains('fill') === on) return; // changed one's mind meanwhile
    const change = () => {
      $('app').classList.toggle('fill', on);
      $('queue').inert = on;
      $('visual-fill').dataset.tip = on ? 'Back (Esc)' : 'Fill the screen (F)';
      $('visual-fill').setAttribute('aria-label', on ? 'Back to the player' : 'Fill the screen');
      if (!on) follow(false);
    };
    const leave = !on && !keep && full;
    if ($('app').classList.contains('drawing')) await grow(on, change, leave);
    else {
      if (on && !full) await sized(true);
      await morph(change);
      if (leave) await sized(false);
    }
    wake();
    keepLit();
  }).catch(console.error);
};
/** Gives the window the whole screen, or takes it back, and waits until it has its new size. `at` is called with each size on the way. */
const sized = async (on, at) => {
  const before = innerWidth * innerHeight, moved = () => at?.();
  addEventListener('resize', moved);
  await setFull(on);
  // Some systems take a while, and some do it in steps.
  for (let last = 0, same = 0, i = 0; i < 90 && same < 3; i++) { await frameDrawn(); const now = innerWidth * innerHeight; same = now === last && (now !== before || i > 25) ? same + 1 : 0; last = now; }
  removeEventListener('resize', moved);
};
const frameDrawn = () => new Promise(r => { const t = setTimeout(r, 100); requestAnimationFrame(() => { clearTimeout(t); r(); }); }); // hidden windows draw no frames
// The picture stays where it is while all around it goes dark. Then the window changes, which nobody sees, and the
// picture itself grows from its place to the edges, or goes back to it. It is never stretched: more of it comes in sight.
let home = null; // where on the screen it was before
const grow = async (on, change, leave) => {
  const app = $('app').classList, cover = $('playing-cover'), box = () => { const { x, y, width, height } = cover.getBoundingClientRect(); return { x, y, width, height }; };
  const calm = still.matches, all = () => ({ x: 0, y: 0, width: innerWidth, height: innerHeight });
  const put = b => { Object.assign(cover.style, b ? { position: 'fixed', inset: 'auto', left: b.x + 'px', top: b.y + 'px', width: b.width + 'px', height: b.height + 'px' } : { position: '', inset: '', left: '', top: '', width: '', height: '' }); };
  // From or to the small place `b`, seen from the whole screen.
  const travel = async b => {
    const w = all(), k = b.height / w.height, side = Math.max(0, (w.width - b.width / k) / 2), round = 14 / k;
    const small = { transform: `translate(${b.x + b.width / 2 - w.width / 2}px,${b.y + b.height / 2 - w.height / 2}px) scale(${k})`, clipPath: `inset(0 ${side}px round ${round}px)` }, large = { transform: 'none', clipPath: 'inset(0 0px round 0px)' };
    if (calm) return;
    // The first pictures of a new size take longest, so they are drawn before anything moves.
    Object.assign(cover.style, on ? small : { transform: 'translateZ(0)', clipPath: 'inset(0 .02px round .02px)' });
    if (on) stage?.room(b.width / b.height, 0);
    await frameDrawn(); await frameDrawn(); stage?.done();
    await steady();
    const time = 520;
    stage?.room(on ? undefined : b.width / b.height, time / 1000);
    const a = cover.animate(on ? [small, large] : [large, small], { duration: time, easing: on ? 'cubic-bezier(.35,0,.15,1)' : 'cubic-bezier(.5,0,.15,1)', fill: 'forwards' });
    Object.assign(cover.style, { transform: '', clipPath: '' });
    await Promise.race([a.finished, new Promise(r => setTimeout(r, time + 300))]).catch(() => {});
    return a;
  };
  const onScreen = b => ({ ...b, x: b.x + screenX, y: b.y + screenY }), inWindow = b => ({ ...b, x: b.x - screenX, y: b.y - screenY });
  app.add('shifting');
  try {
    if (on) {
      const place = box();
      home = full ? null : onScreen(place);
      await rest(calm ? 60 : 110); // until it is dark
      put(place);
      if (!full) await sized(true, () => put(inWindow(home)));
      const from = home ? inWindow(home) : place;
      put(null); change();
      const a = await travel(from); a?.cancel();
    } else {
      // Where it will be: as it would lie now, or where it was in the window.
      app.remove('fill'); const here = box(); app.add('fill');
      const to = leave ? home ? inWindow(home) : { ...here, x: (innerWidth - here.width) / 2 } : here, a = await travel(to);
      const back = () => { a?.cancel(); put(leave && home ? inWindow(home) : null); };
      app.remove('fill'); back(); change();
      if (leave) await sized(false, back);
      put(null);
      await frameDrawn();
    }
  } finally { put(null); Object.assign(cover.style, { transform: '', clipPath: '' }); stage?.room(undefined, 0); app.remove('shifting'); }
};
/** Waits until the page draws evenly again, but not for long. */
const steady = async () => { for (let i = 0, good = 0, last = performance.now(); i < 30 && good < 2; i++) { await frameDrawn(); const now = performance.now(); good = now - last < 24 ? good + 1 : 0; last = now; } };
const rest = ms => new Promise(r => setTimeout(r, ms));
// The bar and the pointer go when nothing moves, and come back at once.
const wake = (ms = 2600) => {
  $('app').classList.add('awake');
  clearTimeout(awake);
  if (filling) awake = setTimeout(() => {
    const busy = sheets.some(([, s]) => !$(s).hidden) || seeking || $('bar').matches(':hover') || (byKeys && $('bar').matches(':focus-within'));
    busy ? wake() : $('app').classList.remove('awake');
  }, ms);
};
let pointer = '';
document.addEventListener('pointermove', e => { const at = `${e.screenX} ${e.screenY}`; if (filling && at !== pointer) wake(); pointer = at; }, { passive: true });
for (const e of ['pointerdown', 'keydown']) document.addEventListener(e, () => { if (filling) wake(); }, { capture: true, passive: true });
// The screen stays on while there is something to watch.
const keepLit = async () => {
  const want = filling && status.playing && !document.hidden;
  if (want && !lock) { lock = 'asked'; try { lock = await navigator.wakeLock.request('screen'); lock.onrelease = () => { lock = null; }; } catch { lock = null; } }
  else if (!want && lock?.release) lock.release();
};
document.addEventListener('visibilitychange', () => keepLit());
const drawFull = on => {
  full = on;
  for (const e of handles) e.dataset.tauriDragRegion = on ? 'false' : 'deep'; // the whole screen has nowhere to go
  $('app').classList.toggle('full', on);
  const text = on ? 'Leave full screen' : 'Full screen';
  $('playing-full').setAttribute('aria-label', text);
  $('playing-full').dataset.tip = `${text} (F11)`;
  $('menu-full').textContent = text;
  drawArt();
  if (!on) { fullBefore = false; setFill(false, true); } // ended by the system
};
$('playing-full').onclick = () => setFull(!full);
$('menu-full').onclick = () => { closeSheets(); setFull(!full); };
$('visual-fill').onclick = () => setFill(!filling);

// ---- The window: no title bar, so its buttons are here, and it is moved by any empty place at the top
const handles = document.querySelectorAll('[data-tauri-drag-region=deep]');
const frame = window.__TAURI__.window.getCurrentWindow();
document.documentElement.classList.toggle('mac', /Mac/.test(navigator.userAgent)); // the system puts its own buttons there
$('minimise').onclick = () => frame.minimize();
$('maximise').onclick = () => frame.toggleMaximize();
$('close').onclick = () => frame.close();
const drawLarge = on => {
  $('window').classList.toggle('large', on);
  $('maximise').dataset.tip = on ? 'Restore' : 'Maximise';
  $('maximise').setAttribute('aria-label', $('maximise').dataset.tip);
};

// ---- Visualizers: in the place of the cover, chosen as in Plexamp

let kinds = null, stage = null, coloured = null; // loaded when first needed
let pictures; // the listener's photos for one of them: undefined before we asked, null without a folder
let visual = { on: localStorage.visualOn === 'yes', id: localStorage.visual };
const loadVisuals = async () => {
  kinds ??= await import('./visuals/index.js');
  if (!kinds.visuals.some(v => v.id === visual.id)) visual.id = kinds.visuals[0].id;
  return kinds;
};
const askPictures = async () => pictures === undefined ? pictures = await invoke('photos', { choose: false }) : pictures;
const withPictures = id => kinds.visuals.find(v => v.id === id)?.photos;
// Photos stay where they are. Nothing changes when no folder is chosen, or when there are none in it.
const choosePictures = async id => {
  const found = await run('photos', { choose: true });
  if (!found) return;
  if (!found.count) return say(`There are no photos in “${found.folder}” that can be shown. JPEG, PNG and WebP can.`);
  pictures = found;
  $('notice').hidden = true;
  await setVisual({ on: true, id }, true);
};
const takeColours = () => {
  const t = queue[status.index], src = art(t?.art, 64);
  if (!stage || !src || coloured === src) return;
  coloured = src;
  const image = Object.assign(new Image(), { crossOrigin: 'anonymous', src });
  image.decode().then(() => { if (coloured === src) stage.facts.cover = kinds.coloursOf(image); }, () => {});
};
const drawVisual = async afresh => {
  const on = visual.on && !!queue.length;
  $('playing-cover').classList.toggle('visual', on);
  $('app').classList.toggle('drawing', on);
  $('visual-fill').disabled = !queue.length;
  if (!queue.length) setFill(false);
  $('visual-switch').disabled = $('visual-choose').disabled = !queue.length;
  $('visual-switch').setAttribute('aria-label', on ? 'Show the cover' : 'Show the visualizer');
  if (!on || $('playing').hidden) {
    if (stage) { stage.stop(); run('hear_no_more'); }
    return;
  }
  try {
    await loadVisuals();
    if (withPictures(visual.id) && !(await askPictures())?.count) {
      pictures = undefined; // the disk may be there next time
      setVisual({ on: false });
      return say('Your photos are not there. Right-click the cover to choose a folder.');
    }
    const more = { outline: args => invoke('outline', args), photos: () => invoke('photos', { choose: false }), photo: number => invoke('photo', { number }), length: () => status.duration };
    stage ??= kinds.stage($('visual'), args => invoke('hear', args), more, () => still.matches, lostVisual);
    if (!stage) return noVisual();
    takeColours();
    if (visual.on && !$('playing').hidden) await stage.show(visual.id, afresh === true);
  } catch (e) { console.error(e); noVisual(); }
};
// The system may take the graphics away, after sleep or a driver update. Start afresh, but not over and over.
let lost = -1e9;
const lostVisual = () => {
  const often = performance.now() - lost < 10000;
  lost = performance.now();
  stage = coloured = null;
  $('visual').replaceWith($('visual').cloneNode());
  often ? noVisual() : drawVisual();
};
const noVisual = () => { stage = null; setVisual({ on: false }); say('The visualizer could not be drawn on this computer.'); };
const setVisual = (change, afresh) => {
  Object.assign(visual, change);
  localStorage.visualOn = visual.on ? 'yes' : '';
  if (visual.id) localStorage.visual = visual.id;
  return drawVisual(afresh);
};
const stepVisual = async by => { await loadVisuals(); await askPictures(); const all = kinds.visuals.filter(v => !v.photos || pictures?.count), at = all.findIndex(v => v.id === visual.id); setVisual({ on: true, id: visual.on ? all[(at + by + all.length) % all.length].id : visual.id }); };
$('visual-switch').onclick = () => setVisual({ on: !visual.on });
const visualMenu = async (x, top, bottom) => {
  await loadVisuals(); await askPictures();
  const row = (name, on, change) => {
    const b = make('button', { textContent: name, role: 'menuitemradio', ariaChecked: String(on) });
    b.onclick = () => { closeSheets(); withPictures(change.id) && !pictures?.count ? choosePictures(change.id) : setVisual(change); };
    return b;
  };
  const rows = photos => kinds.visuals.filter(v => !!v.photos === photos).map(v => row(v.name, visual.on && v.id === visual.id, { on: true, id: v.id }));
  const other = make('button', { textContent: pictures ? 'Other photos…' : 'Choose photos…', role: 'menuitem' });
  other.onclick = () => { closeSheets(); choosePictures(withPictures(visual.id) ? visual.id : 'drift'); };
  $('visuals').replaceChildren(row('Cover', !visual.on, { on: false }), ...rows(false), make('hr'), ...rows(true), other);
  openAt($('visuals'), x, top, bottom);
  $('visual-choose').setAttribute('aria-expanded', true);
  $('visuals').querySelector('[aria-checked=true]').focus({ preventScroll: true });
};
$('playing-cover').oncontextmenu = e => { e.preventDefault(); if (queue.length) visualMenu(e.clientX, e.clientY, e.clientY); };
$('visual-choose').onclick = () => { const r = $('visual-choose').getBoundingClientRect(); $('visuals').hidden ? visualMenu(r.left, r.top, r.bottom) : closeSheets(); };

// ---- Sound output

const verdicts = {
  'bit-perfect': ['Bit-perfect', 'Every sample reaches your device exactly as it is stored in the file.'],
  'untouched': ['Untouched', 'Nothing is changed on the way to your device. The file itself is a compressed format.'],
  'equalizer': ['Equalizer on', 'The equalizer shapes the sound for this output. Everything else is left as it is. Switch it off for bit-perfect sound.', 'EQ'],
  'volume': ['Volume applied', 'The volume control is changing the samples. For bit-perfect sound use 100% and turn it down on your amplifier or DAC.'],
  'converted': ['Converted', 'This output does not accept the file’s own format, so it is being converted.'],
  'shared': ['Shared', 'Your system mixes this with other sounds and may change it on the way.'],
};
const drawSignal = () => {
  const g = status.signal, pure = out.profile.pure;
  let [name, text, short = name] = g ? verdicts[g.verdict] : [pure ? 'Pure' : 'Shared', 'Play something to see what reaches your device.'];
  if (g?.equalizer && short !== 'EQ') { short = `${name} · EQ`; text += ' The equalizer is on.'; }
  const loud = tooLoud();
  if (loud) { short = 'Too loud'; text = loudText; }
  const clean = g && (g.verdict === 'bit-perfect' || g.verdict === 'untouched');
  const label = clean ? `${name} · ${g.source_bits ? g.source_bits + '/' : ''}${+(g.source_rate / 1000).toFixed(1)}` : short;
  if ($('signal-text').textContent !== label) $('signal-text').textContent = label;
  $('signal').classList.toggle('clean', !!clean);
  $('signal').classList.toggle('loud', loud);
  if (!$('equalizer').hidden) drawLevel();
  if ($('output').hidden) return;
  $('verdict').textContent = name;
  $('explain').textContent = text;
  $('path').hidden = !g;
  const row = (k, v) => [make('dt', { textContent: k }), make('dd', { textContent: v })];
  if (g) $('path').replaceChildren(
    ...row('File', `${codecName(g.codec)}${g.source_bits ? ` ${g.source_bits}-bit` : ''} ${khz(g.source_rate)}`),
    ...row('Device', `${khz(g.output_rate)}${g.verdict === 'shared' ? ', shared' : ', exclusive'}`));
  $('full-volume').hidden = !(g?.verdict === 'volume');
};
const drawOutput = o => {
  if (o) out = o;
  const { pure, volume } = out.profile;
  $('volume').value = volume; fill($('volume'));
  $('volume').setAttribute('aria-valuetext', `${Math.round(volume)}%`);
  for (const b of $('mode').children) b.setAttribute('aria-pressed', String(pure) === b.dataset.pure);
  $('mode-text').textContent = pure ? 'Only Tonearm can use this output while it plays.' : 'Other apps can play through this output too.';
  const list = out.devices.some(d => d.id === out.device) ? out.devices : [...out.devices, { id: out.device, name: 'Not connected' }];
  $('devices').replaceChildren(...list.map(d => {
    const b = make('button', { className: 'device', textContent: d.name });
    b.setAttribute('aria-pressed', d.id === out.device);
    b.onclick = () => setOutput(d.id, null);
    return b;
  }));
  drawEqualizer();
  drawSignal();
};
const setOutput = async (device, pure) => { try { drawOutput(await call('set_output', { device, pure })); } catch {} };
$('mode').onclick = e => { if (e.target.dataset.pure) setOutput(out.device, e.target.dataset.pure === 'true'); };
const setVolume = (volume, save) => {
  volume = Math.min(100, Math.max(0, volume));
  out.profile.volume = volume;
  $('volume').value = volume; fill($('volume'));
  $('volume').setAttribute('aria-valuetext', `${Math.round(volume)}%`);
  return run('set_volume', { volume, save });
};
$('volume').oninput = () => setVolume(+$('volume').value, false);
$('volume').onchange = () => setVolume(+$('volume').value, true);
$('full-volume').onclick = () => setVolume(100, true);

// ---- Equalizer: one for each output

const loudText = 'A few peaks were too loud and were cut off. Turn the volume down a little.';
let loudUntil = 0, clippedBefore = 0;
const tooLoud = () => {
  if (status.clipped > clippedBefore) loudUntil = Date.now() + 6000;
  clippedBefore = status.clipped ?? 0;
  return Date.now() < loudUntil && !!status.signal?.equalizer;
};
const wide = 600, high = 240, lowest = 20, highest = 20000;
const xOf = f => wide * Math.log(f / lowest) / Math.log(highest / lowest);
const fOf = x => lowest * (highest / lowest) ** (x / wide);
const yOf = g => high / 2 - g / span * (high / 2 - 14);
const gOf = y => (high / 2 - y) / (high / 2 - 14) * span;
const signed = g => `${g > 0 ? '+' : g < 0 ? '−' : ''}${Math.abs(g).toFixed(1)} dB`;
const shapes = { peak: 'Bell', low: 'Low shelf', high: 'High shelf' };
let span = 12, point = 0, dragging = false;

// Decibels of one band at a frequency; the same formulas as in the engine.
const bandAt = (b, f, rate) => {
  const a = 10 ** (b.gain / 40), w = 2 * Math.PI * Math.min(b.frequency, rate * .49) / rate, c = Math.cos(w), al = Math.sin(w) / (2 * b.q);
  let up, down;
  if (b.kind === 'peak') { up = [1 + al * a, -2 * c, 1 - al * a]; down = [1 + al / a, -2 * c, 1 - al / a]; }
  else {
    const t = b.kind === 'low' ? 1 : -1, k = 2 * Math.sqrt(a) * al, p = a + 1, m = t * (a - 1);
    up = [a * (p - m * c + k), 2 * a * (m - p * c), a * (p - m * c - k)]; down = [p + m * c + k, -2 * (m + p * c), p + m * c - k];
  }
  const x = 2 * Math.PI * f / rate, power = ([p, q, r]) => (p + q * Math.cos(x) + r * Math.cos(2 * x)) ** 2 + (q * Math.sin(x) + r * Math.sin(2 * x)) ** 2;
  return 10 * Math.log10(power(up) / power(down));
};
const line = bands => {
  const rate = status.signal?.output_rate ?? 48000;
  return Array.from({ length: 301 }, (_, i) => `${i ? 'L' : 'M'}${i * 2} ${yOf(bands.reduce((s, b) => s + bandAt(b, fOf(i * 2), rate), 0)).toFixed(1)}`).join('');
};
const svg = (tag, attributes, text = '') => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in attributes) e.setAttribute(k, attributes[k]);
  e.textContent = text;
  return e;
};
const origin = eq => eq.source === 'you' ? 'changed by you' : eq.source === 'file' ? 'from a file' : eq.source && `measured by ${eq.source}`;

const drawLevel = () => {
  const { eq, preamp } = out.equalizer;
  $('eq-level').textContent = tooLoud() ? loudText : eq.on && preamp ? `${Math.abs(preamp).toFixed(1)} dB quieter, to leave room for the boosts.` : '';
};
const drawEqualizer = () => {
  const { available, eq } = out.equalizer, { bands } = eq;
  $('eq-quick').checked = $('eq-on').checked = eq.on && !!bands.length;
  $('eq-quick').disabled = $('eq-open').disabled = !available;
  $('eq-short').textContent = !available ? 'Needs the sound engine that comes with Tonearm' : eq.name || (bands.length ? 'Your own curve' : 'Choose your headphones');
  if ($('equalizer').hidden) return;
  $('eq-device').textContent = `For ${out.devices.find(d => d.id === out.device)?.name ?? 'this output'}`;
  $('eq-name').replaceChildren(...(bands.length ? [make('b', { textContent: eq.name || 'Your own curve' }), make('small', { textContent: eq.name ? origin(eq) : '' })] : []));
  $('eq-hint').hidden = !!bands.length;
  $('eq-clear').disabled = !bands.length;
  $('eq-add').disabled = bands.length >= 32;
  if (!dragging) span = [12, 18, 24].find(s => bands.every(b => Math.abs(b.gain) <= s)) ?? 24;
  point = Math.max(0, Math.min(point, bands.length - 1));
  const chosen = bands[point], grid = [], step = span / 2;
  for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) grid.push(svg('path', { class: 'grid', d: `M${xOf(f)} 0V${high}` }), svg('text', { x: xOf(f) + 5, y: high - 7 }, f < 1000 ? f : `${f / 1000}k`));
  for (const g of [-step, 0, step]) grid.push(svg('path', { class: g ? 'grid' : 'grid zero', d: `M0 ${yOf(g)}H${wide}` }), svg('text', { x: 6, y: yOf(g) - 5 }, g ? signed(g).replace('.0', '') : '0'));
  $('eq-drawing').replaceChildren(...grid,
    ...(chosen ? [svg('path', { class: 'one', d: `${line([chosen])}V${yOf(0)}H0Z` })] : []),
    svg('path', { class: 'curve', d: line(bands) }));
  $('equalizer').classList.toggle('flat', !eq.on);
  while ($('eq-points').children.length > bands.length) $('eq-points').lastChild.remove();
  while ($('eq-points').children.length < bands.length) $('eq-points').append(newPoint($('eq-points').children.length));
  bands.forEach((b, i) => {
    const p = $('eq-points').children[i];
    p.style.left = `${Math.min(100, Math.max(0, 100 * xOf(b.frequency) / wide))}%`;
    p.style.top = `${100 * yOf(b.gain) / high}%`;
    p.setAttribute('aria-pressed', i === point);
    p.setAttribute('aria-label', `${shapes[b.kind]}, ${Math.round(b.frequency)} Hz, ${signed(b.gain)}`);
  });
  $('eq-band').hidden = !chosen;
  if (chosen) {
    const put = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v; };
    $('eq-kind').value = chosen.kind;
    put('eq-frequency', Math.round(chosen.frequency)); put('eq-gain', chosen.gain.toFixed(1)); put('eq-q', +chosen.q.toFixed(2));
  }
  drawLevel();
};

// Changes are heard while they are made. One is on its way at a time, and the last one always arrives.
let waiting = null, sending = false;
const sendEqualizer = async save => {
  waiting = { eq: out.equalizer.eq, save: save || !!waiting?.save, device: out.device };
  if (sending) return;
  sending = true;
  while (waiting) {
    const { device, ...args } = waiting;
    waiting = null;
    if (device !== out.device) continue; // another output was chosen meanwhile
    try { const { preamp } = await call('set_equalizer', args); if (device === out.device) out.equalizer.preamp = preamp; } catch {}
  }
  sending = false;
  drawLevel();
};
const setEqualizer = (eq, save = true) => { out.equalizer.eq = eq; drawEqualizer(); return sendEqualizer(save); };
const changeBand = (i, change, save = true) => {
  const { eq } = out.equalizer;
  return setEqualizer({ ...eq, source: eq.name ? 'you' : '', bands: eq.bands.map((b, n) => n === i ? { ...b, ...change } : b) }, save);
};
const within = (v, from, to) => Math.min(to, Math.max(from, v));
const addPoint = (frequency, gain) => {
  const { eq } = out.equalizer;
  if (eq.bands.length >= 32) return;
  point = eq.bands.length;
  setEqualizer({ ...eq, on: true, source: eq.name ? 'you' : '', bands: [...eq.bands, { kind: 'peak', frequency: Math.round(frequency), gain: +gain.toFixed(1), q: 1 }] });
  $('eq-points').children[point]?.focus({ preventScroll: true });
};
const removePoint = i => {
  const { eq } = out.equalizer;
  setEqualizer({ ...eq, source: eq.name ? 'you' : '', bands: eq.bands.filter((_, n) => n !== i) });
  ($('eq-points').children[point] ?? $('eq-add')).focus({ preventScroll: true });
};
const newPoint = i => {
  const p = make('button', { className: 'point' });
  const choose = () => { if (point !== i) { point = i; drawEqualizer(); } };
  p.onfocus = choose;
  p.onpointerdown = e => {
    if (e.button) return;
    choose();
    p.setPointerCapture(e.pointerId);
    const area = $('eq-graph').getBoundingClientRect(), b = out.equalizer.eq.bands[i];
    // The point stays where it was taken hold of.
    const offX = e.clientX - area.left - xOf(b.frequency) / wide * area.width, offY = e.clientY - area.top - yOf(b.gain) / high * area.height;
    let moved = false;
    p.onpointermove = m => {
      if (!moved && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 3) return;
      moved = dragging = true;
      changeBand(i, {
        frequency: Math.round(within(fOf((m.clientX - area.left - offX) / area.width * wide), lowest, highest)),
        gain: +within(gOf((m.clientY - area.top - offY) / area.height * high), -span, span).toFixed(1),
      }, false);
    };
    p.onpointerup = p.onpointercancel = () => {
      p.onpointermove = p.onpointerup = p.onpointercancel = null;
      dragging = false;
      if (moved) { drawEqualizer(); sendEqualizer(true); }
    };
  };
  p.onkeydown = e => {
    const b = out.equalizer.eq.bands[i], fine = e.shiftKey;
    const step = { ArrowUp: { gain: 1 }, ArrowDown: { gain: -1 }, ArrowRight: { frequency: 1 }, ArrowLeft: { frequency: -1 } }[e.key];
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removePoint(i); }
    if (!step) return;
    e.preventDefault(); e.stopPropagation();
    changeBand(i, step.gain
      ? { gain: +within(b.gain + step.gain * (fine ? .1 : .5), -24, 24).toFixed(1) }
      : { frequency: Math.round(within(b.frequency * 2 ** (step.frequency / (fine ? 48 : 12)), lowest, highest)) });
  };
  p.addEventListener('wheel', e => { e.preventDefault(); choose(); changeBand(i, { q: +within(out.equalizer.eq.bands[i].q * 1.1 ** -Math.sign(e.deltaY), .1, 20).toFixed(2) }); }, { passive: false });
  return p;
};
$('eq-graph').ondblclick = e => {
  if (e.target.closest('.point')) return;
  const area = $('eq-graph').getBoundingClientRect();
  addPoint(within(fOf((e.clientX - area.left) / area.width * wide), lowest, highest), within(gOf((e.clientY - area.top) / area.height * high), -span, span));
};
$('eq-add').onclick = () => addPoint(1000, 3);
$('eq-remove').onclick = () => removePoint(point);
$('eq-kind').onchange = e => changeBand(point, { kind: e.target.value });
for (const [id, key] of [['eq-frequency', 'frequency'], ['eq-gain', 'gain'], ['eq-q', 'q']]) {
  const field = $(id);
  field.oninput = () => { if (field.value !== '' && field.validity.valid | field.validity.stepMismatch) changeBand(point, { [key]: +field.value }); };
  // What cannot be used goes back to what is heard.
  field.onblur = () => drawEqualizer();
  field.onkeydown = e => { if (e.key === 'Enter') field.blur(); };
}
const replaceEqualizer = (eq, text) => {
  const before = out.equalizer.eq, device = out.device;
  point = 0;
  setEqualizer(eq);
  if (before.bands.length || eq.source === 'file') say(text, before.bands.length ? () => { if (device === out.device) setEqualizer(before); } : null);
};
$('eq-clear').onclick = () => replaceEqualizer({ on: false, name: '', source: '', bands: [] }, 'The equalizer is empty again.');
const switchEqualizer = on => {
  if (on && !out.equalizer.eq.bands.length) { openEqualizer(); drawEqualizer(); $('eq-search').focus(); return; }
  setEqualizer({ ...out.equalizer.eq, on });
};
$('eq-quick').onchange = $('eq-on').onchange = e => switchEqualizer(e.target.checked);
const openEqualizer = () => {
  closeSheets();
  $('equalizer').hidden = false;
  $('signal').setAttribute('aria-expanded', true);
  drawEqualizer();
};
$('eq-open').onclick = () => { openEqualizer(); $(out.equalizer.eq.bands.length ? 'eq-on' : 'eq-search').focus({ preventScroll: true }); };

// Headphones by name, measured by others and turned into bands by AutoEq.
let wanted = 0;
const showFound = list => {
  $('eq-found').hidden = !list;
  $('eq-search').setAttribute('aria-expanded', !!list);
  if (!list) return;
  $('eq-found').replaceChildren(...(list.length ? list.map(h => {
    const b = make('button', { className: 'choice' }, make('b', { textContent: h.name }), make('small', { textContent: `Measured by ${h.source}` }));
    b.onclick = async () => {
      try {
        const eq = await call('headphones', { id: h.id });
        $('eq-search').value = '';
        showFound(null);
        replaceEqualizer(eq, `The equalizer is set for ${h.name}.`);
        $('eq-on').focus({ preventScroll: true });
      } catch {}
    };
    return b;
  }) : [make('p', { className: 'soft', textContent: 'Not in the list. Try only the model number, or open a file.' })]));
  $('eq-found').scrollTop = 0;
};
$('eq-search').oninput = async () => {
  const query = $('eq-search').value.trim(), mine = ++wanted;
  if (query.length < 2) return showFound(null);
  try { const list = await call('find_headphones', { query }); if (mine === wanted) showFound(list); } catch {}
};
$('eq-find').onkeydown = e => {
  const all = [...$('eq-found').querySelectorAll('button')], at = all.indexOf(document.activeElement);
  if (e.key === 'Escape' && !$('eq-found').hidden) { e.stopPropagation(); $('eq-search').value = ''; wanted++; showFound(null); $('eq-search').focus(); }
  if (e.key === 'Enter' && document.activeElement === $('eq-search')) all[0]?.click();
  const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!by || $('eq-found').hidden) return;
  e.preventDefault(); e.stopPropagation();
  (all[at + by] ?? (by < 0 ? $('eq-search') : all.at(-1)))?.focus();
};
$('eq-open-file').onclick = () => $('eq-file').click();
$('eq-file').onchange = async () => {
  const [file] = $('eq-file').files;
  $('eq-file').value = '';
  if (!file) return;
  if (file.size > 1e6) return say('This file is too large for an equalizer.');
  try {
    const [eq, left] = await call('read_equalizer', { text: await file.text() });
    const name = file.name.replace(/\.\w+$/, '').replace(/ ?ParametricEQ$/i, '');
    replaceEqualizer({ ...eq, name, source: 'file' }, left ? `Opened “${name}”. ${left === 1 ? 'One filter is' : `${left} filters are`} of a kind Tonearm does not have and ${left === 1 ? 'was' : 'were'} left out.` : `Opened “${name}”.`);
  } catch {}
};

// ---- Sheets: one open at a time

const sheets = [['signal', 'output'], ['menu-button', 'menu'], ['filter-button', 'filters'], ['add-album', 'adding'], ['add-album', 'picker'], ['edit-playlist', 'editor'], ['visual-choose', 'visuals'], ['signal', 'equalizer']];
const closeSheets = () => sheets.forEach(([b, s]) => { $(s).hidden = true; $(b).setAttribute('aria-expanded', false); });
for (const [button, sheet] of sheets) if (['output', 'menu', 'filters'].includes(sheet)) $(button).onclick = () => {
  const open = $(sheet).hidden && $(button).getAttribute('aria-expanded') !== 'true';
  closeSheets();
  $(sheet).hidden = !open;
  $(button).setAttribute('aria-expanded', open);
  if (open && sheet === 'output') drawOutput();
};
document.addEventListener('pointerdown', e => {
  if (!sheets.some(([b, s]) => $(s).contains(e.target) || $(b).contains(e.target))) closeSheets();
});

// Segmented controls: the light part slides to what was chosen.
for (const s of document.querySelectorAll('.segments')) {
  const slide = () => {
    const on = s.querySelector('[aria-pressed=true]');
    if (!on?.offsetWidth) return;
    s.style.setProperty('--x', `${on.offsetLeft}px`);
    s.style.setProperty('--w', `${on.offsetWidth}px`);
    requestAnimationFrame(() => s.classList.add('set')); // the first place is taken without a move
  };
  new ResizeObserver(slide).observe(s);
  new MutationObserver(slide).observe(s, { subtree: true, attributeFilter: ['aria-pressed'] });
}
// The top bar becomes a surface only when something is underneath it.
$('view').onscroll = () => document.querySelector('header').classList.toggle('over', $('view').scrollTop > 4);

// The browser's own menu has no place here, except where text can be copied.

// ---- Tooltips. The system's own lie above everything, menus too, and some systems keep an old one.

let tipFor = null, tipTimer;
const tipOff = () => { clearTimeout(tipTimer); $('tip').hidden = true; };
const showTip = (x, y) => {
  // What lies behind an open panel has none.
  if (!tipFor.isConnected || sheets.some(([, s]) => !$(s).hidden && !$(s).contains(tipFor))) return;
  $('tip').textContent = tipFor.dataset.tip;
  $('tip').hidden = false;
  const { offsetWidth: w, offsetHeight: h } = $('tip');
  $('tip').style.left = `${Math.max(8, Math.min(x - w / 2, innerWidth - w - 8))}px`;
  $('tip').style.top = `${y + 22 + h < innerHeight ? y + 22 : y - h - 10}px`;
  tipTimer = setTimeout(tipOff, 5000);
};
// It comes when the pointer rests.
document.addEventListener('pointermove', e => {
  const on = e.target.closest?.('[data-tip]');
  if (on && on === tipFor && !$('tip').hidden) return;
  tipOff();
  tipFor = on;
  if (on && !e.buttons && e.pointerType !== 'touch') tipTimer = setTimeout(showTip, 600, e.clientX, e.clientY);
});
for (const what of ['pointerdown', 'keydown', 'scroll', 'wheel']) document.addEventListener(what, tipOff, { capture: true, passive: true });
document.documentElement.addEventListener('pointerleave', tipOff);
document.addEventListener('contextmenu', e => { if (!e.target.closest('input,#about,#folder')) e.preventDefault(); });

// ---- Keyboard

// A button that was clicked keeps the focus, but the space bar should still pause the music.
// Only someone who moves with the keyboard presses buttons with it.
let byKeys = false;
document.addEventListener('pointerdown', () => { byKeys = false; }, true);
document.addEventListener('keydown', e => { if (/^(Tab|Arrow|Enter)/.test(e.key)) byKeys = true; }, true);

document.addEventListener('keydown', e => {
  if (e.key === 'F11' || (e.ctrlKey && e.metaKey && e.key === 'f')) { // the second is what a Mac uses
    e.preventDefault(); if (!e.repeat) filling ? setFill(false, true) : setFull(!full); return; }
  if ($('app').hidden || e.ctrlKey || e.metaKey || e.altKey) return;
  if (CSS.supports('selector(select:open)') && document.querySelector('select:open')) return; // it has its own keys
  if (e.key === 'Escape') {
    const open = sheets.find(([, s]) => !$(s).hidden);
    if (open) { closeSheets(); $(open[0]).focus(); }
    else if (filling) setFill(false);
    else if (full) setFull(false);
    else if (!$('playing').hidden) showPlaying(false, () => $('now').focus());
    else if (trail.length) goBack();
    else if ($('search').value) { $('search').value = ''; goTo(place.tab); }
    return;
  }
  if (e.target.matches('input:not([type=range]),select')) return;
  if (e.key === '/') { e.preventDefault(); const find = () => $('search').focus(); $('playing').hidden ? find() : showPlaying(false, find); return; }
  if (e.key === 'f' && !e.repeat) setFill(!filling);
  if (!$('playing').hidden && queue.length) {
    if (e.key === 'v') setVisual({ on: !visual.on });
    if (e.key === ',' || e.key === '.') stepVisual(e.key === '.' ? 1 : -1);
  }
  if (e.key === ' ' && !(byKeys && e.target.matches('button')) && queue.length) { e.preventDefault(); run('control', { action: 'toggle' }); }
  if (e.target.matches('input') || !queue.length) return;
  if (e.key === 'ArrowRight') run('seek', { seconds: Math.min(status.position + 10, Math.max(0, status.duration - 1)) });
  if (e.key === 'ArrowLeft') run('seek', { seconds: Math.max(0, status.position - 10) });
});

// ---- Go

(async () => {
  $('welcome').hidden = false;
  busy('Starting…');
  await Promise.all([
    listen('status', e => { if (!changing) show(e.payload); }),
    listen('devices', e => { out.devices = e.payload; drawOutput(); }),
    listen('problem', e => say(e.payload)),
    listen('full', e => drawFull(e.payload)),
    listen('large', e => drawLarge(e.payload)),
    listen('reading', e => reading(e.payload)),
    // An AI app changed the queue. What it did is said and can be undone here too.
    listen('queue', async e => { if (await changeQueue('queue_now')) say(e.payload, canUndo ? undoQueue : null); }),
    listen('playlist', e => madePlaylist(e.payload)),
  ]);
  drawLarge(await frame.isMaximized());
  drawOutput(await invoke('outputs'));
  drawRepeat(await invoke('repeat'));
  $('ai-apps').checked = await invoke('ai_apps');
  await start();
})();
}
