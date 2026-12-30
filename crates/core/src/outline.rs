//! The shape of a song, a little ahead of what is heard: how loud it is, where something is struck,
//! and where the music turns into something else. Photos change with it.
//!
//! For a turn it compares the seconds before a moment with those after it, so that works as well for
//! music that has no beat, and says nothing when nothing changes. The beat is found in `beat.rs`.

use serde::Serialize;

use crate::beat::{self, Beats};
use crate::tap::RATE;

/// Samples between two looks at the sound, and how many are looked at.
const HOP: usize = 256;
const SIZE: usize = 1024;
const BANDS: usize = 16;
/// The sound is compared with what it was this many looks before, so that a stroke counts whole wherever it falls.
const BEFORE: usize = 4;
/// Looks that make a block of about a quarter of a second.
const BLOCK: usize = 22;
/// Blocks that are compared on each side of a moment: about six seconds.
const SIDE: usize = 24;
/// Near the edges of what is known this many have to do.
const LEAST: usize = 10;
/// How different the two sides must be, next to how much each of them changes by itself.
const CLEAR: f32 = 1.15;
/// Blocks between two turns, at least: about eight seconds.
const APART: usize = 32;
/// Seconds before the place that is heard that still count. An hour of music would be too much to look through.
const BACK: f64 = 20.0;
/// Bars are counted from further back, so that the count stays the same.
const LONG: f64 = 80.0;
/// Quieter than this is silence, in decibels below full scale.
const FLOOR: f32 = -70.0;

/// Seconds between two looks.
const STEP: f64 = HOP as f64 / RATE;
/// From the beginning of a look to its middle, where the stroke lies that shows most in it.
const LATE: f64 = SIZE as f64 / 2.0 / RATE;

#[derive(Debug, Clone, Default, Serialize)]
pub struct Outline {
    /// The same number as with the samples; places in the song count only for that reading.
    pub reading: u32,
    /// What is known, in seconds of the song.
    pub from: f64,
    pub until: f64,
    /// Decibels below full scale, `step` seconds apart, from `from` on.
    pub step: f64,
    pub loud: Vec<f32>,
    /// Where something is struck, and how hard: 1 is the hardest around there.
    pub hits: Vec<(f64, f32)>,
    /// The beats: where, how hard they are struck, and whether a bar begins. None where there is no steady beat.
    pub beats: Vec<(f64, f32, bool)>,
    pub bars: Vec<Bar>,
    pub turns: Vec<Turn>,
}

/// Here the music becomes something else.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct Turn {
    pub at: f64,
    /// Decibels it becomes louder, or quieter.
    pub lift: f32,
    /// How clear the difference is; 1 is just enough.
    pub clear: f32,
}

/// Here a bar begins.
#[derive(Debug, Clone, Copy, Default, Serialize)]
pub struct Bar {
    pub at: f64,
    /// How clearly something new begins with it, such as a chorus: 0 to 1.
    pub new: f32,
    /// How likely four bars begin here, 0 to 1. Music comes in fours, and new parts tell where those begin.
    pub four: f32,
    /// The same for the middle of four.
    pub two: f32,
}

/// Collects a song as it is decoded.
pub struct Listener {
    window: Vec<f32>,
    turns: Vec<(f32, f32)>,
    swap: Vec<usize>,
    /// Samples not looked at yet.
    rest: Vec<f32>,
    bands: Vec<[f32; BANDS]>,
    loud: Vec<f32>,
    /// How much began at each look.
    fresh: Vec<f32>,
    beats: Beats,
}

impl Default for Listener {
    fn default() -> Self {
        let bits = SIZE.trailing_zeros();
        let turn = |i: usize, n: usize| std::f32::consts::TAU * i as f32 / n as f32;
        Listener {
            window: (0..SIZE).map(|i| 0.5 - 0.5 * turn(i, SIZE).cos()).collect(),
            turns: (0..SIZE / 2).map(|i| (turn(i, SIZE).cos(), -turn(i, SIZE).sin())).collect(),
            swap: (0..SIZE).map(|i| i.reverse_bits() >> (usize::BITS - bits)).collect(),
            rest: Vec::new(),
            bands: Vec::new(),
            loud: Vec::new(),
            fresh: Vec::new(),
            beats: Beats::default(),
        }
    }
}

