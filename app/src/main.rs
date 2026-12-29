#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod photos;
mod settings;
mod window;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::http::{Request, Response};
use tauri::{AppHandle, Emitter, Manager, State};
use tonearm_core::discover;
use tonearm_core::engine::{Device, Engine, Item, Notice, Profile, Repeat, Status};
use tonearm_core::eq::{self, Eq, Headphones};
use tonearm_core::library::{Library, Shelf, Shown, Songs};
use tonearm_core::outline::Outline;
use tonearm_core::plex::{self, Artist, Entry, Pin, Playlist, Plex, Section, Server, Track};
use tonearm_core::shuffle;
use tonearm_core::tap::Tap;

use settings::{Local, Settings};

struct App {
    engine: Arc<Engine>,
    /// Samples for the visualizers; does nothing until one is shown.
    tap: Tap,
    plex: Plex,
    settings: Mutex<Settings>,
    server: Mutex<Option<Server>>,
    /// Used when the system has no password store: lasts until the app closes.
    session_token: Mutex<Option<String>>,
    sign_in: AtomicU64,
    pin: Mutex<Option<Pin>>,
    /// The folder of the settings.
    own: PathBuf,
    /// Where libraries are kept on this computer.
    kept: PathBuf,
    shelf: Mutex<Option<Arc<Shelf>>>,
    /// Goes up when another library is opened, which ends any reading of the last one.
    opened: AtomicU64,
    reading: tokio::sync::Mutex<()>,
    /// Where we are in the queue, as last saved. None when there is no queue to come back to.
    place: Mutex<Option<(Place, Instant)>>,
    /// Held during a change to the queue, so that changes happen one by one.
    queue: Mutex<Current>,
    /// Listens for AI apps while that is switched on.
    ai: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    /// The photos the page can ask for, once a visualizer wants them.
    photos: Mutex<Arc<photos::Photos>>,
}

/// The queue in use, and the way back from what was done to it.
#[derive(Default)]
struct Current {
    tracks: Vec<Track>,
    /// Put together by hand, so worth getting back when something else is played.
    edited: bool,
    /// The last change first to be undone is at the end. The listener can go one step back;
    /// what an AI app did can be undone step by step, down to where it began.
    undo: Vec<Undo>,
    /// How many of the last steps an AI app made.
    by_ai: usize,
}

enum Undo {
    /// An AI app put tracks here.
    Added { at: usize, count: usize },
    /// Tracks were taken out here. Putting them back does not disturb the music.
    Removed { at: usize, tracks: Vec<Track> },
    /// The whole queue made way for another one, or was cleared.
    Replaced { tracks: Vec<Track>, at: Status },
}

/// The queue as the interface shows it.
#[derive(Serialize)]
struct QueueView {
    tracks: Vec<Track>,
    undo: bool,
    shuffled: bool,
}

impl Current {
    /// Notes a change by the listener, and what it took away.
    fn changed(&mut self, lost: Option<Undo>) {
        self.undo = lost.into_iter().collect();
        self.by_ai = 0;
    }

    fn changed_by_ai(&mut self, step: Undo) {
        const MOST_STEPS: usize = 20;
        if self.undo.len() == MOST_STEPS {
            self.undo.remove(0);
        }
        self.undo.push(step);
        self.by_ai = (self.by_ai + 1).min(self.undo.len());
    }

    fn view(&self) -> QueueView {
        QueueView {
            tracks: self.tracks.clone(),
            undo: !self.undo.is_empty(),
            shuffled: shuffle::is_on(&self.tracks),
        }
    }
}

/// What was playing, for the next start. The queue is saved once, the place in it often.
#[derive(Serialize, Deserialize)]
struct Queue {
    id: String,
    server: String,
    #[serde(default)]
    edited: bool,
    tracks: Vec<Track>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Place {
    queue: String,
    index: usize,
    position: f64,
    #[serde(skip)]
    playing: bool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Fail {
    signed_out: bool,
    message: String,
}

impl From<plex::Error> for Fail {
    fn from(e: plex::Error) -> Self {
        Fail {
            signed_out: matches!(e, plex::Error::SignedOut),
            message: e.to_string(),
        }
    }
}

impl From<String> for Fail {
    fn from(message: String) -> Self {
        Fail {
            signed_out: false,
            message,
        }
    }
}

type Reply<T> = Result<T, Fail>;

#[derive(Serialize)]
struct Named {
    id: String,
    name: String,
}

#[derive(Serialize)]
struct Connected {
    servers: Vec<Named>,
    server: String,
    sections: Vec<Section>,
    section: Option<String>,
    /// Who is signed in, or nothing when no account is used.
    account: Option<String>,
}

/// What the interface needs to show a library.
#[derive(Serialize)]
struct Contents {
    albums: Vec<Shown>,
    artists: Vec<Artist>,
    /// False while formats, songs and versions are still being read.
    complete: bool,
}

#[derive(Clone, Serialize)]
struct Progress {
    done: usize,
    total: usize,
}

#[derive(Serialize)]
struct Nearby {
    id: String,
    name: String,
    base: String,
    /// It can be used without a sign-in.
    open: bool,
}

#[derive(Serialize)]
struct Outputs {
    devices: Vec<Device>,
    device: String,
    profile: Profile,
    equalizer: Equalizer,
}

#[derive(Serialize)]
struct Equalizer {
    /// False with another libmpv than Tonearm's own.
    available: bool,
    eq: Eq,
    /// How far everything is turned down to make room for the boosts, in decibels.
    preamp: f64,
}

fn save(path: &Path, value: &impl Serialize) {
    let write = || -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let temp = path.with_extension("tmp");
        std::fs::write(&temp, serde_json::to_vec(value)?)?;
        std::fs::rename(&temp, path)
    };
    if let Err(e) = write() {
        eprintln!("The queue could not be saved: {e}");
    }
}

fn load<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

impl App {
    /// Notes where we are: at once on another track or a pause, else every few seconds.
    fn keep_place(&self, s: &Status, now: bool) {
        let mut place = lock(&self.place);
        let (Some((last, when)), Some(index)) = (place.as_mut(), s.index) else { return };
        let due = now || last.index != index || (last.playing && !s.playing) || when.elapsed() > Duration::from_secs(5);
        let moved = last.index != index || last.position != s.position;
        if due && moved {
            *last = Place {
                queue: last.queue.clone(),
                index,
                position: s.position,
                playing: s.playing,
            };
            *when = Instant::now();
            save(&self.kept.join("place.json"), last);
        }
        last.playing = s.playing;
    }

