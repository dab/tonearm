//! Where the beat of a song falls, and which beats begin a bar. What changes with music has to change there.
//!
//! A small model that was trained on thousands of songs listens to half a minute at a time: "Beat This!"
//! (Foscarin, Schlüter and Widmer, 2024). It runs on this computer, beside the music and never in its way,
//! and says nothing where there is no beat. Our part is to count the bars evenly.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use rten::{Model, NodeId, RunOptions, ThreadPool, ValueView};

/// Samples between two moments the model tells about, at 22050 in a second.
const HOP: usize = 441;
/// Moments in a second.
pub const RATE: f64 = 50.0;
/// The most it hears at once, and the empty moments it expects on both sides of that.
const MOST: usize = 1488;
const EDGE: usize = 6;
const TONES: usize = 128;
/// This many new moments are worth another look, and as many old ones help it to understand them.
const ENOUGH: usize = 400;
/// Two are plenty: half a minute takes about a second.
const THREADS: usize = 2;

struct Ear {
    tones: Model,
    beats: Model,
    pool: Arc<ThreadPool>,
}

/// One for all songs. It is made when it is needed first.
fn ear() -> Option<&'static Ear> {
    static EAR: OnceLock<Option<Ear>> = OnceLock::new();
    let load = |data| Model::load_static_slice(data).map_err(|e| eprintln!("The beat cannot be found: {e}")).ok();
    EAR.get_or_init(|| {
        Some(Ear {
            tones: load(include_bytes!("../models/mel.onnx"))?,
            beats: load(include_bytes!("../models/beats.onnx"))?,
            pool: Arc::new(ThreadPool::with_num_threads(THREADS)),
        })
    })
    .as_ref()
}

impl Ear {
    fn run<const N: usize>(&self, model: &Model, shape: &[usize], data: &[f32], out: [NodeId; N]) -> Option<[Vec<f32>; N]> {
        let input = ValueView::from_shape(shape, data).ok()?;
        let options = RunOptions::default().with_thread_pool(Some(self.pool.clone()));
        let found = model.run_n(vec![(*model.input_ids().first()?, input.into())], out, Some(options)).ok()?;
        let mut found = found.map(|v| v.into_tensor::<f32>().map(|t| t.into_data()));
        found.iter().all(Option::is_some).then(|| std::array::from_fn(|i| found[i].take().unwrap_or_default()))
    }

    /// For each moment how much it sounds like a beat, and like the first of a bar; more than 0 is a yes.
    fn hear(&self, samples: &[f32]) -> Option<[Vec<f32>; 2]> {
        let [tones] = self.run(&self.tones, &[1, samples.len()], samples, [*self.tones.output_ids().first()?])?;
        let mut around = vec![0.0; EDGE * TONES];
        around.extend(tones);
        around.resize(around.len() + EDGE * TONES, 0.0);
        let names = [self.beats.node_id("beat").ok()?, self.beats.node_id("downbeat").ok()?];
        let found = self.run(&self.beats, &[1, around.len() / TONES, TONES], &around, names)?;
        Some(found.map(|v| v[EDGE..v.len() - EDGE].to_vec()))
    }
}

/// What the model said about a song so far.
#[derive(Default)]
struct Said {
    beat: Vec<f32>,
    first: Vec<f32>,
    /// How far from the edge of what it heard each moment was. In the middle it knows better.
    sure: Vec<usize>,
}

/// Listens to a song as it comes in, in a thread of its own.
#[derive(Default)]
pub struct Beats {
    /// Samples that may still be needed, and how many came before them.
    kept: Vec<f32>,
    gone: usize,
    /// Moments that have been listened to, and how many there were at the last call.
    done: usize,
    before: usize,
    busy: Arc<AtomicBool>,
    said: Arc<Mutex<Said>>,
}

#[derive(Debug, Clone, Copy)]
pub struct Beat {
    /// Seconds from the first sample.
    pub at: f64,
    /// How sure it is that a bar begins; more than 0 is a yes.
    sure: f32,
    /// It begins a bar.
    pub first: bool,
}

impl Beats {
    pub fn add(&mut self, samples: impl Iterator<Item = f32>) {
        self.kept.extend(samples);
    }

    /// Listens to what is new, if that is enough or if no more is coming for now.
    pub fn listen(&mut self) {
        let have = (self.gone + self.kept.len()) / HOP;
        let waiting = have == self.before;
        self.before = have;
        let new = have - self.done.min(have);
        if self.busy.load(Ordering::Acquire) || new < if waiting { 25 } else { ENOUGH } {
            return;
        }
        let from = self.done.saturating_sub(ENOUGH).max(self.gone / HOP).max(have.min(self.done + MOST - ENOUGH).saturating_sub(MOST));
        let to = have.min(from + MOST);
        self.done = to;
        let samples = self.kept[from * HOP - self.gone..to * HOP - self.gone].to_vec();
        // The next look goes back this far at most.
        let old = to.saturating_sub(MOST) * HOP;
        self.kept.drain(..old.saturating_sub(self.gone));
        self.gone = self.gone.max(old);
        self.busy.store(true, Ordering::Release);
        let (busy, said) = (self.busy.clone(), self.said.clone());
        std::thread::spawn(move || {
            if let Some([beat, first]) = ear().and_then(|e| e.hear(&samples)) {
                let mut s = said.lock().unwrap_or_else(|e| e.into_inner());
                if s.beat.len() < to {
                    s.beat.resize(to, -9.0);
                    s.first.resize(to, -9.0);
                    s.sure.resize(to, 0);
                }
                for i in 0..beat.len().min(to - from) {
                    // Before the song there is nothing, so its beginning is no edge.
                    let sure = (to - from - i).min(if from > 0 { i } else { MOST });
                    if sure > s.sure[from + i] {
                        (s.beat[from + i], s.first[from + i], s.sure[from + i]) = (beat[i], first[i], sure);
                    }
                }
            }
            busy.store(false, Ordering::Release);
        });
    }

