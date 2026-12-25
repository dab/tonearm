//! The player: a queue, an output device and one thread that listens to mpv.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::eq::Eq;
use crate::mpv::{self, Mpv};
use crate::signal::{judge, Facts, Signal};

pub const SYSTEM_DEVICE: &str = "auto";

/// How one output device should be driven. Each device remembers its own.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Profile {
    /// Take the device over and skip the system mixer.
    pub pure: bool,
    pub volume: f64,
}

impl Default for Profile {
    fn default() -> Self {
        Profile { pure: false, volume: 100.0 }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Repeat {
    #[default]
    Off,
    /// The queue starts again when it ends.
    All,
    /// The current track plays until another one is chosen.
    One,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Device {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Default)]
pub struct Item {
    pub url: String,
    pub codec: Option<String>,
    pub bits: Option<u32>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Status {
    pub playing: bool,
    pub index: Option<usize>,
    pub position: f64,
    pub duration: f64,
    pub signal: Option<Signal>,
    /// How many samples the equalizer made too loud since the device was opened.
    pub clipped: u32,
}

#[derive(Debug, Clone)]
pub enum Notice {
    Status(Status),
    Devices(Vec<Device>),
    /// Something the listener should know, in plain words.
    Problem(String),
}

/// What a visualizer has to follow: the song, and the place in it that is heard right now.
#[derive(Debug, Clone, Default)]
pub struct Heard {
    pub url: String,
    pub headers: String,
    pub position: f64,
    pub duration: f64,
    pub playing: bool,
    /// The song that will follow by itself.
    pub next: Option<String>,
}

type Listener = Box<dyn Fn(Notice) + Send + Sync>;

#[derive(Default)]
struct State {
    items: Vec<Item>,
    index: Option<usize>,
    position: f64,
    /// True from "play this" until mpv reports the file loaded.
    loading: bool,
    /// Nothing is loaded in mpv, but index and position say where to resume.
    halted: bool,
    device: String,
    profile: Profile,
    equalized: bool,
    repeat: Repeat,
    headers: String,
    failures: u32,
}

pub struct Engine {
    mpv: Arc<Mpv>,
    state: Mutex<State>,
    listener: Listener,
    /// False with a libmpv that was not built by Tonearm.
    can_equalize: bool,
}

impl Engine {
    /// `extra` are further mpv options, used by the tests.
    pub fn new(dirs: &[PathBuf], extra: &[(&str, &str)], listener: Listener) -> Result<Arc<Self>, String> {
        let mut options = vec![
            ("config", "no"),
            ("terminal", "no"),
            ("idle", "yes"),
            ("vid", "no"),
            ("sid", "no"),
            ("audio-display", "no"),
            ("ytdl", "no"),
            ("load-scripts", "no"),
            ("audio-client-name", "Tonearm"),
            ("user-agent", "Tonearm"),
            // Check the server's certificate before sending it the access token.
            ("tls-verify", "yes"),
            // Join tracks of the same format; reopen the device when the format
            // changes, so nothing is ever resampled just to stay gapless.
            ("gapless-audio", "weak"),
            ("prefetch-playlist", "yes"),
            ("replaygain", "no"),
            ("volume-max", "100"),
            // Hold a whole hi-res track, so a network hiccup is never heard.
            ("cache", "yes"),
            ("demuxer-max-bytes", "300MiB"),
            ("demuxer-readahead-secs", "1200"),
            ("audio-buffer", "0.5"),
        ];
        options.extend_from_slice(extra);
        let mpv = Arc::new(Mpv::new(dirs, &options)?);
        let verbose = std::env::var_os("TONEARM_LOG").is_some();
        mpv.log_level(if verbose { "v" } else { "error" });
        for p in ["pause", "playlist-pos", "idle-active", "duration", "audio-params", "audio-out-params", "audio-device-list", "volume"] {
            mpv.observe(p)?;
        }
        let can_equalize = mpv.set("audio-shape", "").is_ok();
        let engine = Arc::new(Engine {
            mpv: mpv.clone(),
            state: Mutex::new(State { device: SYSTEM_DEVICE.into(), ..State::default() }),
            listener,
            can_equalize,
        });
        let weak = Arc::downgrade(&engine);
        std::thread::Builder::new()
            .name("engine".into())
            .spawn(move || listen(mpv, weak, verbose))
            .map_err(|e| e.to_string())?;
        Ok(engine)
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Headers sent with every audio request, such as the Plex token.
    pub fn set_headers(&self, headers: &[(&str, &str)]) -> Result<(), String> {
        let list: Vec<String> = headers.iter().map(|(k, v)| format!("{k}: {v}")).collect();
        self.state().headers = list.join(",");
        self.mpv.set("http-header-fields", &list.join(","))
    }

    pub fn play(&self, items: Vec<Item>, index: usize) -> Result<(), String> {
        let mut s = self.state();
        self.queue(&mut s, items, index)?;
        self.start(&mut s, index, 0.0, false)
    }

    /// Bring back a queue without touching the device: it opens when playback starts.
    pub fn restore(&self, items: Vec<Item>, index: usize, position: f64) -> Result<(), String> {
        let mut s = self.state();
        self.queue(&mut s, items, index)?;
        s.index = Some(index);
        s.position = if position.is_finite() { position.max(0.0) } else { 0.0 };
        s.loading = false;
        s.halted = true;
        Ok(())
    }

    fn queue(&self, s: &mut State, items: Vec<Item>, index: usize) -> Result<(), String> {
        if index >= items.len() {
            return Err("There is nothing to play here".into());
        }
        self.mpv.command(&["stop"])?; // also clears mpv's own list
        for i in &items {
            self.mpv.command(&["loadfile", &i.url, "append"])?;
        }
        s.items = items;
        s.failures = 0;
        Ok(())
    }

    /// Adds tracks to the queue at this place. What is playing carries on.
    pub fn insert(&self, items: Vec<Item>, at: usize) -> Result<(), String> {
        let mut s = self.state();
        if items.is_empty() || at > s.items.len() {
            return Err("There is nothing to add here".into());
        }
        for (n, i) in items.iter().enumerate() {
            let last = s.items.len() + n;
            self.mpv.command(&["loadfile", &i.url, "append"])?;
            if at + n < last {
                self.mpv.command(&["playlist-move", &last.to_string(), &(at + n).to_string()])?;
            }
        }
        let count = items.len();
        s.items.splice(at..at, items);
        s.index = s.index.map(|i| if i >= at { i + count } else { i });
        Ok(())
    }

    /// Moves a track so that it ends up at the place `to`.
    pub fn shift(&self, from: usize, to: usize) -> Result<(), String> {
        let mut s = self.state();
        if from >= s.items.len() || to >= s.items.len() || from == to {
            return Ok(());
        }
        // mpv wants the entry to put it in front of, counted before the move.
        let before = if to > from { to + 1 } else { to };
        self.mpv.command(&["playlist-move", &from.to_string(), &before.to_string()])?;
        let item = s.items.remove(from);
        s.items.insert(to, item);
        s.index = s.index.map(|i| match i {
            i if i == from => to,
            i if from < i && i <= to => i - 1,
            i if to <= i && i < from => i + 1,
            i => i,
        });
        Ok(())
    }

    /// Puts the queue in another order: `order` lists, for each new place, the place its
    /// track has now. What is playing carries on.
    pub fn arrange(&self, order: &[usize]) -> Result<(), String> {
        let mut s = self.state();
        let mut now: Vec<usize> = (0..s.items.len()).collect();
        let mut sorted = order.to_vec();
        sorted.sort_unstable();
        if sorted != now {
            return Err("The queue has changed meanwhile".into());
        }
        // Only moves, so that mpv never loses the track it is playing.
        for (to, wanted) in order.iter().enumerate() {
            let from = to + now[to..].iter().position(|i| i == wanted).unwrap_or(0);
            if from != to {
                self.mpv.command(&["playlist-move", &from.to_string(), &to.to_string()])?;
                let item = now.remove(from);
                now.insert(to, item);
            }
        }
        s.items = order.iter().map(|i| s.items[*i].clone()).collect();
        s.index = s.index.and_then(|i| order.iter().position(|o| *o == i));
        Ok(())
    }

    /// mpv repeats by itself, so the join is as gapless as any other.
    pub fn set_repeat(&self, repeat: Repeat) -> Result<(), String> {
        let mut s = self.state();
        let endless = |on: bool| if on { "inf" } else { "no" };
        self.mpv.set("loop-playlist", endless(repeat == Repeat::All))?;
        self.mpv.set("loop-file", endless(repeat == Repeat::One))?;
        s.repeat = repeat;
        Ok(())
    }

    /// Empties the queue and lets go of the device.
    pub fn clear(&self) -> Result<(), String> {
        let mut s = self.state();
        s.items.clear();
        s.index = None;
        s.position = 0.0;
        s.loading = false;
        s.halted = false;
        self.mpv.command(&["stop"])
    }

    /// Takes a track out of the queue. The current one stays: skipping is for that.
    pub fn remove(&self, index: usize) -> Result<(), String> {
        let mut s = self.state();
        if index >= s.items.len() || s.index == Some(index) {
            return Err("The current track stays in the queue".into());
        }
        self.mpv.command(&["playlist-remove", &index.to_string()])?;
        s.items.remove(index);
        s.index = s.index.map(|i| if i > index { i - 1 } else { i });
        Ok(())
    }

    fn start(&self, s: &mut State, index: usize, position: f64, paused: bool) -> Result<(), String> {
        s.index = Some(index);
        s.position = position;
        s.loading = true;
        s.halted = false;
        self.mpv.set("start", &if position > 0.0 { format!("{position:.3}") } else { "none".into() })?;
        self.mpv.set("pause", if paused { "yes" } else { "no" })?;
        self.mpv.command(&["playlist-play-index", &index.to_string()])
    }

    /// Let go of the device but remember where we were.
    fn halt(&self, s: &mut State) {
        s.halted = s.index.is_some();
        s.loading = false;
        let _ = self.mpv.command(&["stop", "keep-playlist"]);
    }

    pub fn toggle(&self) -> Result<(), String> {
        let mut s = self.state();
        match s.index {
            Some(i) if s.halted => {
                let at = s.position;
                self.start(&mut s, i, at, false)
            }
            Some(_) => self.mpv.command(&["cycle", "pause"]),
            None => Ok(()),
        }
    }

    pub fn pause(&self) -> Result<(), String> {
        self.mpv.set("pause", "yes")
    }

    pub fn jump(&self, index: usize) -> Result<(), String> {
        let mut s = self.state();
        if index >= s.items.len() {
            return Ok(());
        }
        s.failures = 0;
        self.start(&mut s, index, 0.0, false)
    }

    pub fn next(&self) -> Result<(), String> {
        let (index, count, repeat) = {
            let s = self.state();
            (s.index, s.items.len(), s.repeat)
        };
        match index {
            Some(i) if i + 1 >= count && repeat != Repeat::Off => self.jump(0),
            Some(i) => self.jump(i + 1),
            None => Ok(()),
        }
    }

    /// Back to the start of the track, or to the previous one if just started.
    pub fn previous(&self) -> Result<(), String> {
        let (index, position, count, repeat) = {
            let s = self.state();
            (s.index, s.position, s.items.len(), s.repeat)
        };
        match index {
            Some(i) if position > 3.0 => self.jump(i),
            Some(0) if repeat == Repeat::Off => self.jump(0),
            Some(0) => self.jump(count - 1),
            Some(i) => self.jump(i - 1),
            None => Ok(()),
        }
    }

    pub fn seek(&self, seconds: f64) -> Result<(), String> {
        let seconds = if seconds.is_finite() { seconds.max(0.0) } else { 0.0 };
        let mut s = self.state();
        s.position = seconds;
        if s.halted || s.index.is_none() {
            return Ok(());
        }
        self.mpv.command(&["seek", &format!("{seconds:.3}"), "absolute+exact"])
    }

    pub fn set_volume(&self, volume: f64) -> Result<(), String> {
        let volume = if volume.is_finite() { volume.clamp(0.0, 100.0) } else { return Ok(()) };
        self.state().profile.volume = volume;
        self.mpv.set("volume", &volume.to_string())
    }

    pub fn can_equalize(&self) -> bool {
        self.can_equalize
    }

    /// Heard at once, without a click; the device stays open.
    pub fn set_equalizer(&self, eq: &Eq) -> Result<(), String> {
        self.equalize(&mut self.state(), eq)
    }

    fn equalize(&self, s: &mut State, eq: &Eq) -> Result<(), String> {
        s.equalized = self.can_equalize && eq.active();
        if self.can_equalize { self.mpv.set("audio-shape", &eq.shape()) } else { Ok(()) }
    }

    /// Switch device or mode, carrying on from the same moment in the music.
    pub fn set_output(&self, device: &str, profile: Profile, eq: &Eq) -> Result<(), String> {
        let mut s = self.state();
        let resume = s.index.filter(|_| !s.halted);
        let paused = self.mpv.flag("pause");
        if resume.is_some() {
            // Close the old device first: otherwise mpv would briefly reopen it in the new mode.
            self.halt(&mut s);
        }
        s.device = device.into();
        s.profile = profile;
        self.mpv.set("audio-exclusive", if profile.pure { "yes" } else { "no" })?;
        // Always the widest format, so that volume and equalizer work on it too, and the device need not
        // be opened again for them. Smaller samples fit in unchanged. System mixers work in float.
        self.mpv.set("audio-format", if profile.pure { "s32" } else { "float" })?;
        self.mpv.set("volume", &profile.volume.clamp(0.0, 100.0).to_string())?;
        self.equalize(&mut s, eq)?;
        self.mpv.set("audio-device", device)?;
        if let Some(i) = resume {
            let at = s.position;
            self.start(&mut s, i, at, paused)?;
        }
        Ok(())
    }

    pub fn devices(&self) -> Vec<Device> {
        #[derive(Deserialize)]
        struct Raw {
            name: String,
            description: String,
        }
        let raw: Vec<Raw> = self
            .mpv
            .get("audio-device-list")
            .and_then(|j| serde_json::from_str(&j).ok())
            .unwrap_or_default();
        // mpv lists every back end. Keep the system's own.
        let keep: &[&str] = if cfg!(windows) {
            &["wasapi/"]
        } else if cfg!(target_os = "macos") {
            &["coreaudio/"]
        } else {
            &["pipewire/", "alsa/hw:"]
        };
        let mut list = vec![Device { id: SYSTEM_DEVICE.into(), name: "System default".into() }];
        list.extend(
            raw.into_iter()
                .filter(|d| keep.iter().any(|k| d.name.starts_with(k)))
                .map(|d| Device { id: d.name, name: d.description }),
        );
        list
    }

    pub fn status(&self) -> Status {
        self.snapshot(&self.state())
    }

    /// Only reads; nothing here can disturb the music.
    pub fn heard(&self) -> Option<Heard> {
        let s = self.state();
        let index = s.index?;
        let next = match s.repeat {
            Repeat::One => Some(index),
            Repeat::All => Some((index + 1) % s.items.len().max(1)),
            Repeat::Off => Some(index + 1),
        };
        let url = |i: usize| s.items.get(i).map(|t| t.url.clone());
        let live = !s.halted && !s.loading;
        Some(Heard {
            url: url(index)?,
            headers: s.headers.clone(),
            // This one counts what the device still has to play.
            position: live.then(|| self.mpv.number("audio-pts")).flatten().unwrap_or(s.position).max(0.0),
            duration: self.mpv.number("duration").unwrap_or(0.0),
            playing: live && !self.mpv.flag("pause"),
            next: next.and_then(url),
        })
    }

    fn snapshot(&self, s: &State) -> Status {
        let live = s.index.is_some() && !s.halted;
        Status {
            playing: live && !self.mpv.flag("pause"),
            index: s.index,
            position: s.position,
            duration: self.mpv.number("duration").unwrap_or(0.0),
            signal: if live { self.signal(s) } else { None },
            clipped: if live && s.equalized { self.mpv.number("audio-clipped").unwrap_or(0.0) as u32 } else { 0 },
        }
    }

    fn signal(&self, s: &State) -> Option<Signal> {
        let int = |name: &str| self.mpv.number(name).map(|n| n as u32);
        let item = s.items.get(s.index?)?;
        let ao = self.mpv.get("current-ao")?;
        // Other back ends ignore the exclusive setting without saying so.
        let exclusive = self.mpv.flag("audio-exclusive")
            && (["wasapi", "coreaudio", "coreaudio_exclusive", "pipewire"].contains(&ao.as_str())
                || (ao == "alsa" && s.device.starts_with("alsa/hw:")));
        Some(judge(&Facts {
            codec: item.codec.clone().or_else(|| self.mpv.get("audio-codec-name"))?,
            source_rate: int("audio-params/samplerate")?,
            source_channels: int("audio-params/channel-count")?,
            file_bits: item.bits,
            decoded_format: self.mpv.get("audio-params/format")?,
            output_rate: int("audio-out-params/samplerate")?,
            output_channels: int("audio-out-params/channel-count")?,
            output_format: self.mpv.get("audio-out-params/format")?,
            exclusive,
            volume: self.mpv.number("volume")?,
            equalizer: s.equalized,
        }))
    }

    fn problem(&self, message: impl Into<String>) {
        (self.listener)(Notice::Problem(message.into()));
    }

    fn failed(&self, code: i32) {
        let mut s = self.state();
        if s.halted {
            return;
        }
        s.failures += 1;
        s.loading = false; // mpv moves on to the next track by itself
        if code == mpv::ERROR_AO_INIT_FAILED {
            // Without this mpv would race through the whole queue, failing each track.
            self.halt(&mut s);
            let pure = s.profile.pure;
            drop(s);
            self.problem(if pure {
                "This output could not be opened in Pure mode. Another app may be using it, or it may not support this track's format."
            } else {
                "This output could not be opened. Check that it is connected and switched on."
            });
        } else if s.failures >= 3 {
            self.halt(&mut s);
            drop(s);
            self.problem("Playback stopped because several tracks in a row would not load. Check the connection to your Plex server.");
        } else {
            drop(s);
            self.problem("A track could not be played, so it was skipped.");
        }
    }

    fn handle(&self, event: &mpv::Event) {
        use mpv::Event::*;
        match event {
            Failed(code) => self.failed(*code),
            FileLoaded => {
                let mut s = self.state();
                s.loading = false;
                s.failures = 0;
                if let Some(p) = self.mpv.number("playlist-pos").filter(|p| *p >= 0.0) {
                    s.index = Some(p as usize);
                }
                // The start offset was for this file only.
                let _ = self.mpv.set("start", "none");
            }
            Property(name) => match name.as_str() {
                "playlist-pos" => {
                    let mut s = self.state();
                    let pos = self.mpv.number("playlist-pos").filter(|p| *p >= 0.0).map(|p| p as usize);
                    if let (Some(p), false, false) = (pos, s.halted, s.loading) {
                        if s.index != Some(p) {
                            s.index = Some(p);
                            s.position = 0.0;
                        }
                    }
                }
                "idle-active" => {
                    let mut s = self.state();
                    if self.mpv.flag("idle-active") && !s.halted && !s.loading && s.index.is_some() {
                        // The queue ran out: rewind it, ready to play again.
                        s.index = Some(0);
                        s.position = 0.0;
                        s.halted = true;
                    }
                }
                "audio-device-list" => {
                    let devices = self.devices();
                    let mut s = self.state();
                    let lost = s.device != SYSTEM_DEVICE && !devices.iter().any(|d| d.id == s.device);
                    let interrupted = lost && s.index.is_some() && !s.halted;
                    if interrupted {
                        self.halt(&mut s);
                    }
                    drop(s);
                    (self.listener)(Notice::Devices(devices));
                    if interrupted {
                        self.problem("Your output was disconnected, so playback is paused.");
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.mpv.command(&["quit"]);
        self.mpv.wake();
    }
}

fn listen(mpv: Arc<Mpv>, engine: Weak<Engine>, verbose: bool) {
    let mut last = Status::default();
    let mut sent = Instant::now();
    loop {
        let event = mpv.wait(0.25);
        let Some(engine) = engine.upgrade() else { return };
        match &event {
            mpv::Event::Shutdown => return,
            mpv::Event::Log { prefix, level, text } => {
                if verbose {
                    eprintln!("[{prefix}] {level}: {text}");
                }
                continue;
            }
            _ => engine.handle(&event),
        }
        let status = {
            let mut s = engine.state();
            if !s.halted && !s.loading {
                if let Some(t) = mpv.number("time-pos") {
                    s.position = t.max(0.0);
                }
            }
            engine.snapshot(&s)
        };
        // Position alone goes out four times a second; anything else at once.
        let moved_only = Status { position: last.position, ..status.clone() } == last;
        if status != last && (!moved_only || sent.elapsed() >= Duration::from_millis(240)) {
            (engine.listener)(Notice::Status(status.clone()));
            last = status;
            sent = Instant::now();
        }
    }
}