    fn token(&self) -> Option<String> {
        lock(&self.session_token).clone().or_else(|| settings::token(&self.own))
    }

    fn current(&self) -> Result<Server, Fail> {
        lock(&self.server)
            .clone()
            .ok_or_else(|| String::from("Not connected to a Plex server").into())
    }

    fn equalizer(&self, eq: Eq) -> Equalizer {
        Equalizer { available: self.engine.can_equalize(), preamp: eq.preamp(), eq }
    }

    fn outputs(&self) -> Outputs {
        let s = lock(&self.settings);
        Outputs {
            devices: self.engine.devices(),
            device: s.device.clone(),
            profile: s.profile(&s.device),
            equalizer: self.equalizer(s.equalizer(&s.device)),
        }
    }
}

/// A test server stands in for Plex, in development builds only.
#[cfg(debug_assertions)]
fn test_server() -> Option<Server> {
    let base = std::env::var("TONEARM_TEST_SERVER").ok()?.parse().ok()?;
    Some(Server {
        id: "test".into(),
        name: "Test server".into(),
        base,
        token: "test-token".into(),
    })
}
#[cfg(not(debug_assertions))]
fn test_server() -> Option<Server> {
    None
}

/// Starts a sign-in and gives the address of Plex's page for it.
#[tauri::command]
async fn begin_sign_in(app: State<'_, App>) -> Reply<String> {
    app.sign_in.fetch_add(1, Ordering::SeqCst); // ends any earlier attempt
    let pin = app.plex.new_pin().await?;
    let page = app.plex.sign_in_page(&pin);
    *lock(&app.pin) = Some(pin);
    Ok(page)
}

#[tauri::command(async)]
fn open_sign_in(app: State<'_, App>) -> Reply<()> {
    let page = lock(&app.pin).as_ref().map(|p| app.plex.sign_in_page(p));
    page.and_then(|p| open::that_detached(p).ok())
        .ok_or_else(|| String::from("Your browser could not be opened. Copy the link instead.").into())
}

/// Waits until the sign-in is approved on Plex's page. False means it was cancelled.
#[tauri::command]
async fn finish_sign_in(app: State<'_, App>) -> Reply<bool> {
    let attempt = app.sign_in.load(Ordering::SeqCst);
    let Some(pin) = lock(&app.pin).clone() else { return Ok(false) };
    let end = Instant::now() + Duration::from_secs(900);
    while Instant::now() < end {
        tokio::time::sleep(Duration::from_secs(2)).await;
        if app.sign_in.load(Ordering::SeqCst) != attempt {
            return Ok(false);
        }
        // One lost answer is no reason to give up.
        if let Ok(Some(token)) = app.plex.check_pin(&pin).await {
            if app.sign_in.load(Ordering::SeqCst) != attempt {
                return Ok(false);
            }
            // The previous account stays until a new one has taken its place.
            forget(&app);
            if settings::set_token(&app.own, &token).is_err() {
                eprintln!("No password store: the sign-in lasts until the app closes");
                *lock(&app.session_token) = Some(token);
            }
            return Ok(true);
        }
    }
    Err(String::from("The sign-in was not finished in time. Please try again.").into())
}

/// Drops the account or local server in use, but keeps sound settings.
fn forget(app: &App) {
    let _ = app.engine.pause();
    settings::forget_token(&app.own);
    app.opened.fetch_add(1, Ordering::SeqCst);
    *lock(&app.shelf) = None;
    *lock(&app.place) = None;
    *lock(&app.queue) = Current::default();
    let _ = std::fs::remove_dir_all(&app.kept);
    *lock(&app.session_token) = None;
    *lock(&app.server) = None;
    let mut s = lock(&app.settings);
    s.local = None;
    s.server = None;
    s.save();
}

async fn search() -> Vec<discover::Found> {
    tokio::task::spawn_blocking(|| discover::servers(Duration::from_millis(1500)))
        .await
        .unwrap_or_default()
}

/// Plex servers on this network.
#[tauri::command]
async fn nearby(app: State<'_, App>) -> Reply<Vec<Nearby>> {
    if test_server().is_some() {
        return Ok(Vec::new());
    }
    let mut list = Vec::new();
    for f in search().await {
        let open = matches!(app.plex.open_server(&f.base, Some(&f.id), &f.name).await, Ok(Some(_)));
        list.push(Nearby {
            id: f.id,
            name: f.name,
            base: f.base,
            open,
        });
    }
    Ok(list)
}

/// Use a server on this network without an account.
#[tauri::command]
async fn use_local(app: State<'_, App>, base: String, id: Option<String>, name: String) -> Reply<()> {
    let Some(server) = app.plex.open_server(&base, id.as_deref(), &name).await? else {
        return Err(format!("{name} asks for a Plex sign-in. Sign in with the account it belongs to.").into());
    };
    app.sign_in.fetch_add(1, Ordering::SeqCst);
    forget(&app);
    let mut s = lock(&app.settings);
    s.local = Some(Local {
        id: server.id,
        name,
        base,
    });
    s.save();
    Ok(())
}

#[tauri::command]
async fn use_address(app: State<'_, App>, address: String) -> Reply<()> {
    let base = plex::typed_address(&address)
        .ok_or_else(|| String::from("That does not look like an address. Try something like 192.168.1.20."))?;
    let name = base.split("://").nth(1).unwrap_or(&base).to_string();
    use_local(app, base, None, name).await
}

/// The remembered local server, even if the router has given it a new address.
async fn find_local(app: &App, local: &Local) -> Result<Server, Fail> {
    let mut answer = app.plex.open_server(&local.base, Some(&local.id), &local.name).await;
    if answer.is_err() {
        if let Some(f) = search().await.into_iter().find(|f| f.id == local.id) {
            answer = app.plex.open_server(&f.base, Some(&f.id), &local.name).await;
            if matches!(answer, Ok(Some(_))) {
                let mut s = lock(&app.settings);
                s.local = Some(Local {
                    base: f.base,
                    ..local.clone()
                });
                s.save();
            }
        }
    }
    match answer {
        Ok(Some(server)) => Ok(server),
        Ok(None) => Err(format!("{} now asks for a Plex sign-in.", local.name).into()),
        Err(_) => Err(format!("{} did not answer. Is it switched on and on this network?", local.name).into()),
    }
}

#[tauri::command]
fn cancel_sign_in(app: State<'_, App>) {
    app.sign_in.fetch_add(1, Ordering::SeqCst);
}

#[tauri::command(async)]
fn sign_out(app: State<'_, App>) {
    let _ = app.engine.pause();
    let _ = app.engine.set_headers(&[]);
    forget(&app);
}

/// Connects to the local server in use, or to one from the account: the one asked for,
/// else the last one used, else any that answers. Gives nothing when neither is set up.
#[tauri::command]
async fn connect(app: State<'_, App>, server: Option<String>) -> Reply<Option<Connected>> {
    let only = |s: &Server| {
        vec![Named {
            id: s.id.clone(),
            name: s.name.clone(),
        }]
    };
    let local = lock(&app.settings).local.clone();
    let (servers, connected, account) = if let Some(s) = test_server() {
        (only(&s), s, None)
    } else if let Some(local) = local {
        let s = find_local(&app, &local).await?;
        (only(&s), s, None)
    } else {
        let Some(token) = app.token() else { return Ok(None) };
        let (found, account) = tokio::join!(app.plex.servers(&token), app.plex.account(&token));
        let (mut found, account) = (found?, account.unwrap_or_default());
        if found.is_empty() {
            let who = if account.is_empty() {
                "This Plex account".into()
            } else {
                format!("You are signed in as {account}, but that account")
            };
            return Err(format!("{who} has no Plex server.").into());
        }
        let wanted = server.clone().or_else(|| lock(&app.settings).server.clone());
        found.sort_by_key(|r| Some(&r.client_identifier) != wanted.as_ref());
        let names = found
            .iter()
            .map(|r| Named {
                id: r.client_identifier.clone(),
                name: r.name.clone(),
            })
            .collect();
        if server.is_some() {
            found.truncate(1);
        }
        let mut result = app.plex.connect(&found[0]).await;
        for r in &found[1..] {
            if result.is_ok() {
                break;
            }
            result = app.plex.connect(r).await;
        }
        (names, result?, Some(account))
    };
    let sections = app.plex.sections(&connected).await?;
    if connected.token.is_empty() {
        app.engine.set_headers(&[])?;
    } else {
        app.engine.set_headers(&[("X-Plex-Token", &connected.token)])?;
    }
    let section = {
        let mut s = lock(&app.settings);
        s.server = Some(connected.id.clone());
        s.save();
        s.section
            .clone()
            .filter(|id| sections.iter().any(|x| &x.id == id))
            .or_else(|| sections.first().map(|x| x.id.clone()))
    };
    let id = connected.id.clone();
    *lock(&app.server) = Some(connected);
    Ok(Some(Connected {
        servers,
        server: id,
        sections,
        section,
        account,
    }))
}

fn contents(shelf: &Shelf) -> Contents {
    Contents {
        albums: shelf.albums.clone(),
        artists: shelf.artists().to_vec(),
        complete: shelf.library.complete,
    }
}

async fn section(app: &App, server: &Server, id: &str) -> Result<Section, Fail> {
    let all = app.plex.sections(server).await?;
    all.into_iter()
        .find(|s| s.id == id)
        .ok_or_else(|| String::from("This library is no longer on the server").into())
}

/// Opens a library: the copy on this computer if there is one, else only the album
/// list, which is quick. `refresh_library` then brings either up to date.
#[tauri::command]
async fn open_library(app: State<'_, App>, id: String) -> Reply<Contents> {
    let server = app.current()?;
    let turn = app.opened.fetch_add(1, Ordering::SeqCst) + 1;
    let path = library_file(&app, &id)?;
    let (server_id, section_id) = (server.id.clone(), id.clone());
    let saved = tokio::task::spawn_blocking(move || Library::load(&path, &server_id, &section_id).map(Shelf::new))
        .await
        .unwrap_or_default();
    let shelf = match saved {
        Some(s) => s,
        None => {
            let section = section(&app, &server, &id).await?;
            Shelf::new(Library::albums_only(&app.plex, &server, &section).await?)
        }
    };
    let contents = contents(&shelf);
    if app.opened.load(Ordering::SeqCst) == turn {
        *lock(&app.shelf) = Some(Arc::new(shelf));
        let mut s = lock(&app.settings);
        s.section = Some(id);
        s.save();
    }
    Ok(contents)
}

/// Reads the open library again if the server says that something changed.
/// Gives nothing when it was up to date or another library was opened meanwhile.
#[tauri::command]
async fn refresh_library(handle: AppHandle, app: State<'_, App>, id: String) -> Reply<Option<Contents>> {
    let turn = app.opened.load(Ordering::SeqCst);
    let _one_at_a_time = app.reading.lock().await;
    let here = || app.opened.load(Ordering::SeqCst) == turn;
    let server = app.current()?;
    let section = section(&app, &server, &id).await?;
    let current = lock(&app.shelf)
        .as_ref()
        .is_some_and(|s| s.library.is_for(&server.id, &id) && s.library.is_current(&section));
    if current || !here() {
        return Ok(None);
    }
    let progress = |done, total| {
        let _ = handle.emit("reading", Progress { done, total });
        here()
    };
    let library = match Library::read(&app.plex, &server, &section, progress).await {
        Ok(l) => l,
        Err(_) if !here() => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    let path = library_file(&app, &id)?;
    let shelf = tokio::task::spawn_blocking(move || {
        if let Err(e) = library.save(&path) {
            eprintln!("The library could not be kept: {e}");
        }
        Shelf::new(library)
    })
    .await
    .map_err(|e| e.to_string())?;
    if !here() {
        // Signed out meanwhile: nothing of that library may stay behind.
        if lock(&app.server).is_none() {
            let _ = std::fs::remove_dir_all(&app.kept);
        }
        return Ok(None);
    }
    let contents = contents(&shelf);
    *lock(&app.shelf) = Some(Arc::new(shelf));
    Ok(Some(contents))
}

fn library_file(app: &App, id: &str) -> Result<PathBuf, Fail> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        return Err(String::from("Unknown library").into());
    }
    Ok(app.kept.join(format!("{id}.json")))
}