impl Listener {
    /// Takes in 16-bit samples, one channel, that follow the last ones.
    pub fn add(&mut self, samples: &[u8]) {
        let new = samples.as_chunks::<2>().0.iter().map(|b| f32::from(i16::from_le_bytes(*b)) / 32768.0);
        self.beats.add(new.clone());
        self.beats.listen();
        self.rest.extend(new);
        let mut at = 0;
        while at + SIZE <= self.rest.len() {
            let (bands, loud) = self.look(&self.rest[at..at + SIZE]);
            // The louder a band already is, the less a small rise counts: that is how decibels work.
            let before = self.bands.len().checked_sub(BEFORE).map(|i| self.bands[i]);
            self.fresh.push(before.map_or(0.0, |b| bands.iter().zip(&b).map(|(now, then)| (now - then.max(-60.0)).max(0.0)).sum::<f32>() / BANDS as f32));
            self.bands.push(bands);
            self.loud.push(loud);
            at += HOP;
        }
        self.rest.drain(..at);
    }

    /// The sound of one moment: how strong each band is and all of it together, in decibels.
    fn look(&self, x: &[f32]) -> ([f32; BANDS], f32) {
        let power = x.iter().map(|v| v * v).sum::<f32>() / SIZE as f32;
        let (mut re, mut im) = (vec![0f32; SIZE], vec![0f32; SIZE]);
        for i in 0..SIZE {
            re[self.swap[i]] = x[i] * self.window[i];
        }
        let mut half = 1;
        while half < SIZE {
            for start in (0..SIZE).step_by(half * 2) {
                for k in 0..half {
                    let (c, s) = self.turns[k * (SIZE / 2 / half)];
                    let (a, b) = (start + k, start + k + half);
                    let (r, i) = (re[b] * c - im[b] * s, re[b] * s + im[b] * c);
                    (re[b], im[b]) = (re[a] - r, im[a] - i);
                    (re[a], im[a]) = (re[a] + r, im[a] + i);
                }
            }
            half *= 2;
        }
        let mut bands = [FLOOR; BANDS];
        for (b, out) in bands.iter_mut().enumerate() {
            // Evenly spaced to the ear, from 40 Hz to 10 kHz.
            let edge = |i: usize| (40.0 * 250f64.powf(i as f64 / BANDS as f64) * SIZE as f64 / RATE) as usize;
            let (low, high) = (edge(b).max(1), edge(b + 1).max(edge(b).max(1) + 1));
            let sum: f32 = (low..high.min(SIZE / 2)).map(|i| re[i] * re[i] + im[i] * im[i]).sum();
            *out = (10.0 * (sum / (SIZE * SIZE) as f32 * 8.0).max(1e-10).log10()).max(FLOOR);
        }
        (bands, (10.0 * power.max(1e-10).log10()).max(FLOOR))
    }

    /// Waits until the beat of all that came in is known. For tests and tools; playing never waits for it.
    pub fn settle(&mut self) {
        self.beats.settle();
    }

    /// The beats, each with how hard it is struck and whether a bar begins, and the bars.
    fn bars(&self, start: f64, place: f64) -> (Vec<(f64, f32, bool)>, Vec<Bar>) {
        let look = |at: f64| ((at - LATE) / STEP).round().max(0.0) as usize;
        let mut beats = self.beats.between(place - start - LONG, self.bands.len() as f64 * STEP);
        let mut struck = Vec::with_capacity(beats.len());
        for b in &mut beats {
            // The model tells it to a fiftieth of a second. Where something is struck right there, that is the exact place.
            let i = look(b.at).min(self.fresh.len().saturating_sub(1));
            let around = &self.fresh[i.saturating_sub(344)..(i + 345).min(self.fresh.len())]; // four seconds
            let hard = around.iter().fold(0.1f32, |a, v| a.max(*v));
            let near = i.saturating_sub(3)..(i + 4).min(self.fresh.len());
            let top = near.max_by(|a, b| self.fresh[*a].total_cmp(&self.fresh[*b])).unwrap_or(i);
            let strength = if self.fresh[top] > 0.25 * hard && self.fresh[top] > 1.5 { self.fresh[top] / hard } else { 0.0 };
            if strength > 0.0 {
                b.at = (top as f64 + beat::peak(&self.fresh, top)) * STEP + LATE;
            }
            struck.push((start + b.at, (strength * 100.0).round() / 100.0, b.first));
        }
        let firsts: Vec<f64> = beats.iter().filter(|b| b.first).map(|b| b.at).collect();
        let mut bars = parts(&self.bands, &self.fresh, &firsts, look);
        fours(&mut bars, place - start);
        bars.iter_mut().for_each(|b| b.at += start);
        (struck, bars)
    }

