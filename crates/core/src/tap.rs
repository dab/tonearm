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
use crate::outline::{Listener, Outline};

/// One channel of 16-bit samples at this rate is enough to draw with.
pub const RATE: f64 = 22050.0;
/// Seconds decoded ahead: reading stops at the larger number and carries on at the smaller.
/// A song's outline compares six seconds with the six before, and has to be early.
const AHEAD: (f64, f64) = (20.0, 40.0);
/// The next song is opened this long before it is needed.
const EARLY: f64 = 15.0;
/// Seconds handed out around the place that is heard.
const AROUND: (f64, f64) = (0.2, 2.0);

/// The loudest part of a song is looked for in halves of a second, six of them together.
const PIECE: usize = RATE as usize / 2;
/// Before much of a song is known, its loudest part is taken to be this loud, in decibels.
/// Each second that turns out quieter takes a tenth off.
const LIKELY: f64 = -18.0;

pub struct Tap {
    libraries: Vec<PathBuf>,
    dir: PathBuf,
    state: Mutex<(u32, Vec<Reading>)>,
    /// What earlier readings of a song found, so a jump does not forget it.
    known: Mutex<(String, Loudness)>,
}

/// One song being decoded, from `start` seconds on.
struct Reading {
    id: u32,
    url: String,
    start: f64,
    file: PathBuf,
    mpv: Option<Mpv>,
    measured: Loudness,
    listener: Listener,
    /// Bytes the listener has had.
    listened: u64,
}

/// How loud the loudest three seconds of a song are, as far as it has been decoded.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct Loudness {
    /// Mean power, 1 for full scale.
    most: f64,
    pieces: usize,
    last: [f64; 6],
}

impl Loudness {
    fn add(&mut self, samples: &[u8]) {
        let power: f64 = samples.chunks_exact(2).map(|b| (f64::from(i16::from_le_bytes([b[0], b[1]])) / 32768.0).powi(2)).sum();
        self.last[self.pieces % 6] = power / (samples.len() / 2).max(1) as f64;
        self.pieces += 1;
        if self.pieces >= 6 {
            self.most = self.most.max(self.last.iter().sum::<f64>() / 6.0);
        }
    }

    fn with(self, other: Self) -> Self {
        Loudness { most: self.most.max(other.most), pieces: self.pieces.max(other.pieces), last: self.last }
    }

    fn decibels(&self) -> f64 {
        let likely = LIKELY - self.pieces as f64 * 0.05;
        (10.0 * self.most.max(1e-10).log10()).max(likely).max(-50.0)
    }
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
    /// The loudest part of the song so far known, in decibels below full scale.
    pub loudest: f64,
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
        Ok(Reading { id, url: url.into(), start, file, mpv: Some(mpv), measured: Loudness::default(), listener: Listener::default(), listened: 0 })
    }

    /// Seconds into the song that have been decoded.
    fn end(&self) -> f64 {
        let bytes = std::fs::metadata(&self.file).map_or(0, |m| m.len());
        self.start + (bytes / 2) as f64 / RATE
    }

    /// Measures what has been decoded since the last time.
    fn measure(&mut self) {
        let Ok(mut f) = File::open(&self.file) else { return };
        let mut piece = vec![0; PIECE * 2];
        if f.seek(SeekFrom::Start((self.measured.pieces * PIECE * 2) as u64)).is_ok() {
            while f.read_exact(&mut piece).is_ok() {
                self.measured.add(&piece);
            }
        }
    }

    fn listen(&mut self) {
        let Ok(mut f) = File::open(&self.file) else { return };
        let mut new = Vec::new();
        if f.seek(SeekFrom::Start(self.listened)).is_ok() && f.read_to_end(&mut new).is_ok() {
            new.truncate(new.len() & !1);
            self.listened += new.len() as u64;
            self.listener.add(&new);
        }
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
        Tap { libraries, dir, state: Mutex::default(), known: Mutex::default() }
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
        // Between two songs the place is 0 for a moment, so what was prepared stays while it is still next.
        readings.retain(|r| r.id == id || heard.next.as_deref().is_some_and(|n| r.has(n, 0.0)));
        // The next song is measured as it comes in, so nothing waits for that when it starts.
        readings.iter_mut().for_each(Reading::measure);
        let Some(r) = readings.iter().find(|r| r.id == id) else { return Ok(Chunk::default()) };
        r.pace(position);
        let measured = r.measured;
        let loudest = {
            let mut known = self.known.lock().unwrap_or_else(|e| e.into_inner());
            let all = if known.0 == heard.url { known.1.with(measured) } else { measured };
            *known = (heard.url.clone(), all);
            all.decibels()
        };
        for other in readings.iter().filter(|r| r.id != id) {
            other.pace(0.0);
        }
        let place = |seconds: f64| (seconds.max(0.0) * RATE) as u64;
        let (from, to) = (place(position - AROUND.0), place(position + AROUND.1));
        // After a jump back, or when the song repeats, what the caller has is from another place.
        let from = if reading == id && after <= to + RATE as u64 { from.max(after) } else { from };
        let (first, samples) = r.samples(from, to);
        Ok(Chunk { reading: id, playing: heard.playing, position, first, loudest, samples })
    }

    /// The shape of a reading that `read` has opened, around `place` and as far as it has been decoded.
    pub fn outline(&self, reading: u32, place: f64) -> Option<Outline> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let r = state.1.iter_mut().find(|r| r.id == reading)?;
        r.listen();
        Some(r.listener.outline(r.id, r.start, place))
    }

    /// Ends all reading; the files go too.
    pub fn close(&self) {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).1.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seconds(l: &mut Loudness, seconds: usize, size: i16) {
        let piece: Vec<u8> = (0..PIECE).flat_map(|i| (if i % 2 == 0 { size } else { -size }).to_le_bytes()).collect();
        (0..seconds * 2).for_each(|_| l.add(&piece));
    }

    #[test]
    fn the_loudest_part_counts() {
        let mut l = Loudness::default();
        seconds(&mut l, 20, 1036); // -30 dB
        assert!((l.decibels() + 20.0).abs() < 0.1, "a quiet start is not taken for the loudest part: {}", l.decibels());
        seconds(&mut l, 5, 16384);
        seconds(&mut l, 60, 1036);
        assert!((l.decibels() + 6.0).abs() < 0.1, "{}", l.decibels());
    }

    #[test]
    fn a_quiet_song_becomes_its_own_measure() {
        let mut l = Loudness::default();
        seconds(&mut l, 1, 1036);
        assert!(l.decibels() > -19.0);
        seconds(&mut l, 200, 1036);
        assert!((l.decibels() + 30.0).abs() < 0.1, "{}", l.decibels());
        let mut silence = Loudness::default();
        seconds(&mut silence, 900, 0);
        assert_eq!(silence.decibels(), -50.0);
    }

    #[test]
    fn a_jump_keeps_what_was_known() {
        let (mut before, mut after) = (Loudness::default(), Loudness::default());
        seconds(&mut before, 10, 16384);
        seconds(&mut after, 10, 1036);
        assert!((after.with(before).decibels() + 6.0).abs() < 0.1);
    }
}