#[tauri::command(async)]
fn find_songs(app: State<'_, App>, text: String, limit: usize) -> Songs {
    let shelf = lock(&app.shelf).clone();
    match shelf {
        Some(s) => s.find_songs(&text, limit.min(500)),
        None => Songs {
            total: 0,
            songs: Vec::new(),
        },
    }
}

#[tauri::command]
async fn tracks(app: State<'_, App>, album: String) -> Reply<Vec<Track>> {
    let known = lock(&app.shelf).as_ref().and_then(|s| s.tracks(&album).map(<[_]>::to_vec));
    match known {
        Some(t) => Ok(t),
        None => Ok(app.plex.tracks(&app.current()?, &album).await?),
    }
}

#[tauri::command(async)]
fn play(app: State<'_, App>, tracks: Vec<Track>, index: usize, shuffled: bool) -> Reply<QueueView> {
    replace(&app, tracks, index, shuffled, false)
}

fn replace(app: &App, mut tracks: Vec<Track>, index: usize, shuffled: bool, by_ai: bool) -> Reply<QueueView> {
    let server = app.current()?;
    for t in &mut tracks {
        (t.picked, t.home) = (false, None);
    }
    if shuffled {
        shuffle::remember(&mut tracks);
        tracks = reorder(&tracks, &shuffle::mixed(tracks.len(), 0, random));
    }
    let mut queue = lock(&app.queue);
    let before = app.engine.status();
    app.engine.play(items(&server, &tracks)?, index)?;
    let old = std::mem::replace(&mut queue.tracks, tracks);
    let edited = std::mem::replace(&mut queue.edited, by_ai);
    let old = Undo::Replaced { tracks: old, at: before };
    if by_ai {
        queue.changed_by_ai(old);
    } else {
        queue.changed(edited.then_some(old));
    }
    keep_queue(app, &server, &queue);
    Ok(queue.view())
}