    /// What is known around and after `place` of a reading that began at `start`, in seconds of the song.
    pub fn outline(&mut self, reading: u32, start: f64, place: f64) -> Outline {
        let first = (((place - BACK - start) / STEP).max(0.0) as usize).min(self.bands.len()) / BLOCK;
        let (bands, loud, fresh) = (&self.bands[first * BLOCK..], &self.loud[first * BLOCK..], &self.fresh[first * BLOCK..]);
        let from = start + (first * BLOCK) as f64 * STEP;
        // A look is about its middle, and a stroke shows most when it has just come into the whole of it.
        let at = |look: f64| from + look * STEP + LATE;
        let (beats, bars) = self.bars(start, place);
        let blocks = bands.len() / BLOCK;
        let block = |b: usize| b * BLOCK..(b + 1) * BLOCK;
        Outline {
            reading,
            from,
            until: from + blocks as f64 * BLOCK as f64 * STEP,
            step: BLOCK as f64 * STEP,
            loud: (0..blocks).map(|b| (mean(loud[block(b)].iter().map(|v| 10f32.powf(v / 10.0))).max(1e-7).log10() * 100.0).round() / 10.0).collect(),
            hits: hits(fresh).into_iter().map(|(i, v)| (at(i as f64), v)).collect(),
            beats: beats.into_iter().filter(|b| b.0 >= from).collect(),
            bars: bars.into_iter().filter(|b| b.at >= from).collect(),
            turns: turns(bands, loud, fresh).into_iter().map(|(look, lift, clear)| Turn { at: at(look as f64), lift, clear }).collect(),
        }
    }
}

fn hits(fresh: &[f32]) -> Vec<(usize, f32)> {
    const NEAR: usize = 8; // a tenth of a second
    const AROUND: usize = 172; // two seconds
    (0..fresh.len())
        .filter_map(|i| {
            let v = fresh[i];
            let near = &fresh[i.saturating_sub(NEAR)..(i + NEAR + 1).min(fresh.len())];
            if v < 2.0 || near.iter().any(|n| *n > v) {
                return None;
            }
            let around = &fresh[i.saturating_sub(AROUND)..(i + AROUND + 1).min(fresh.len())];
            let strength = v / around.iter().fold(0f32, |a, b| a.max(*b));
            (strength > 0.3 && v > 2.0 * mean(around.iter().copied())).then_some((i, (strength * 100.0).round() / 100.0))
        })
        .collect()
}

/// Looks at which the music turns, how much louder it gets, and how clearly.
fn turns(bands: &[[f32; BANDS]], loud: &[f32], fresh: &[f32]) -> Vec<(usize, f32, f32)> {
    let blocks = bands.len() / BLOCK;
    let sound: Vec<[f32; BANDS]> = (0..blocks)
        .map(|b| std::array::from_fn(|i| mean(bands[b * BLOCK..(b + 1) * BLOCK].iter().map(|v| v[i]))))
        .collect();
    let differs: Vec<f32> = (0..blocks)
        .map(|b| {
            let (left, right) = (&sound[b.saturating_sub(SIDE)..b], &sound[b..(b + SIDE).min(blocks)]);
            if left.len() < LEAST || right.len() < LEAST {
                return 0.0;
            }
            let (mut apart, mut own) = (0f32, 0f32);
            for i in 0..BANDS {
                let (l, r) = (mean(left.iter().map(|v| v[i])), mean(right.iter().map(|v| v[i])));
                apart += (l - r).powi(2);
                own += (mean(left.iter().map(|v| (v[i] - l).powi(2))) + mean(right.iter().map(|v| (v[i] - r).powi(2)))) / 2.0;
            }
            // Three decibels are added, so that a hardly noticeable change of a steady sound is none.
            (apart / BANDS as f32).sqrt() / ((own / BANDS as f32).sqrt() + 3.0)
        })
        .collect();
    // The clearest come first, and keep the others away.
    let mut order: Vec<usize> = (0..blocks).filter(|b| differs[*b] >= CLEAR).collect();
    order.sort_by(|a, b| differs[*b].total_cmp(&differs[*a]));
    let mut found: Vec<usize> = Vec::new();
    for b in order {
        if found.iter().all(|f| f.abs_diff(b) >= APART) {
            found.push(b);
        }
    }
    found.sort_unstable();
    found
        .into_iter()
        .map(|b| {
            let level = |r: std::ops::Range<usize>| 10.0 * mean(loud[r].iter().map(|v| 10f32.powf(v / 10.0))).max(1e-7).log10();
            let (from, to) = (b.saturating_sub(SIDE) * BLOCK, (b + SIDE).min(blocks) * BLOCK);
            // The exact place is the hardest hit nearby; where nothing is struck, the middle will do.
            let middle = b * BLOCK;
            let near = middle.saturating_sub(2 * BLOCK)..(middle + 2 * BLOCK).min(fresh.len());
            let hit = near.max_by(|a, b| fresh[*a].total_cmp(&fresh[*b])).filter(|i| fresh[*i] >= 2.0).unwrap_or(middle);
            (hit, level(hit..to) - level(from..hit), differs[b] / CLEAR)
        })
        .collect()
}

