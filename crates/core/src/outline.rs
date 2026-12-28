//! The shape of a song, a little ahead of what is heard: how loud it is, where something is struck,
//! and where the music turns into something else. Photos change with it.
//!
//! For a turn it compares the seconds before a moment with those after it, so that works as well for
//! music that has no beat, and says nothing when nothing changes. The beat is found in `beat.rs`.

use serde::Serialize;

use crate::beat::{self, Known};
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
    /// The beat that was found last, counted from the first look.
    known: Known,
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
            known: Known::default(),
        }
    }
}

impl Listener {
    /// Takes in 16-bit samples, one channel, that follow the last ones.
    pub fn add(&mut self, samples: &[u8]) {
        self.rest.extend(samples.as_chunks::<2>().0.iter().map(|b| f32::from(i16::from_le_bytes(*b)) / 32768.0));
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

    /// What is known around and after `place` of a reading that began at `start`, in seconds of the song.
    pub fn outline(&mut self, reading: u32, start: f64, place: f64) -> Outline {
        let first = (((place - BACK - start) / STEP).max(0.0) as usize).min(self.bands.len()) / BLOCK;
        let (bands, loud, fresh) = (&self.bands[first * BLOCK..], &self.loud[first * BLOCK..], &self.fresh[first * BLOCK..]);
        let from = start + (first * BLOCK) as f64 * STEP;
        // A look is about its middle, and a stroke shows most when it has just come into the whole of it.
        let at = |look: f64| from + look * STEP + LATE;
        let began = (first * BLOCK) as f32;
        let mut known = Known { first: self.known.first - began, ..self.known };
        let beats = beat::beats(fresh, bands, (1.0 / STEP) as f32, &mut known);
        self.known = Known { first: known.first + began, ..known };
        let blocks = bands.len() / BLOCK;
        let block = |b: usize| b * BLOCK..(b + 1) * BLOCK;
        Outline {
            reading,
            from,
            until: from + blocks as f64 * BLOCK as f64 * STEP,
            step: BLOCK as f64 * STEP,
            loud: (0..blocks).map(|b| (mean(loud[block(b)].iter().map(|v| 10f32.powf(v / 10.0))).max(1e-7).log10() * 100.0).round() / 10.0).collect(),
            hits: hits(fresh).into_iter().map(|(i, v)| (at(i as f64), v)).collect(),
            beats: beats.into_iter().map(|b| (at(f64::from(b.look)), (b.strength * 100.0).round() / 100.0, b.first)).collect(),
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

    #[test]
    fn hits_are_where_something_is_struck() {
        let o = outline(&song(20.0, |_| true));
        let strong: Vec<f64> = o.hits.iter().filter(|h| h.1 > 0.6).map(|h| h.0).collect();
        assert!((36..=40).contains(&strong.len()), "{strong:?}");
        assert!(strong.iter().all(|t| ((t * 2.0).round() / 2.0 - t).abs() < 0.03), "{strong:?}");
    }
}