fn random(below: usize) -> usize {
    (uuid::Uuid::new_v4().as_u64_pair().1 << 2 >> 2) as usize % below
}

fn reorder(tracks: &[Track], order: &[usize]) -> Vec<Track> {
    order.iter().map(|i| tracks[*i].clone()).collect()
}

/// Mixes what is still to come, or puts everything back in order around the current track.
/// Tracks picked to play next keep their place.
#[tauri::command(async)]
fn queue_shuffle(app: State<'_, App>, on: bool) -> Reply<QueueView> {
    let server = app.current()?;
    let mut queue = lock(&app.queue);
    let mut tracks = queue.tracks.clone();
    let order = if on {
        shuffle::remember(&mut tracks);
        let next = app.engine.status().index.map_or(0, |i| i + 1).min(tracks.len());
        let picked = tracks[next..].iter().take_while(|t| t.picked).count();
        shuffle::mixed(tracks.len(), next + picked, random)
    } else {
        shuffle::restored(&tracks)
    };
    app.engine.arrange(&order)?;
    queue.tracks = reorder(&tracks, &order);
    if !on {
        queue.tracks.iter_mut().for_each(|t| t.home = None);
    }
    while matches!(queue.undo.last(), Some(Undo::Removed { .. } | Undo::Added { .. })) {
        queue.undo.pop(); // the place it was about is gone
    }
    queue.by_ai = 0;
    keep_queue(&app, &server, &queue);
    Ok(queue.view())
}