/// For each bar how clearly something new begins there. It compares the four bars before with the four that follow,
/// bar by bar: what a beat and a tune do all the time is the same in each of them, and does not count.
fn parts(bands: &[[f32; BANDS]], fresh: &[f32], firsts: &[f64], look: impl Fn(f64) -> usize) -> Vec<Bar> {
    const SIDE: usize = 4;
    /// The end of a bar is left out: drummers announce there what comes.
    const FILL: f64 = 0.25;
    /// How different the sides must be, next to how much the bars of each differ.
    const CLEAR: f32 = 0.55;
    type Sound = [f32; BANDS + 1];
    // The sound of each bar: how strong each band is, and how much is struck.
    let sound: Vec<Option<Sound>> = firsts
        .windows(2)
        .map(|w| {
            let part = (look(w[0]) + 2).min(bands.len())..(look(w[1] - FILL * (w[1] - w[0]))).min(bands.len());
            (part.len() > 8).then(|| std::array::from_fn(|i| if i < BANDS { mean(bands[part.clone()].iter().map(|b| b[i])) } else { 3.0 * mean(fresh[part.clone()].iter().copied()) }))
        })
        .collect();
    let far = |a: &Sound, b: &Sound| (mean(a.iter().zip(b).map(|(a, b)| (a - b).powi(2)))).sqrt();
    let differs: Vec<(f32, f32)> = (0..firsts.len())
        .map(|i| {
            let left: Vec<&Sound> = sound[i.saturating_sub(SIDE)..i.min(sound.len())].iter().flatten().collect();
            let right: Vec<&Sound> = sound[i.min(sound.len())..(i + SIDE).min(sound.len())].iter().flatten().collect();
            if left.len() < 2 || right.len() < 3 {
                return (0.0, 0.0);
            }
            let middle = |side: &[&Sound]| -> Sound { std::array::from_fn(|k| mean(side.iter().map(|s| s[k]))) };
            let (l, r) = (middle(&left), middle(&right));
            let own = |side: &[&Sound], m: &Sound| mean(side.iter().map(|s| far(s, m).powi(2)));
            let clear = far(&l, &r) / (((own(&left, &l) + own(&right, &r)) / 2.0).sqrt() + 1.0);
            // The exact bar is the one that differs most from the bar before.
            let step = far(left[left.len() - 1], right[0]);
            (clear, clear.min(2.0) * (1.0 + 0.5 * step.min(4.0)) + 0.01 * step)
        })
        .collect();
    let around = |i: usize, n: usize| i.saturating_sub(n)..(i + n + 1).min(firsts.len());
    (0..firsts.len())
        .map(|i| {
            let most = differs[around(i, 1)].iter().fold(0f32, |a, d| a.max(d.0));
            let first = differs[i].1 > 0.0 && around(i, 3).all(|k| differs[k].1 <= differs[i].1);
            Bar { at: firsts[i], new: if first && most > CLEAR { ((most - 0.35) / 1.2).min(1.0) } else { 0.0 }, ..Bar::default() }
        })
        .collect()
}