    /// Waits until everything that came in has been listened to.
    pub fn settle(&mut self) {
        loop {
            while self.busy.load(Ordering::Acquire) {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            let done = self.done;
            self.listen();
            self.listen();
            if self.done == done {
                return;
            }
        }
    }

    /// The beats between two places, in seconds.
    pub fn between(&self, from: f64, to: f64) -> Vec<Beat> {
        let s = self.said.lock().unwrap_or_else(|e| e.into_inner());
        let place = |t: f64| ((t.max(0.0) * RATE) as usize).min(s.beat.len());
        let mut beats: Vec<Beat> = Vec::new();
        for i in place(from)..place(to) {
            let near = i.saturating_sub(3)..(i + 4).min(s.beat.len());
            if s.beat[i] <= 0.0 || s.beat[near.clone()].iter().any(|v| *v > s.beat[i]) || beats.last().is_some_and(|b| i as f64 / RATE - b.at < 0.1) {
                continue;
            }
            let sure = s.first[near].iter().fold(f32::MIN, |a, b| a.max(*b)).clamp(-5.0, 5.0);
            beats.push(Beat { at: (i as f64 + peak(&s.beat, i)) / RATE, sure, first: false });
        }
        // A beat goes on. What stands alone, such as the first sound of a song, is none.
        let all: Vec<f64> = beats.iter().map(|b| b.at).collect();
        beats.retain(|b| all.iter().filter(|a| (*a - b.at).abs() < 3.0).count() > 3);
        bars(&mut beats);
        beats
    }
}

/// How far beside `i` the peak lies, going by its neighbours.
pub fn peak(x: &[f32], i: usize) -> f64 {
    let (Some(a), Some(c)) = (i.checked_sub(1).map(|k| x[k]), x.get(i + 1)) else { return 0.0 };
    let bend = a - 2.0 * x[i] + c;
    if bend < -1e-6 { f64::from((0.5 * (a - c) / bend).clamp(-0.5, 0.5)) } else { 0.0 }
}

/// Counts the bars: as the model heard them, but all of them as long as each other, unless it is very sure of something else.
fn bars(beats: &mut [Beat]) {
    /// What a bar of another length costs.
    const ODD: f32 = 6.0;
    /// Other bars than those of four beats are rarer, so they have to be clearer.
    const FOUR: f32 = 1.05;
    let mut gaps: Vec<f64> = beats.windows(2).map(|b| b[1].at - b[0].at).collect();
    if gaps.is_empty() {
        return;
    }
    let mut best: (f32, Vec<usize>) = (0.0, Vec::new());
    gaps.sort_by(f64::total_cmp);
    let usual = gaps[gaps.len() / 2];
    // A beat that was not heard counts as well.
    let mut count = vec![0usize; beats.len()];
    for i in 1..beats.len() {
        let gap = beats[i].at - beats[i - 1].at;
        count[i] = count[i - 1] + ((gap / usual).round() as usize).max(1);
    }
    for length in 3..=7 {
        let weight = if length == 4 { FOUR } else { 1.0 };
        let (mut value, mut from) = (vec![0f32; beats.len()], vec![usize::MAX; beats.len()]);
        for i in 0..beats.len() {
            let mut top = if count[i] < length { 0.0 } else { -ODD };
            for j in (0..i).rev() {
                let bar = count[i] - count[j];
                if bar > 2 * length + 1 {
                    break;
                }
                let v = value[j] - if bar == length { 0.0 } else { ODD };
                if v > top {
                    (top, from[i]) = (v, j);
                }
            }
            value[i] = top + beats[i].sure;
        }
        let Some(mut i) = (0..beats.len()).max_by(|a, b| value[*a].total_cmp(&value[*b])) else { return };
        if value[i] * weight > best.0 {
            best.0 = value[i] * weight;
            best.1 = vec![i];
            // Bars go on after the last one it was sure of.
            let mut last = i;
            for k in i + 1..beats.len() {
                if count[k] - count[last] == length {
                    last = k;
                    best.1.push(k);
                }
            }
            while from[i] != usize::MAX {
                i = from[i];
                best.1.push(i);
            }
        }
    }
    for i in best.1 {
        beats[i].first = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count(sure: impl Fn(usize) -> f32, n: usize) -> Vec<usize> {
        let mut beats: Vec<Beat> = (0..n).map(|i| Beat { at: i as f64 * 0.5, sure: sure(i), first: false }).collect();
        bars(&mut beats);
        (0..n).filter(|i| beats[*i].first).collect()
    }

    #[test]
    fn bars_are_counted_evenly() {
        let fours: Vec<usize> = (1..40).step_by(4).collect();
        assert_eq!(count(|i| if i % 4 == 1 { 3.0 } else { -3.0 }, 40), fours);
        // One is not heard, and another beat sounds like one.
        assert_eq!(count(|i| if i == 14 { 2.0 } else if i % 4 == 1 && i != 21 { 3.0 } else { -3.0 }, 40), fours);
        for length in [3, 6] {
            assert_eq!(count(|i| if i % length == 0 { 3.0 } else { -3.0 }, 40), (0..40).step_by(length).collect::<Vec<_>>());
        }
        // Half a bar is put in, and from there on it is counted anew.
        assert_eq!(count(|i| if (i < 20 && i % 4 == 0) || (i >= 20 && i % 4 == 2) { 4.0 } else { -4.0 }, 40), vec![0, 4, 8, 12, 16, 22, 26, 30, 34, 38]);
        assert_eq!(count(|_| -3.0, 40), Vec::<usize>::new());
    }
}