/// Changes what happens at the end of a track or the queue, and tells what is set.
#[tauri::command(async)]
fn repeat(app: State<'_, App>, mode: Option<Repeat>) -> Reply<Repeat> {
    let mut s = lock(&app.settings);
    if let Some(mode) = mode {
        app.engine.set_repeat(mode)?;
        s.repeat = mode;
        s.save();
    }
    Ok(s.repeat)
}

/// Saves the queue as it is now. Each version has its own id, so that after a crash
/// a place is never looked up in a queue that it does not belong to.
fn keep_queue(app: &App, server: &Server, now: &Current) {
    let queue = Queue {
        id: uuid::Uuid::new_v4().to_string(),
        server: server.id.clone(),
        edited: now.edited,
        tracks: now.tracks.clone(),
    };
    let s = app.engine.status();
    let place = Place {
        queue: queue.id.clone(),
        index: s.index.unwrap_or(0),
        position: s.position,
        playing: s.playing,
    };
    let mut current = lock(&app.place);
    save(&app.kept.join("queue.json"), &queue);
    save(&app.kept.join("place.json"), &place);
    *current = Some((place, Instant::now()));
}

/// Adds tracks to play next, or at the end. Never starts or stops the music.
/// "Next" is right after the song that plays, also before what was picked earlier.
#[tauri::command(async)]
fn queue_add(app: State<'_, App>, tracks: Vec<Track>, next: bool) -> Reply<QueueView> {
    add(&app, tracks, next, false)
}

fn add(app: &App, mut tracks: Vec<Track>, next: bool, by_ai: bool) -> Reply<QueueView> {
    let server = app.current()?;
    let mut queue = lock(&app.queue);
    let new = items(&server, &tracks)?;
    for t in &mut tracks {
        (t.picked, t.home) = (next, None);
    }
    let (mut at, count) = (queue.tracks.len(), tracks.len());
    if queue.tracks.is_empty() {
        app.engine.restore(new, 0, 0.0)?;
        queue.tracks = tracks;
    } else {
        if next {
            at = app.engine.status().index.map_or(0, |i| i + 1).min(at);
        }
        app.engine.insert(new, at)?;
        shuffle::settle(&queue.tracks, at, &mut tracks);
        queue.tracks.splice(at..at, tracks);
    }
    queue.edited = true;
    if by_ai {
        queue.changed_by_ai(Undo::Added { at, count });
    } else {
        queue.changed(None);
    }
    keep_queue(app, &server, &queue);
    Ok(queue.view())
}

#[tauri::command(async)]
fn queue_move(app: State<'_, App>, from: usize, to: usize) -> Reply<QueueView> {
    let server = app.current()?;
    let mut queue = lock(&app.queue);
    if from < queue.tracks.len() && to < queue.tracks.len() {
        app.engine.shift(from, to)?;
        let mut track = queue.tracks.remove(from);
        track.picked = false; // its place is now chosen by hand
        queue.tracks.insert(to, track);
        queue.edited = true;
        queue.changed(None);
        keep_queue(&app, &server, &queue);
    }
    Ok(queue.view())
}

#[tauri::command(async)]
fn queue_remove(app: State<'_, App>, index: usize) -> Reply<QueueView> {
    let server = app.current()?;
    let mut queue = lock(&app.queue);
    if index < queue.tracks.len() {
        app.engine.remove(index)?;
        let track = queue.tracks.remove(index);
        queue.edited = true;
        queue.changed(Some(Undo::Removed {
            at: index,
            tracks: vec![track],
        }));
        keep_queue(&app, &server, &queue);
    }
    Ok(queue.view())
}

/// Takes out what is still to come. When nothing is, empties the queue and stops.
#[tauri::command(async)]
fn queue_clear(app: State<'_, App>) -> Reply<QueueView> {
    let server = app.current()?;
    let mut queue = lock(&app.queue);
    let status = app.engine.status();
    let next = status.index.map_or(0, |i| i + 1);
    if next < queue.tracks.len() {
        for i in (next..queue.tracks.len()).rev() {
            app.engine.remove(i)?;
        }
        let tracks = queue.tracks.split_off(next);
        queue.edited = true;
        queue.changed(Some(Undo::Removed { at: next, tracks }));
    } else {
        app.engine.clear()?;
        let tracks = std::mem::take(&mut queue.tracks);
        queue.edited = false;
        queue.changed(Some(Undo::Replaced { tracks, at: status }));
    }
    keep_queue(&app, &server, &queue);
    Ok(queue.view())
}