/// Finds where groups of four bars begin: so that new parts begin with one. What is long ago counts less.
fn fours(bars: &mut [Bar], place: f64) {
    let mut votes = [0f32; 4];
    for (i, b) in bars.iter().enumerate() {
        votes[i % 4] += b.new.powi(2) * 0.5f32.powf(((place - b.at).max(0.0) / 40.0) as f32);
    }
    let all = votes.iter().sum::<f32>() + 0.15;
    for (i, b) in bars.iter_mut().enumerate() {
        (b.four, b.two) = (votes[i % 4] / all, votes[(i + 2) % 4] / all);
    }
}

fn mean(values: impl Iterator<Item = f32>) -> f32 {
    let (sum, count) = values.fold((0f32, 0f32), |(s, n), v| (s + v, n + 1.0));
    if count > 0.0 { sum / count } else { 0.0 }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A chord with a stroke twice a second. `full` adds high notes and makes it louder.
    fn song(seconds: f64, full: impl Fn(f64) -> bool) -> Vec<u8> {
        (0..(seconds * RATE) as usize)
            .flat_map(|i| {
                let t = i as f64 / RATE;
                let tone = |f: f64| (t * f * std::f64::consts::TAU).sin();
                let stroke = (-(t % 0.5) * 9.0).exp();
                let calm = 0.05 * (tone(110.0) + tone(220.0) + tone(277.0)) * (0.4 + stroke);
                let more = if full(t) { 0.12 * (tone(55.0) + tone(1760.0) + tone(3520.0) + tone(5274.0)) * (0.4 + stroke) } else { 0.0 };
                (((calm + more) * 32000.0) as i16).to_le_bytes()
            })
            .collect()
    }

    fn outline(samples: &[u8]) -> Outline {
        let mut l = Listener::default();
        samples.chunks(5000).for_each(|c| l.add(c)); // it comes in pieces of any size
        l.outline(1, 10.0, 0.0)
    }

    #[test]
    fn only_what_is_near_is_looked_through() {
        let mut l = Listener::default();
        l.add(&song(90.0, |t| t >= 60.0));
        let (all, near) = (l.outline(1, 0.0, 0.0), l.outline(1, 0.0, 55.0));
        assert!(near.from > 34.0 && near.from <= 35.0 && near.loud.len() < all.loud.len(), "{}", near.from);
        assert!(all.turns.len() == 1 && near.turns.len() == 1 && (all.turns[0].at - near.turns[0].at).abs() < 0.001, "{:?} {:?}", all.turns, near.turns);
        assert!(l.outline(1, 0.0, 500.0).turns.is_empty());
    }

    #[test]
    fn a_song_that_opens_up_turns_there() {
        let o = outline(&song(50.0, |t| (20.0..35.0).contains(&t)));
        assert_eq!(o.turns.len(), 2, "{:?}", o.turns);
        assert!((o.turns[0].at - 30.0).abs() < 0.06 && o.turns[0].lift > 6.0, "{:?}", o.turns);
        assert!((o.turns[1].at - 45.0).abs() < 0.6 && o.turns[1].lift < -6.0, "{:?}", o.turns);
        assert!(o.from == 10.0 && (o.until - 60.0).abs() < 0.5, "{} {}", o.from, o.until);
    }

    #[test]
    fn a_song_that_goes_along_does_not_turn() {
        assert!(outline(&song(40.0, |_| true)).turns.is_empty());
        assert!(outline(&vec![0; 60 * RATE as usize]).turns.is_empty(), "silence");
    }

    /// A small band at `pace` beats a minute, that begins after `late` seconds: kick, snare, hat, bass and a chord for each bar.
    /// From the bars in `full` on it plays with all it has, or again only half of it.
    fn band(seconds: f64, pace: f64, late: f64, beats: usize, full: &[usize]) -> Vec<u8> {
        let mut noise = 7u32;
        (0..(seconds * RATE) as usize)
            .flat_map(|i| {
                noise = noise.wrapping_mul(1664525).wrapping_add(1013904223);
                let t = i as f64 / RATE - late;
                let hiss = f64::from(noise >> 16) / 32768.0 - 1.0;
                let mut v = 0.0;
                if t >= 0.0 {
                    let (beat, bar) = ((t * pace / 60.0) as usize, (t * pace / 60.0) as usize / beats);
                    let (since, half) = (t % (60.0 / pace), t % (30.0 / pace));
                    let tone = |f: f64| (t * f * std::f64::consts::TAU).sin();
                    let all = full.iter().filter(|b| bar >= **b).count() % 2 == 1;
                    let root = [55.0, 73.4, 65.4, 49.0][bar % 4];
                    if beat % beats == 0 { v += 0.4 * (since * 60.0 * std::f64::consts::TAU).sin() * (-since * 9.0).exp(); } else if beat % 2 == 1 { v += 0.2 * hiss * (-since * 16.0).exp(); }
                    v += 0.1 * tone(root) + 0.03 * (tone(root * 4.0) + tone(root * 5.0) + tone(root * 6.0)) + 0.04 * hiss * (-half * 45.0).exp();
                    if all { v += 0.05 * (tone(root * 8.0) + tone(root * 12.0) + tone(root * 20.0)) + 0.05 * hiss; }
                }
                ((v * 30000.0) as i16).to_le_bytes()
            })
            .collect()
    }

    fn heard(samples: &[u8]) -> Outline {
        let mut l = Listener::default();
        samples.chunks(44100).for_each(|c| l.add(c));
        l.settle();
        l.outline(1, 10.0, 10.0)
    }

    #[test]
    fn bars_begin_where_they_are_played() {
        for (pace, late, beats) in [(92.0, 0.6, 4), (126.0, 1.1, 4), (150.0, 0.3, 4)] {
            let o = heard(&band(40.0, pace, late, beats, &[]));
            let bar = 60.0 / pace * beats as f64;
            assert!(o.bars.len() as f64 > 34.0 / bar, "{pace}: {}", o.bars.len());
            for b in &o.bars {
                let n = (b.at - 10.0 - late) / bar;
                assert!((n - n.round()).abs() * bar < 0.03, "{pace}: {} is not where a bar begins", b.at);
            }
            assert!(o.beats.len() as f64 > 36.0 * pace / 60.0 && o.beats.iter().filter(|b| b.2).count() == o.bars.len());
        }
    }

    #[test]
    fn a_new_part_is_heard_and_the_fours_are_counted_from_it() {
        // Bar 9 is where it opens up, so the fours begin with bars 1, 5, 9.
        let o = heard(&band(40.0, 120.0, 0.5, 4, &[9]));
        let bar = |b: &Bar| ((b.at - 10.5) / 2.0).round() as i64;
        let new: Vec<i64> = o.bars.iter().filter(|b| b.new > 0.0).map(bar).collect();
        assert_eq!(new, vec![9], "{:?}", o.bars);
        for b in &o.bars {
            assert!((b.four > 0.5) == (bar(b) % 4 == 1) && (b.two > 0.5) == (bar(b) % 4 == 3), "{b:?}");
        }
    }

    #[test]
    fn without_a_beat_there_are_no_bars() {
        let o = heard(&vec![0; 30 * RATE as usize]);
        assert!(o.bars.is_empty() && o.beats.is_empty());
        // A tone that swells and sinks.
        let swell: Vec<u8> = (0..(30.0 * RATE) as usize).flat_map(|i| { let t = i as f64 / RATE; (((t * 220.0 * std::f64::consts::TAU).sin() * (0.3 + 0.2 * (t * 0.4).sin()) * 20000.0) as i16).to_le_bytes() }).collect();
        // However large the pieces are in which it comes to the model.
        for seconds in [8, 19, 30] {
            let mut l = Listener::default();
            swell.chunks(seconds * 2 * RATE as usize).for_each(|c| { l.add(c); l.settle(); });
            let o = l.outline(1, 10.0, 10.0);
            assert!(o.bars.is_empty() && o.beats.is_empty(), "{seconds}: {:?}", o.beats);
        }
    }

    #[test]
    fn hits_are_where_something_is_struck() {
        let o = outline(&song(20.0, |_| true));
        let strong: Vec<f64> = o.hits.iter().filter(|h| h.1 > 0.6).map(|h| h.0).collect();
        assert!((36..=40).contains(&strong.len()), "{strong:?}");
        assert!(strong.iter().all(|t| ((t * 2.0).round() / 2.0 - t).abs() < 0.03), "{strong:?}");
    }
}
