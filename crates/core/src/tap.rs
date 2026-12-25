//! A second, silent reading of the current song, for the visualizers.
//!
//! The player itself is never touched: a filter in its chain would end bit-perfect output, and
//! an output held in exclusive mode cannot be recorded. So another mpv decodes the same song
//! into a small temporary file, a little ahead of what is heard.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::engine::Heard;
use crate::mpv::Mpv;

/// One channel of 16-bit samples at this rate is enough to draw with.
pub const RATE: f64 = 22050.0;
/// Seconds decoded ahead: reading stops at the larger number and carries on at the smaller.
const AHEAD: (f64, f64) = (12.0, 40.0);
/// The next song is opened this long before it is needed.
const EARLY: f64 = 15.0;
/// Seconds handed out around the place that is heard.
const AROUND: (f64, f64) = (0.2, 2.0);

pub struct Tap {
    libraries: Vec<PathBuf>,
    dir: PathBuf,
    state: Mutex<(u32, Vec<Reading>)>,
}

/// One song being decoded, from `start` seconds on.
struct Reading {
    id: u32,
    url: String,
    start: f64,
    file: PathBuf,
    mpv: Option<Mpv>,
}

/// What the page gets: samples, and which place in the song is heard right now.
#[derive(Debug, Default)]
pub struct Chunk {
    /// Changes with the song, and after a jump; samples of different readings do not join.
    pub reading: u32,
    pub playing: bool,
    pub position: f64,
    /// Place of the first sample, counted from the start of the song.
    pub first: u64,
    pub samples: Vec<u8>,
}

impl Reading {
    fn open(libraries: &[PathBuf], dir: &Path, id: u32, url: &str, headers: &str, start: f64) -> Result<Self, String> {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let file = dir.join(format!("{}-{id}.pcm", std::process::id()));
        let from = start.to_string();
        let mpv = Mpv::new(
            libraries,
            &[
                ("config", "no"),
                ("terminal", "no"),
                ("idle", "yes"),
                ("vid", "no"),
                ("sid", "no"),
                ("audio-display", "no"),
                ("ytdl", "no"),
                ("load-scripts", "no"),
                ("user-agent", "Tonearm"),
                ("tls-verify", "yes"),
                ("ao", "pcm"),
                ("ao-pcm-file", &file.to_string_lossy()),
                ("ao-pcm-waveheader", "no"),
                ("audio-format", "s16"),
                ("audio-samplerate", "22050"),
                ("audio-channels", "mono"),
                ("gapless-audio", "no"),
                ("hr-seek", "yes"),
                ("start", &from),
                // Only what is needed soon: the player has the first call on the network.
                ("demuxer-max-bytes", "8MiB"),
                ("demuxer-readahead-secs", "10"),
            ],
        )?;
        mpv.set("http-header-fields", headers)?;
        mpv.command(&["loadfile", url])?;
        Ok(Reading { id, url: url.into(), start, file, mpv: Some(mpv) })
    }

    /// Seconds into the song that have been decoded.
    fn end(&self) -> f64 {
        let bytes = std::fs::metadata(&self.file).map_or(0, |m| m.len());
        self.start + (bytes / 2) as f64 / RATE
    }

    fn has(&self, url: &str, position: f64) -> bool {
        self.url == url && position >= self.start - 0.05 && position < self.end().max(self.start) + 3.0
    }

    /// Lets the decoder run or rest, so a long song is not fetched all at once.
    fn pace(&self, position: f64) {
        let Some(mpv) = &self.mpv else { return };
        let ahead = self.end() - position;
        if ahead > AHEAD.1 || ahead < AHEAD.0 {
            let _ = mpv.set("pause", if ahead > AHEAD.1 { "yes" } else { "no" });
        }
    }

    fn samples(&self, from: u64, to: u64) -> (u64, Vec<u8>) {
        let start = (self.start * RATE).round() as u64;
        let from = from.max(start);
        let mut out = Vec::new();
        if to > from {
            if let Ok(mut f) = File::open(&self.file) {
                if f.seek(SeekFrom::Start((from - start) * 2)).is_ok() {
                    let _ = f.take((to - from) * 2).read_to_end(&mut out);
                }
            }
            out.truncate(out.len() & !1);
        }
        (from, out)
    }
}

impl Drop for Reading {
    fn drop(&mut self) {
        // Closing can wait for the network, so nothing here waits for it.
        let (mpv, file) = (self.mpv.take(), std::mem::take(&mut self.file));
        std::thread::spawn(move || {
            drop(mpv);
            let _ = std::fs::remove_file(file);
        });
    }
}

impl Tap {
    /// `dir` holds the temporary files; what an earlier run left there is removed.
    pub fn new(libraries: Vec<PathBuf>, dir: PathBuf) -> Self {
        let _ = std::fs::remove_dir_all(&dir);
        Tap { libraries, dir, state: Mutex::default() }
    }

    /// Samples around the place that is heard. `after` is the end of what the caller has of `reading`.
    pub fn read(&self, heard: &Heard, reading: u32, after: u64) -> Result<Chunk, String> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let (count, readings) = &mut *state;
        let position = heard.position;
        let mut open = |readings: &mut Vec<Reading>, url: &str, start: f64| {
            *count += 1;
            Reading::open(&self.libraries, &self.dir, *count, url, &heard.headers, start).map(|r| readings.push(r))
        };
        let soon = heard.next.as_deref().filter(|_| heard.duration > 0.0 && position > heard.duration - EARLY);
        if !readings.iter().any(|r| r.has(&heard.url, position)) {
            // Nothing fits, so an old reading of this song is of no use either.
            readings.retain(|r| r.url != heard.url);
            open(readings, &heard.url, if position < 1.0 { 0.0 } else { position - AROUND.0 })?;
        }
        if let Some(next) = soon {
            if !readings.iter().any(|r| r.has(next, 0.0)) {
                open(readings, next, 0.0)?;
            }
        }
        let current = readings.iter().rposition(|r| r.has(&heard.url, position)).unwrap_or(0);
        let id = readings[current].id;
        readings.retain(|r| r.id == id || soon.is_some_and(|n| r.has(n, 0.0)));
        let Some(r) = readings.iter().find(|r| r.id == id) else { return Ok(Chunk::default()) };
        r.pace(position);
        for other in readings.iter().filter(|r| r.id != id) {
            other.pace(0.0);
        }
        let place = |seconds: f64| (seconds.max(0.0) * RATE) as u64;
        let (from, to) = (place(position - AROUND.0), place(position + AROUND.1));
        // After a jump back, or when the song repeats, what the caller has is from another place.
        let from = if reading == id && after <= to + RATE as u64 { from.max(after) } else { from };
        let (first, samples) = r.samples(from, to);
        Ok(Chunk { reading: id, playing: heard.playing, position, first, samples })
    }

    /// Ends all reading; the files go too.
    pub fn close(&self) {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).1.clear();
    }
}