/// Brings back what the last change took away.
#[tauri::command(async)]
fn queue_undo(app: State<'_, App>) -> Reply<QueueView> {
    undo(&app)
}

fn undo(app: &App) -> Reply<QueueView> {
    let server = app.current()?;
    let mut queue = lock(&app.queue);
    match queue.undo.pop() {
        // All of it was added: the queue was empty before.
        Some(Undo::Added { at: 0, count }) if count >= queue.tracks.len() => {
            app.engine.clear()?;
            queue.tracks.clear();
        }
        Some(Undo::Added { at, count }) => {
            for i in (at..(at + count).min(queue.tracks.len())).rev() {
                app.engine.remove(i)?;
                queue.tracks.remove(i);
            }
        }
        Some(Undo::Removed { at, tracks }) => {
            app.engine.insert(items(&server, &tracks)?, at)?;
            queue.tracks.splice(at..at, tracks);
        }
        Some(Undo::Replaced { tracks, at }) => {
            if tracks.is_empty() {
                app.engine.clear()?;
            } else {
                app.engine.restore(items(&server, &tracks)?, at.index.unwrap_or(0), at.position)?;
                if at.playing {
                    app.engine.toggle()?;
                }
            }
            queue.tracks = tracks;
        }
        None => return Ok(queue.view()),
    }
    queue.by_ai = queue.by_ai.saturating_sub(1);
    queue.edited = !queue.tracks.is_empty();
    keep_queue(app, &server, &queue);
    Ok(queue.view())
}

/// Tells whether AI apps may use Tonearm, or changes it.
#[tauri::command(async)]
fn ai_apps(handle: AppHandle, app: State<'_, App>, on: Option<bool>) -> bool {
    if let Some(on) = on {
        let mut s = lock(&app.settings);
        s.ai = on;
        s.save();
        drop(s);
        ai::listen(&handle, on);
    }
    lock(&app.settings).ai
}

fn items(server: &Server, tracks: &[Track]) -> Result<Vec<Item>, plex::Error> {
    let item = |t: &Track| {
        Ok(Item {
            url: server.url(&t.path)?.into(),
            codec: t.codec.clone(),
            bits: t.bits,
        })
    };
    tracks.iter().map(item).collect()
}

/// The queue as it is, after someone else changed it.
#[tauri::command(async)]
fn queue_now(app: State<'_, App>) -> QueueView {
    lock(&app.queue).view()
}

/// Brings back the queue of last time, paused where it was. The output stays free until Play.
#[tauri::command(async)]
fn resume(app: State<'_, App>) -> Reply<QueueView> {
    let server = app.current()?;
    // Held from the start: a change under way must not be read half saved.
    let mut current = lock(&app.queue);
    let queue: Option<Queue> = load(&app.kept.join("queue.json"));
    let Some(queue) = queue.filter(|q| q.server == server.id && !q.tracks.is_empty()) else {
        return Ok(Current::default().view());
    };
    // Already there when only the page was loaded again.
    if lock(&app.place).as_ref().is_some_and(|(p, _)| p.queue == queue.id) {
        return Ok(current.view());
    }
    let place = load::<Place>(&app.kept.join("place.json"))
        .filter(|p| p.queue == queue.id && p.index < queue.tracks.len())
        .unwrap_or(Place {
            queue: queue.id,
            index: 0,
            position: 0.0,
            playing: false,
        });
    app.engine.restore(items(&server, &queue.tracks)?, place.index, place.position)?;
    *current = Current {
        tracks: queue.tracks,
        edited: queue.edited,
        ..Current::default()
    };
    *lock(&app.place) = Some((place, Instant::now()));
    Ok(current.view())
}

#[tauri::command]
async fn playlists(app: State<'_, App>) -> Reply<Vec<Playlist>> {
    Ok(app.plex.playlists(&app.current()?).await?)
}

/// Long enough for any evening; an endless smart playlist would only slow things down.
const MOST_SONGS: usize = 2000;

#[tauri::command]
async fn playlist(app: State<'_, App>, id: String) -> Reply<Vec<Entry>> {
    let mut list = app.plex.playlist(&app.current()?, &id, MOST_SONGS).await?;
    if let Some(shelf) = lock(&app.shelf).as_ref() {
        for e in &mut list {
            if let Some(known) = shelf.track(&e.track.album_id, &e.track.id) {
                (e.track.bits, e.track.rate) = (known.bits, known.rate);
            }
        }
    }
    Ok(list)
}

fn named(title: &str) -> Result<&str, Fail> {
    let title = title.trim();
    if title.is_empty() {
        return Err(String::from("Give the playlist a name first.").into());
    }
    Ok(title)
}

#[tauri::command]
async fn new_playlist(app: State<'_, App>, title: String, songs: Vec<String>) -> Reply<String> {
    Ok(app.plex.new_playlist(&app.current()?, named(&title)?, &songs).await?)
}

#[tauri::command]
async fn add_to_playlist(app: State<'_, App>, id: String, songs: Vec<String>) -> Reply<()> {
    Ok(app.plex.add_to_playlist(&app.current()?, &id, &songs).await?)
}

#[tauri::command]
async fn move_in_playlist(app: State<'_, App>, id: String, place: u64, after: Option<u64>) -> Reply<()> {
    Ok(app.plex.move_in_playlist(&app.current()?, &id, place, after).await?)
}

