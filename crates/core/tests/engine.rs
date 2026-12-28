//! Plays generated files through the real engine.
//!
//! The normal tests write the engine's output to a file and compare every sample.
//! The ignored ones need sound hardware or the internet; they only play silence.

use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use tonearm_core::eq::{Band, Eq, Kind};
use tonearm_core::engine::{Engine, Item, Notice, Profile, Repeat, Status};
use tonearm_core::signal::Verdict;
use tonearm_core::tap::{Tap, RATE};

fn dirs() -> Vec<PathBuf> {
    vec![tonearm_core::mpv::vendored()]
}

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("tonearm-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Noise, so that any resampling, dither, gain or missing sample shows up.
fn noise(count: usize, bits: u32, seed: u32) -> Vec<i32> {
    let mut x = seed;
    (0..count)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 17;
            x ^= x << 5;
            (x as i32) >> (32 - bits)
        })
        .collect()
}

fn wav(path: &Path, samples: &[i32], rate: u32, bits: u32) -> Item {
    let bytes = bits / 8;
    let size = samples.len() as u32 * bytes;
    let mut out = Vec::new();
    out.extend(b"RIFF");
    out.extend((36 + size).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(rate.to_le_bytes());
    out.extend((rate * 2 * bytes).to_le_bytes());
    out.extend((2 * bytes as u16).to_le_bytes());
    out.extend((bits as u16).to_le_bytes());
    out.extend(b"data");
    out.extend(size.to_le_bytes());
    for s in samples {
        out.extend(&s.to_le_bytes()[..bytes as usize]);
    }
    std::fs::write(path, out).unwrap();
    Item { url: path.to_string_lossy().into_owned(), codec: Some("pcm".into()), bits: Some(bits) }
}

struct Rig {
    engine: Arc<Engine>,
    notices: Mutex<mpsc::Receiver<Notice>>,
}

fn rig(extra: &[(&str, &str)]) -> Rig {
    let (tx, rx) = mpsc::channel();
    let tx = Mutex::new(tx);
    let engine = Engine::new(&dirs(), extra, Box::new(move |n| drop(tx.lock().unwrap().send(n)))).unwrap();
    Rig { engine, notices: Mutex::new(rx) }
}

impl Rig {
    fn until(&self, what: &str, test: impl Fn(&Status) -> bool) -> Status {
        let end = Instant::now() + Duration::from_secs(10);
        while Instant::now() < end {
            let s = self.engine.status();
            if test(&s) {
                return s;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        panic!("timed out waiting for: {what}; last status {:?}", self.engine.status());
    }

    fn problem(&self) -> String {
        let rx = self.notices.lock().unwrap();
        let end = Instant::now() + Duration::from_secs(10);
        while let Ok(n) = rx.recv_timeout(end.saturating_duration_since(Instant::now())) {
            if let Notice::Problem(p) = n {
                return p;
            }
        }
        panic!("no problem was reported");
    }
}

/// Plays the tracks into a file and returns the samples, scaled back to `bits`.
fn capture(name: &str, tracks: &[Vec<i32>], bits: u32) -> Vec<i32> {
    capture_repeating(name, tracks, bits, Repeat::Off)
}

/// With a repeat, goes on until at least three rounds are written.
fn capture_repeating(name: &str, tracks: &[Vec<i32>], bits: u32, repeat: Repeat) -> Vec<i32> {
    let dir = folder(name);
    let items = tracks
        .iter()
        .enumerate()
        .map(|(i, t)| wav(&dir.join(format!("{i}.wav")), t, 44100, bits))
        .collect();
    let out = dir.join("out.pcm");
    let r = rig(&[("ao", "pcm"), ("ao-pcm-file", out.to_str().unwrap()), ("ao-pcm-waveheader", "no"), ("ao-pcm-append", "yes")]);
    r.engine.set_repeat(repeat).unwrap();
    r.engine.play(items, 0).unwrap();
    if repeat != Repeat::Off {
        let round: usize = tracks.iter().map(|t| t.len() * bits as usize / 8).sum();
        while std::fs::metadata(&out).map_or(0, |m| m.len()) < 3 * round as u64 {
            assert!(r.engine.status().playing);
            std::thread::sleep(Duration::from_millis(1));
        }
        r.engine.set_repeat(Repeat::Off).unwrap();
    }
    r.until("the end of the queue", |s| !s.playing && s.index == Some(0));
    drop(r);
    std::thread::sleep(Duration::from_millis(300)); // let mpv close the file
    let data = std::fs::read(&out).unwrap();
    std::fs::remove_dir_all(&dir).ok();
    if bits == 16 {
        data.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as i32).collect()
    } else {
        data.chunks_exact(4)
            .map(|b| {
                let v = i32::from_le_bytes([b[0], b[1], b[2], b[3]]);
                assert_eq!(v & 0xff, 0, "something was added below the 24th bit");
                v >> 8
            })
            .collect()
    }
}

fn assert_same(got: &[i32], want: &[i32]) {
    let differ = got.iter().zip(want).position(|(a, b)| a != b);
    assert_eq!((got.len(), differ), (want.len(), None), "output length and first differing sample");
}

#[test]
fn an_album_comes_out_sample_for_sample_with_no_gaps_16_bit() {
    let tracks = [noise(88_200, 16, 1), noise(88_202, 16, 2), noise(70_000, 16, 3)];
    assert_same(&capture("16", &tracks, 16), &tracks.concat());
}

#[test]
fn an_album_comes_out_sample_for_sample_with_no_gaps_24_bit() {
    let tracks = [noise(88_200, 24, 4), noise(88_202, 24, 5)];
    assert_same(&capture("24", &tracks, 24), &tracks.concat());
}

#[test]
fn queue_controls_work_and_position_survives_an_output_change() {
    let dir = folder("queue");
    let items: Vec<Item> =
        (0..3).map(|i| wav(&dir.join(format!("{i}.wav")), &vec![0; 44100 * 2 * 20], 44100, 16)).collect();
    let r = rig(&[("ao", "null")]);
    let e = &r.engine;
    e.play(items, 1).unwrap();
    r.until("track 2 playing", |s| s.playing && s.index == Some(1) && s.position > 0.1);
    e.next().unwrap();
    r.until("track 3 playing", |s| s.index == Some(2) && s.position > 0.1);
    e.seek(10.0).unwrap();
    r.until("seek to 10 s", |s| s.position > 10.0 && s.position < 12.0);

    e.set_output("auto", Profile { pure: true, volume: 40.0 }, &Eq::default()).unwrap();
    let s = r.until("resumed after the change", |s| s.playing && s.duration > 0.0 && s.position > 10.3);
    assert!(s.index == Some(2) && s.position < 13.0, "{s:?}");
    assert_eq!(s.signal.map(|s| s.verdict), Some(Verdict::Shared), "a fake output must never be called exclusive");

    e.set_output("auto", Profile { pure: false, volume: 40.0 }, &Eq::default()).unwrap();
    r.until("resumed in the other mode", |s| s.playing && s.duration > 0.0 && s.position > 10.3);

    e.previous().unwrap();
    r.until("restarted track 3", |s| s.index == Some(2) && s.position < 2.0);
    e.previous().unwrap();
    r.until("went back to track 2", |s| s.index == Some(1));
    e.pause().unwrap();
    r.until("paused", |s| !s.playing);
    e.toggle().unwrap();
    r.until("playing again", |s| s.playing);
    e.jump(2).unwrap();
    r.until("track 3 again", |s| s.index == Some(2) && s.duration > 0.0 && s.position > 0.1);
    e.seek(19.8).unwrap();
    r.until("rewound at the end", |s| !s.playing && s.index == Some(0) && s.position == 0.0);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn a_restored_queue_waits_for_play_and_starts_where_it_was() {
    let dir = folder("restore");
    let items: Vec<Item> =
        (0..3).map(|i| wav(&dir.join(format!("{i}.wav")), &vec![0; 44100 * 2 * 20], 44100, 16)).collect();
    let r = rig(&[("ao", "null")]);
    let e = &r.engine;
    e.restore(items, 1, 12.0).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(600));
    let s = e.status();
    assert!(!s.playing && s.index == Some(1) && s.position == 12.0 && s.signal.is_none(), "{s:?}");
    e.toggle().unwrap();
    r.until("playing from 12 s", |s| s.playing && s.index == Some(1) && s.position > 12.1 && s.position < 14.0);
    e.next().unwrap();
    r.until("the next track from its start", |s| s.index == Some(2) && s.position > 0.1 && s.position < 2.0);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn the_queue_can_be_edited_without_disturbing_the_music() {
    let dir = folder("edit");
    // Told apart by their length: 10, 11, 12... seconds.
    let item = |n: usize| wav(&dir.join(format!("{n}.wav")), &vec![0; 44100 * 2 * (10 + n)], 44100, 16);
    let r = rig(&[("ao", "null")]);
    let e = &r.engine;
    e.play(vec![item(0), item(1), item(2)], 1).unwrap();
    r.until("track 1 playing", |s| s.playing && s.duration == 11.0 && s.position > 0.3);
    let before = e.status().position;

    e.insert(vec![item(3), item(4)], 2).unwrap(); // 0 [1] 3 4 2
    e.insert(vec![item(5)], 0).unwrap(); // 5 0 [1] 3 4 2
    e.shift(5, 3).unwrap(); // 5 0 [1] 2 3 4
    e.shift(0, 5).unwrap(); // 0 [1] 2 3 4 5
    e.shift(1, 2).unwrap(); // 0 2 [1] 3 4 5
    e.remove(0).unwrap(); // 2 [1] 3 4 5
    e.remove(3).unwrap(); // 2 [1] 3 5
    assert!(e.remove(1).is_err(), "the current track stays");
    let s = r.until("still track 1", |s| s.index == Some(1) && s.position > before + 0.3);
    assert!(s.playing && s.duration == 11.0 && s.position < before + 3.0, "{s:?}");

    e.seek(10.8).unwrap();
    r.until("track 3 follows by itself", |s| s.index == Some(2) && s.duration == 13.0 && s.position > 0.1);
    e.next().unwrap();
    r.until("then track 5", |s| s.index == Some(3) && s.duration == 15.0 && s.position > 0.1);
    e.jump(0).unwrap();
    r.until("track 2 is first", |s| s.index == Some(0) && s.duration == 12.0 && s.position > 0.1);

    // The same while nothing is loaded, as after a restart.
    e.restore(vec![item(0), item(1), item(2)], 2, 3.0).unwrap();
    e.remove(0).unwrap();
    e.insert(vec![item(4)], 0).unwrap(); // 4 1 [2]
    e.shift(2, 0).unwrap(); // [2] 4 1
    assert!(!e.status().playing);
    e.toggle().unwrap();
    r.until("track 2 from 3 s", |s| s.playing && s.index == Some(0) && s.duration == 12.0 && s.position > 3.0 && s.position < 5.0);
    e.next().unwrap();
    r.until("then track 4", |s| s.index == Some(1) && s.duration == 14.0);
    e.clear().unwrap();
    r.until("nothing left", |s| !s.playing && s.index.is_none());
    e.toggle().unwrap();
    assert!(!e.status().playing);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn a_bad_track_is_skipped_and_a_dead_server_stops_playback() {
    let dir = folder("bad");
    let good = wav(&dir.join("good.wav"), &vec![0; 44100 * 2 * 5], 44100, 16);
    let bad = Item { url: dir.join("missing.flac").to_string_lossy().into_owned(), ..Item::default() };
    let r = rig(&[("ao", "null")]);
    r.engine.play(vec![bad.clone(), good], 0).unwrap();
    assert!(r.problem().contains("skipped"));
    r.until("the good track", |s| s.playing && s.index == Some(1) && s.position > 0.1);

    r.engine.play(vec![bad; 6], 0).unwrap();
    while !r.problem().contains("stopped") {}
    r.until("stopped", |s| !s.playing);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn an_output_that_cannot_open_stops_playback_and_keeps_the_place() {
    let dir = folder("ao");
    let items: Vec<Item> =
        (0..3).map(|i| wav(&dir.join(format!("{i}.wav")), &vec![0; 44100 * 2 * 5], 44100, 16)).collect();
    let r = rig(&[]);
    r.engine.set_output("wasapi/{not-a-real-device}", Profile { pure: true, volume: 100.0 }, &Eq::default()).unwrap();
    r.engine.play(items, 1).unwrap();
    let p = r.problem();
    assert!(p.contains("output") || p.contains("Output"), "{p}");
    let s = r.until("stopped", |s| !s.playing);
    assert_eq!(s.index, Some(1));
    std::fs::remove_dir_all(dir).ok();
}

/// The equalizer runs across the join of two tracks as if they were one, and leaves no trace when off.
#[test]
fn the_equalizer_works_across_a_join_and_disappears_when_off() {
    let half = 44100;
    let tone = |from: usize| -> Vec<i32> {
        (from..from + half).flat_map(|i| [((i as f64 * 60.0 * std::f64::consts::TAU / 44100.0).sin() * 2e6) as i32; 2]).collect()
    };
    let play = |name: &str, eq: &Eq, volume: f64| {
        let dir = folder(name);
        let items = vec![wav(&dir.join("1.wav"), &tone(0), 44100, 24), wav(&dir.join("2.wav"), &tone(half), 44100, 24)];
        let out = dir.join("out.pcm");
        let r = rig(&[("ao", "pcm"), ("ao-pcm-file", out.to_str().unwrap()), ("ao-pcm-waveheader", "no"), ("ao-pcm-append", "yes")]);
        assert!(r.engine.can_equalize());
        r.engine.set_output("auto", Profile { pure: true, volume }, eq).unwrap();
        r.engine.play(items, 0).unwrap();
        r.until("the end of the queue", |s| !s.playing && s.index == Some(0));
        drop(r);
        std::thread::sleep(Duration::from_millis(300));
        let data = std::fs::read(&out).unwrap();
        std::fs::remove_dir_all(&dir).ok();
        data.chunks_exact(8).map(|b| f64::from(i32::from_le_bytes([b[0], b[1], b[2], b[3]])) / 256.0).collect::<Vec<_>>()
    };
    let band = |gain| Eq { on: true, bands: vec![Band { kind: Kind::Peak, frequency: 60.0, gain, q: 1.0 }], ..Eq::default() };
    let level = |s: &[f64]| s.iter().fold(0.0, |m: f64, v| m.max(v.abs()));
    let whole: Vec<f64> = tone(0).into_iter().chain(tone(half)).step_by(2).map(f64::from).collect();

    assert_eq!(play("eq-off", &Eq { on: false, ..band(6.0) }, 100.0), whole);
    let cut = play("eq-cut", &band(-6.0), 100.0);
    assert_eq!(cut.len(), whole.len());
    assert!((level(&cut[half / 2..]) / 2e6 - 0.5012).abs() < 0.0005, "{}", level(&cut[half / 2..]));
    // A tone this low bends very little from sample to sample; a click would stand out.
    let bend = |s: &[f64]| s.windows(3).fold(0.0, |m: f64, w| m.max((w[0] - 2.0 * w[1] + w[2]).abs()));
    assert!(bend(&cut[half - 200..half + 200]) < 82.0, "{}", bend(&cut[half - 200..half + 200]));
    let quiet = play("eq-quiet", &Eq::default(), 10.0);
    assert!((level(&quiet) - 2000.0).abs() < 3.0, "{}", level(&quiet));
}

/// Turning the bass down moves the edges of a full square wave apart, so its peaks grow.
#[test]
fn peaks_that_became_too_loud_are_counted() {
    let dir = folder("eq-loud");
    let square = (0..44100 * 5).flat_map(|i| [if i / 200 % 2 == 0 { 32767 } else { -32767 }; 2]).collect::<Vec<i32>>();
    let r = rig(&[("ao", "null")]);
    let mut eq = Eq { on: true, bands: vec![Band { kind: Kind::Low, frequency: 100.0, gain: -6.0, q: 0.7 }], ..Eq::default() };
    r.engine.set_output("auto", Profile { pure: true, volume: 100.0 }, &eq).unwrap();
    r.engine.play(vec![wav(&dir.join("1.wav"), &square, 44100, 16)], 0).unwrap();
    r.until("a count", |s| s.clipped > 0);
    r.engine.set_volume(80.0).unwrap();
    std::thread::sleep(Duration::from_millis(800));
    let before = r.engine.status().clipped;
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(r.engine.status().clipped, before, "turning it down is the cure");
    eq.on = false;
    r.engine.set_equalizer(&eq).unwrap();
    assert_eq!(r.engine.status().clipped, 0);
    drop(r);
    std::fs::remove_dir_all(dir).ok();
}

/// cargo test -p tonearm-core -- --ignored --nocapture hardware
#[test]
#[ignore = "opens every sound output in exclusive mode, playing silence"]
fn hardware() {
    let dir = folder("hw");
    let r = rig(&[]);
    for (rate, bits) in [(44100, 16), (96000, 24)] {
        let item = wav(&dir.join(format!("{rate}.wav")), &vec![0; rate as usize * 2 * 5], rate, bits);
        for d in r.engine.devices().into_iter().skip(1) {
            for pure in [true, false] {
                r.engine.set_output(&d.id, Profile { pure, volume: 100.0 }, &Eq::default()).unwrap();
                r.engine.play(vec![item.clone()], 0).unwrap();
                let end = Instant::now() + Duration::from_millis(2500);
                let mut s = r.engine.status();
                while Instant::now() < end && !(s.signal.is_some() && s.position > 0.2) {
                    std::thread::sleep(Duration::from_millis(20));
                    s = r.engine.status();
                }
                let mode = if pure { "pure" } else { "shared" };
                match s.signal {
                    Some(g) => println!("{rate}/{bits} {mode:6} {:48} -> {}/{:?} {:?} at {:.1}s", d.name, g.output_rate, g.output_bits, g.verdict, s.position),
                    None => println!("{rate}/{bits} {mode:6} {:48} -> would not open", d.name),
                }
            }
        }
    }
    std::fs::remove_dir_all(dir).ok();
}

/// The access token is a header on these requests, so a fake certificate must be refused.
/// Both addresses fail to play; run with TONEARM_LOG=1 to see that only the first is a certificate error.
#[test]
#[ignore = "needs the internet"]
fn certificates_are_checked() {
    for (url, trusted) in [("https://self-signed.badssl.com/", false), ("https://badssl.com/", true)] {
        eprintln!("== {url} (trusted: {trusted})");
        let r = rig(&[("ao", "null")]);
        r.engine.play(vec![Item { url: url.into(), ..Item::default() }], 0).unwrap();
        r.problem();
    }
}

#[test]
fn the_queue_can_be_put_in_another_order_while_it_plays() {
    let dir = folder("arrange");
    let item = |n: usize| wav(&dir.join(format!("{n}.wav")), &vec![0; 44100 * 2 * (10 + n)], 44100, 16);
    let r = rig(&[("ao", "null")]);
    let e = &r.engine;
    e.play((0..5).map(item).collect(), 1).unwrap();
    let before = r.until("track 1 playing", |s| s.playing && s.duration == 11.0 && s.position > 0.3);
    e.arrange(&[3, 0, 4, 1, 2]).unwrap();
    let s = r.until("the same track, further on", |s| s.position > before.position + 0.3);
    assert!(s.playing && s.index == Some(3) && s.duration == 11.0, "{s:?}");
    for (place, track) in [3, 0, 4, 1, 2].into_iter().enumerate() {
        e.jump(place).unwrap();
        r.until("the right track in each place", |s| s.index == Some(place) && s.duration == (10 + track) as f64);
    }
    assert!(e.arrange(&[0, 1, 2]).is_err() && e.arrange(&[0, 0, 1, 2, 3]).is_err());
    // A queue that waits is put in order as well, without starting it.
    e.restore((0..5).map(item).collect(), 4, 2.0).unwrap();
    e.arrange(&[4, 3, 2, 1, 0]).unwrap();
    let s = e.status();
    assert!(!s.playing && s.index == Some(0) && s.position == 2.0, "{s:?}");
    e.toggle().unwrap();
    r.until("its own track plays", |s| s.playing && s.duration == 14.0 && s.position > 2.1);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn repeating_neither_adds_nor_loses_a_sample() {
    let check = |name: &str, tracks: &[Vec<i32>], repeat| {
        let round = tracks.concat();
        let got = capture_repeating(name, tracks, 16, repeat);
        assert!(got.len() >= 3 * round.len());
        assert_same(&got, &round.repeat(got.len() / round.len()));
    };
    check("again-all", &[noise(44100, 16, 1), noise(30000, 16, 2)], Repeat::All);
    check("again-one", &[noise(50000, 16, 3)], Repeat::One);
}

/// The output holds half a second of sound; starting again must not throw it away.
#[test]
fn a_repeated_track_is_heard_to_its_end() {
    let dir = folder("whole");
    for repeat in [Repeat::One, Repeat::All] {
        let track = wav(&dir.join("t.wav"), &vec![0; 44100 * 2 * 3 / 2], 44100, 16); // 1.5 s
        let r = rig(&[("ao", "null")]);
        r.engine.set_repeat(repeat).unwrap();
        r.engine.play(vec![track], 0).unwrap();
        let mut starts = Vec::new();
        let mut last = f64::MAX;
        while starts.len() < 5 {
            let s = r.until("playing", |s| s.playing);
            if s.position < last {
                starts.push(Instant::now());
            }
            last = s.position;
            std::thread::sleep(Duration::from_millis(5));
        }
        let round = (starts[4] - starts[1]).as_secs_f64() / 3.0;
        eprintln!("{repeat:?}: a round takes {round:.2} s");
        assert!((round - 1.5).abs() < 0.15, "{repeat:?}: a round of 1.5 s took {round:.2} s");
    }
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn repeat_goes_round_the_queue_or_stays_on_one_track() {
    let dir = folder("repeat");
    // Half a second is on its way to the output when the next song begins, and so long its place is 0.
    let item = |n: usize| wav(&dir.join(format!("{n}.wav")), &vec![0; 44100 * 5 + 8820 * n], 44100, 16); // 2.5 s
    let r = rig(&[("ao", "null")]);
    let e = &r.engine;
    e.set_repeat(Repeat::All).unwrap();
    e.play(vec![item(0), item(1)], 1).unwrap();
    r.until("the last track", |s| s.playing && s.index == Some(1) && s.position > 0.2);
    r.until("round to the first", |s| s.playing && s.index == Some(0) && s.position > 0.2);
    r.until("and on", |s| s.playing && s.index == Some(1) && s.position > 0.2);
    e.next().unwrap();
    r.until("next goes round too", |s| s.playing && s.index == Some(0) && s.position > 0.1);
    e.previous().unwrap();
    r.until("and so does previous", |s| s.playing && s.index == Some(1) && s.position > 0.1);

    e.set_repeat(Repeat::One).unwrap();
    r.until("still the same one", |s| s.playing && s.index == Some(1) && s.position > 0.2);
    std::thread::sleep(Duration::from_millis(2500));
    r.until("still the same one", |s| s.playing && s.index == Some(1) && s.position > 0.2);
    e.next().unwrap();
    r.until("another one can be chosen", |s| s.playing && s.index == Some(0) && s.position > 0.1);

    e.set_repeat(Repeat::Off).unwrap();
    e.jump(1).unwrap();
    r.until("the last track plays", |s| s.playing && s.index == Some(1));
    r.until("the end", |s| !s.playing && s.index == Some(0) && s.position == 0.0);
    std::fs::remove_dir_all(dir).ok();
}

#[test]
fn the_queue_survives_hard_editing_while_it_plays() {
    let dir = folder("stress");
    let item = |n: usize| wav(&dir.join(format!("{n}.wav")), &vec![0; 44100 / 2 + 2000 * n], 44100, 16);
    let all: Vec<Item> = (0..8).map(item).collect();
    let r = rig(&[("ao", "null")]);
    let e = &r.engine;
    e.play(all.clone(), 1).unwrap();
    let mut seed = 7usize;
    let mut roll = |n: usize| {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (seed >> 33) % n
    };
    let mut length = all.len();
    let end = std::time::Instant::now() + std::time::Duration::from_secs(4);
    while std::time::Instant::now() < end {
        let at = roll(length);
        match roll(6) {
            0 | 1 if length < 14 => {
                e.insert(vec![all[roll(8)].clone()], at).unwrap();
                length += 1;
            }
            2 | 3 if length > 4 => {
                if e.remove(at).is_ok() {
                    length -= 1;
                }
            }
            4 => e.shift(at, roll(length)).unwrap(),
            _ => std::thread::sleep(std::time::Duration::from_millis(roll(60) as u64)),
        }
        if !e.status().playing {
            e.jump(roll(length)).unwrap();
        }
    }
    // Whatever the queue looks like now, it still plays what it is asked to.
    let long = wav(&dir.join("long.wav"), &vec![0; 44100 * 2 * 5], 44100, 16);
    e.play(vec![all[0].clone(), long], 1).unwrap();
    r.until("still playing", |s| s.playing && s.index == Some(1) && s.position > 0.3);
    std::fs::remove_dir_all(dir).ok();
}

/// A tone that rises with time, so a few samples tell which place in the song they are from.
fn rising(seconds: f64, rate: u32, from: f64) -> Vec<i32> {
    let mut phase = 0f64;
    (0..(seconds * rate as f64) as usize)
        .flat_map(|i| {
            phase += (from + 100.0 * i as f64 / rate as f64) / rate as f64;
            let v = ((phase * std::f64::consts::TAU).sin() * 12000.0) as i32;
            [v, v]
        })
        .collect()
}

/// Pitch of these samples, from the distance between the points where they rise through zero.
fn pitch(bytes: &[u8]) -> f64 {
    let s: Vec<f64> = bytes.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f64).collect();
    let ups: Vec<f64> = s.windows(2).enumerate().filter(|(_, w)| w[0] < 0.0 && w[1] >= 0.0).map(|(i, w)| i as f64 - w[0] / (w[1] - w[0])).collect();
    (ups.len() - 1) as f64 / (ups[ups.len() - 1] - ups[0]) * RATE
}

#[test]
fn the_visualizers_get_the_place_that_is_heard() {
    let dir = folder("tap");
    let items = vec![wav(&dir.join("a.wav"), &rising(20.0, 96000, 400.0), 96000, 24), wav(&dir.join("b.wav"), &rising(20.0, 44100, 3000.0), 44100, 16)];
    let r = rig(&[("ao", "null")]);
    let files = dir.join("files");
    let tap = Tap::new(dirs(), files.clone());
    r.engine.play(items, 0).unwrap();
    r.until("plays", |s| s.playing && s.position > 0.2);
    let check = |what: &str, start: f64| {
        let began = Instant::now();
        loop {
            let heard = r.engine.heard().unwrap();
            let c = tap.read(&heard, 0, 0).unwrap();
            let skip = ((c.position * RATE) as u64).saturating_sub(c.first) as usize * 2;
            if c.samples.len() >= skip + 2 * 1024 {
                // The samples at the place that is heard have the pitch of that place.
                let middle = c.position + 512.0 / RATE;
                let off = (pitch(&c.samples[skip..skip + 2048]) - start) / 100.0 - middle;
                println!("{what}: ready after {:?}, {:.1} ms off", began.elapsed(), off * 1000.0);
                assert!(off.abs() < 0.015, "{what}: {off} s off");
                return c;
            }
            assert!(began.elapsed() < Duration::from_secs(4), "{what}: no samples");
            std::thread::sleep(Duration::from_millis(5));
        }
    };
    let a = check("start", 400.0);
    r.engine.seek(12.0).unwrap();
    r.until("jumped", |s| s.position > 12.1);
    let b = check("after a jump", 400.0);
    assert_eq!(a.reading, b.reading, "what was decoded already is used");
    // The shape of the song counts from the same start, and is known ahead.
    let o = tap.outline(b.reading, b.position).unwrap();
    assert!(o.from == 0.0 && o.until > b.position && o.loud.len() > 20, "{} to {}", o.from, o.until);
    assert!(tap.outline(999, 0.0).is_none());
    // One that joins in the middle starts there.
    let late = Tap::new(dirs(), dir.join("late"));
    let first = late.read(&r.engine.heard().unwrap(), 0, 0).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    let heard = r.engine.heard().unwrap();
    let c = late.read(&heard, first.reading, 0).unwrap();
    let off = (pitch(&c.samples[..2048]) - 400.0) / 100.0 - (c.first as f64 + 512.0) / RATE;
    println!("joined in the middle: {:.1} ms off", off * 1000.0);
    assert!(c.first as f64 > 11.0 * RATE && off.abs() < 0.015, "{off}");
    // What the page has already is not sent again.
    let heard = r.engine.heard().unwrap();
    let have = b.first + b.samples.len() as u64 / 2;
    assert_eq!(tap.read(&heard, b.reading, have).unwrap().first, have);
    // Unless it is from later in the song, as when the song starts again.
    let again = tap.read(&heard, b.reading, 20 * RATE as u64).unwrap();
    assert!(again.reading == b.reading && !again.samples.is_empty());
    // Close to the end the next song is opened, so it is there at once.
    r.engine.seek(18.5).unwrap();
    let end = Instant::now() + Duration::from_secs(5);
    while r.engine.status().index == Some(0) && Instant::now() < end {
        tap.read(&r.engine.heard().unwrap(), 0, 0).unwrap();
        std::thread::sleep(Duration::from_millis(50));
    }
    r.until("second song", |s| s.index == Some(1) && s.position > 0.05);
    let began = Instant::now();
    check("next song", 3000.0);
    assert!(began.elapsed() < Duration::from_millis(60), "the next song was not ready");
    tap.close();
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(std::fs::read_dir(&files).unwrap().count(), 0, "files were left");
}