#[tauri::command]
async fn rename_playlist(app: State<'_, App>, id: String, title: String) -> Reply<()> {
    Ok(app.plex.rename_playlist(&app.current()?, &id, named(&title)?).await?)
}

#[tauri::command]
async fn delete_playlist(app: State<'_, App>, id: String) -> Reply<()> {
    Ok(app.plex.delete_playlist(&app.current()?, &id).await?)
}

#[tauri::command]
async fn remove_from_playlist(app: State<'_, App>, id: String, place: u64) -> Reply<()> {
    Ok(app.plex.remove_from_playlist(&app.current()?, &id, place).await?)
}

#[tauri::command(async)]
fn control(app: State<'_, App>, action: &str) -> Reply<()> {
    match action {
        "toggle" => app.engine.toggle()?,
        "next" => app.engine.next()?,
        "previous" => app.engine.previous()?,
        _ => return Err(format!("Unknown action {action}").into()),
    }
    Ok(())
}

#[tauri::command(async)]
fn jump(app: State<'_, App>, index: usize) -> Reply<()> {
    Ok(app.engine.jump(index)?)
}

#[tauri::command(async)]
fn seek(app: State<'_, App>, seconds: f64) -> Reply<()> {
    Ok(app.engine.seek(seconds)?)
}

#[tauri::command(async)]
fn status(app: State<'_, App>) -> Status {
    app.engine.status()
}

/// For the visualizers: five numbers (reading, playing, position, place of the first sample, loudest part),
/// then the samples around the place that is heard, without those the page has already.
#[tauri::command(async)]
fn hear(app: State<'_, App>, reading: u32, after: f64) -> Reply<tauri::ipc::Response> {
    let c = match app.engine.heard() {
        Some(heard) => app.tap.read(&heard, reading, after.max(0.0) as u64)?,
        None => Default::default(),
    };
    let mut out = Vec::with_capacity(40 + c.samples.len());
    for v in [c.reading as f64, f64::from(u8::from(c.playing)), c.position, c.first as f64, c.loudest] {
        out.extend(v.to_le_bytes());
    }
    out.extend(c.samples);
    Ok(tauri::ipc::Response::new(out))
}

/// Where the song that `hear` reads becomes louder, quieter or something else, a little ahead of time.
#[tauri::command(async)]
fn outline(app: State<'_, App>, reading: u32, place: f64) -> Option<Outline> {
    app.tap.outline(reading, place)
}

/// The whole screen for the window. The page's own full screen does not work in every web view.
#[tauri::command(async)]
fn full_screen(window: tauri::WebviewWindow, on: bool) -> Reply<()> {
    Ok(window.set_fullscreen(on).map_err(|e| e.to_string())?)
}

#[tauri::command(async)]
fn hear_no_more(app: State<'_, App>) {
    app.tap.close();
}

#[tauri::command(async)]
fn outputs(app: State<'_, App>) -> Outputs {
    app.outputs()
}

/// Volume belongs to the device in use, so each one keeps its own.
#[tauri::command(async)]
fn set_volume(app: State<'_, App>, volume: f64, save: bool) -> Reply<()> {
    app.engine.set_volume(volume)?;
    let mut s = lock(&app.settings);
    let device = s.device.clone();
    let profile = Profile {
        volume: volume.clamp(0.0, 100.0),
        ..s.profile(&device)
    };
    s.profiles.insert(device, profile);
    if save {
        s.save();
    }
    Ok(())
}

/// Changes device, mode or both. The volume never jumps when Pure is switched on.
#[tauri::command(async)]
fn set_output(app: State<'_, App>, device: String, pure: Option<bool>) -> Reply<Outputs> {
    let (profile, eq) = {
        let s = lock(&app.settings);
        let known = s.profile(&device);
        (Profile { pure: pure.unwrap_or(known.pure), ..known }, s.equalizer(&device))
    };
    app.engine.set_output(&device, profile, &eq)?;
    {
        let mut s = lock(&app.settings);
        s.profiles.insert(device.clone(), profile);
        s.device = device;
        s.save();
    }
    Ok(app.outputs())
}

/// The equalizer belongs to the device in use as well.
#[tauri::command(async)]
fn set_equalizer(app: State<'_, App>, eq: Eq, save: bool) -> Reply<Equalizer> {
    let eq = eq.tidy();
    app.engine.set_equalizer(&eq)?;
    let mut s = lock(&app.settings);
    let device = s.device.clone();
    s.equalizers.insert(device, eq.clone());
    if save {
        s.save();
    }
    drop(s);
    Ok(app.equalizer(eq))
}

#[tauri::command(async)]
fn find_headphones(query: String) -> Vec<Headphones> {
    eq::find(&query)
}

#[tauri::command(async)]
fn headphones(id: usize) -> Reply<Eq> {
    Ok(eq::preset(id).ok_or_else(|| "These headphones are not in the list".to_string())?)
}

/// The text of a file, and how many of its filters Tonearm cannot do.
#[tauri::command(async)]
fn read_equalizer(text: String) -> Reply<(Eq, usize)> {
    Ok(eq::read(&text)?)
}

/// Serves `art://localhost/<path on the Plex server>?<size>`, so the page never sees the token.
async fn art(app: &AppHandle, request: Request<Vec<u8>>) -> Option<Response<Vec<u8>>> {
    let app = app.state::<App>();
    let server = app.current().ok()?;
    let raw = request.uri().path().strip_prefix('/')?;
    let path = percent_encoding::percent_decode_str(raw).decode_utf8().ok()?;
    let size = request.uri().query().and_then(|q| q.parse().ok()).unwrap_or(320);
    let (kind, image) = app.plex.art(&server, &path, size).await.ok()?;
    Response::builder()
        .header("Content-Type", kind)
        .header("Cache-Control", "private, max-age=604800")
        // The page takes the colours of a cover for its visualizers.
        .header("Access-Control-Allow-Origin", "*")
        .body(image)
        .ok()
}

fn engine_dirs(app: &AppHandle) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    dirs.extend(app.path().resource_dir());
    let beside: Option<PathBuf> = std::env::current_exe().ok().and_then(|p| p.parent().map(Into::into));
    if cfg!(target_os = "macos") {
        dirs.extend(beside.iter().map(|d| d.join("../Frameworks")));
    }
    dirs.extend(beside);
    if cfg!(debug_assertions) {
        dirs.push(tonearm_core::mpv::vendored());
    }
    dirs
}

fn main() {
    let mut context = tauri::generate_context!();
    // The page tests open many windows. They stay behind all others and never take the keyboard.
    if settings::test_dir().is_some() {
        for w in &mut context.config_mut().app.windows {
            (w.visible, w.focus, w.focusable, w.skip_taskbar) = (false, false, false, true);
        }
    }
    let mut builder = tauri::Builder::default();
    // Two copies would fight over a device held in Pure mode.
    if !cfg!(debug_assertions) {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }));
    }
    builder
        .register_asynchronous_uri_scheme_protocol("art", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                let missing = || Response::builder().status(404).body(Vec::new()).expect("a fixed response");
                responder.respond(art(&app, request).await.unwrap_or_else(missing));
            });
        })
        .setup(|app| {
            let handle = app.handle().clone();
            let (own, cache) = match settings::test_dir() {
                Some(dir) => (dir.clone(), dir),
                None => (app.path().app_config_dir()?, app.path().app_cache_dir()?),
            };
            let settings = Settings::load(&own);
            let kept = cache.join(if cfg!(debug_assertions) { "library.dev" } else { "library" });
            let plex = Plex::new(settings.client_id.clone()).map_err(|e| e.to_string())?;
            let engine = Engine::new(
                &engine_dirs(&handle),
                &[],
                Box::new(move |notice| {
                    if let (Notice::Status(s), Some(app)) = (&notice, handle.try_state::<App>()) {
                        app.keep_place(s, false);
                    }
                    let _ = match notice {
                        Notice::Status(s) => handle.emit("status", s),
                        Notice::Devices(d) => handle.emit("devices", d),
                        Notice::Problem(p) => handle.emit("problem", p),
                    };
                }),
            )?;
            if let Some(window) = app.get_webview_window("main") {
                window::prepare(&window, settings.window);
            }
            // A DAC that is switched off keeps its place; until it returns, nothing plays elsewhere.
            engine.set_output(&settings.device, settings.profile(&settings.device), &settings.equalizer(&settings.device))?;
            engine.set_repeat(settings.repeat)?;
            let tap = Tap::new(engine_dirs(app.handle()), cache.join(if cfg!(debug_assertions) { "hearing.dev" } else { "hearing" }));
            app.manage(App {
                engine,
                tap,
                plex,
                settings: Mutex::new(settings),
                server: Mutex::new(None),
                session_token: Mutex::new(None),
                sign_in: AtomicU64::new(0),
                pin: Mutex::new(None),
                own,
                kept,
                shelf: Mutex::new(None),
                opened: AtomicU64::new(0),
                reading: tokio::sync::Mutex::new(()),
                place: Mutex::new(None),
                queue: Mutex::default(),
                ai: Mutex::default(),
                photos: Mutex::default(),
            });
            let on = lock(&app.state::<App>().settings).ai;
            ai::listen(app.handle(), on);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            begin_sign_in,
            open_sign_in,
            finish_sign_in,
            cancel_sign_in,
            nearby,
            use_local,
            use_address,
            sign_out,
            connect,
            open_library,
            refresh_library,
            find_songs,
            playlists,
            playlist,
            new_playlist,
            add_to_playlist,
            remove_from_playlist,
            resume,
            queue_add,
            queue_shuffle,
            repeat,
            queue_move,
            queue_remove,
            queue_clear,
            queue_undo,
            queue_now,
            ai_apps,
            move_in_playlist,
            rename_playlist,
            delete_playlist,
            tracks,
            play,
            control,
            jump,
            seek,
            status,
            hear,
            hear_no_more,
            outline,
            photos::photos,
            photos::photo,
            full_screen,
            outputs,
            set_volume,
            set_equalizer,
            find_headphones,
            headphones,
            read_equalizer,
            set_output
        ])
        .build(context)
        .expect("Tonearm could not start")
        .run(|handle, event| {
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = &event {
                if window::remaking() {
                    api.prevent_exit();
                }
            }
            if let tauri::RunEvent::Exit = event {
                if let Some(app) = handle.try_state::<App>() {
                    app.keep_place(&app.engine.status(), true);
                    app.tap.close();
                }
            }
        });
}
