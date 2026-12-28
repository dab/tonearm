//! Where the beat of a song falls, and which beats begin a bar. What moves with music has to move there.
//!
//! First the time between beats is found: the distance at which strokes come again. Then the row of beats
//! that is as even as possible and still meets as many strokes as it can (dynamic programming, after Ellis,
//! 2007). Music without a steady beat gets none, and then single hits have to do.

/// What an earlier look found. Nothing jumps to another beat without a reason.
#[derive(Debug, Clone, Copy, Default)]
pub struct Known {
    /// Looks between two beats.
    pub period: f32,
    /// A look at which a bar began.
    pub first: f32,
}

#[derive(Debug, Clone, Copy)]
pub struct Beat {
    /// The look it falls on, and parts of one.
    pub look: f32,
    /// How hard it is struck, next to the hardest around there; 0 when nothing is.
    pub strength: f32,
    /// It begins a bar.
    pub first: bool,
}

/// How much stronger strokes have to come again after one beat than by accident.
const STEADY: f32 = 0.17;
/// Beats in a bar. Three are rarer, and two of them look like nothing wrong.
const BAR: usize = 4;

/// `fresh` tells how much began at each look, `bands` how the music sounds there; `rate` is looks in a second.
pub fn beats<const N: usize>(fresh: &[f32], bands: &[[f32; N]], rate: f32, known: &mut Known) -> Vec<Beat> {
    let strokes = strokes(fresh, rate);
    let n = strokes.len();
    if (n as f32) < 6.0 * rate {
        return Vec::new();
    }
    let Some(period) = period(&strokes, rate, known.period) else { return Vec::new() };
    let row = row(&strokes, period);
    let steady = steady(&strokes, period, rate);
    let hard = hardest(fresh, (4.0 * rate) as usize);
    let mut beats: Vec<Beat> = row
        .iter()
        .filter(|i| steady[**i] >= STEADY)
        .map(|&i| {
            // The row may be a little beside the stroke that is meant.
            let near = i.saturating_sub(3)..(i + 4).min(n);
            let top = near.max_by(|a, b| fresh[*a].total_cmp(&fresh[*b])).unwrap_or(i);
            let struck = fresh[top] > 0.25 * hard[i] && fresh[top] > 1.5;
            Beat { look: if struck { peak(fresh, top) } else { i as f32 }, strength: if struck { (fresh[top] / hard[i]).min(1.0) } else { 0.0 }, first: false }
        })
        .collect();
    bars(&mut beats, bands, period, known.first);
    if let Some(b) = beats.iter().rfind(|b| b.first) {
        *known = Known { period, first: b.look };
    }
    beats
}

/// The strokes alone: what stands out from the second and a half around it, as strong in quiet parts as in loud ones.
fn strokes(fresh: &[f32], rate: f32) -> Vec<f32> {
    let (near, far) = (mean_around(fresh, (0.75 * rate) as usize), (3.0 * rate) as usize);
    let above: Vec<f32> = fresh.iter().zip(&near).map(|(v, m)| (v - m).max(0.0)).collect();
    let power = mean_around(&above.iter().map(|v| v * v).collect::<Vec<_>>(), far);
    above.iter().zip(&power).map(|(v, p)| (v / (p.sqrt() + 0.3)).min(4.0)).collect()
}

/// The mean of the values at most `side` away from each.
fn mean_around(values: &[f32], side: usize) -> Vec<f32> {
    let mut sums = vec![0f64; values.len() + 1];
    for (i, v) in values.iter().enumerate() {
        sums[i + 1] = sums[i] + f64::from(*v);
    }
    (0..values.len())
        .map(|i| {
            let (from, to) = (i.saturating_sub(side), (i + side + 1).min(values.len()));
            ((sums[to] - sums[from]) / (to - from) as f64) as f32
        })
        .collect()
}

/// How alike the strokes are to themselves `lag` looks later; 1 is the same.
fn again(x: &[f32], lag: f32, all: f32) -> f32 {
    let at = |lag: usize| if lag < x.len() { x[lag..].iter().zip(x).map(|(a, b)| a * b).sum::<f32>() / (x.len() - lag) as f32 } else { 0.0 };
    let (whole, part) = (lag.floor(), lag.fract());
    (at(whole as usize) * (1.0 - part) + at(whole as usize + 1) * part) / all
}

fn mean(x: &[f32]) -> f32 {
    x.iter().sum::<f32>() / x.len().max(1) as f32
}

/// Looks between two beats. People tap along at about two a second, so of twice and half that one is taken.
fn period(strokes: &[f32], rate: f32, before: f32) -> Option<f32> {
    let m = mean(strokes);
    let x: Vec<f32> = strokes.iter().map(|v| v - m).collect();
    let all = mean(&x.iter().map(|v| v * v).collect::<Vec<_>>());
    if all < 1e-4 {
        return None;
    }
    let (low, high) = ((0.3 * rate) as usize, (1.1 * rate) as usize);
    let same: Vec<f32> = (0..=high * 4 + 4).map(|lag| again(&x, lag as f32, all)).collect();
    let get = |lag: f32| {
        // A little unevenness must not hide it.
        let i = lag.round() as usize;
        same[i.saturating_sub(1)..=(i + 1).min(same.len() - 1)].iter().fold(f32::MIN, |a, b| a.max(*b))
    };
    let value = |lag: f32| {
        let likely = (-0.5 * ((lag / rate / 0.5).log2() / 0.7).powi(2)).exp();
        let kept = if before > 0.0 && (lag / before - 1.0).abs() < 0.04 { 1.2 } else { 1.0 };
        (get(lag) + 0.5 * get(2.0 * lag) + 0.5 * get(4.0 * lag)).max(0.0) * likely * kept
    };
    let best = (low * 4..=high * 4).map(|q| q as f32 / 4.0).max_by(|a, b| value(*a).total_cmp(&value(*b)))?;
    if value(best) <= 0.0 {
        return None;
    }
    // Four beats later the same error counts only a quarter.
    let four = ((best * 4.0 - 3.0) as usize..=(best * 4.0 + 3.0) as usize).filter(|i| *i > 0 && *i + 1 < same.len()).max_by(|a, b| same[*a].total_cmp(&same[*b]))?;
    Some(if same[four] > 0.1 { peak(&same, four) / 4.0 } else { best })
}

/// How steady the beat is around each look.
fn steady(strokes: &[f32], period: f32, rate: f32) -> Vec<f32> {
    let side = (5.0 * rate) as usize;
    let step = rate as usize;
    let some: Vec<f32> = (0..strokes.len().div_ceil(step))
        .map(|k| {
            let i = k * step;
            let part = &strokes[i.saturating_sub(side)..(i + side).min(strokes.len())];
            let m = mean(part);
            let x: Vec<f32> = part.iter().map(|v| v - m).collect();
            let all = mean(&x.iter().map(|v| v * v).collect::<Vec<_>>());
            if all < 1e-3 {
                return 0.0;
            }
            let near = |lag: f32| [-1.0, -0.5, 0.0, 0.5, 1.0].iter().map(|d| again(&x, lag + d, all)).fold(0f32, f32::max);
            near(period).max(near(2.0 * period))
        })
        .collect();
    (0..strokes.len()).map(|i| some[i / step]).collect()
}

/// The most even row that meets the most strokes.
fn row(strokes: &[f32], period: f32) -> Vec<usize> {
    const EVEN: f32 = 100.0;
    let n = strokes.len();
    let (near, far) = ((period * 0.5).round() as usize, (period * 2.0).round() as usize);
    let cost: Vec<f32> = (0..=far).map(|d| if d == 0 { f32::MAX } else { EVEN * (d as f32 / period).ln().powi(2) }).collect();
    let (mut best, mut from) = (vec![0f32; n], vec![usize::MAX; n]);
    for i in 0..n {
        let mut top = 0.0;
        for d in near.max(1)..=far.min(i) {
            let v = best[i - d] - cost[d];
            if v > top {
                (top, from[i]) = (v, i - d);
            }
        }
        // A stroke may be spread over its neighbours.
        let around = strokes[i] + 0.5 * (i.checked_sub(1).map_or(0.0, |k| strokes[k]) + strokes.get(i + 1).copied().unwrap_or(0.0));
        best[i] = top + around;
    }
    let Some(mut i) = (n.saturating_sub(period.ceil() as usize)..n).max_by(|a, b| best[*a].total_cmp(&best[*b])) else { return Vec::new() };
    let mut row = vec![i];
    while from[i] != usize::MAX {
        i = from[i];
        row.push(i);
    }
    row.reverse();
    row
}

/// The largest value at most `side` away, but not a single one that stands alone.
fn hardest(fresh: &[f32], side: usize) -> Vec<f32> {
    let step = (side / 4).max(1);
    let some: Vec<f32> = (0..fresh.len().div_ceil(step))
        .map(|k| {
            let i = k * step;
            let mut part: Vec<f32> = fresh[i.saturating_sub(side)..(i + side).min(fresh.len())].to_vec();
            let top = part.len() - 1 - part.len() / 50;
            *part.select_nth_unstable_by(top, f32::total_cmp).1
        })
        .collect();
    (0..fresh.len()).map(|i| some[i / step].max(0.1)).collect()
}

/// The place of a peak between its neighbours.
fn peak(x: &[f32], i: usize) -> f32 {
    let (Some(a), Some(c)) = (i.checked_sub(1).map(|k| x[k]), x.get(i + 1)) else { return i as f32 };
    let bend = a - 2.0 * x[i] + c;
    i as f32 + if bend < -1e-6 { (0.5 * (a - c) / bend).clamp(-0.5, 0.5) } else { 0.0 }
}

/// Of every four beats one begins the bar: where the low notes come in and the harmony changes.
fn bars<const N: usize>(beats: &mut [Beat], bands: &[[f32; N]], period: f32, before: f32) {
    let sound = |from: f32, to: f32| -> [f32; N] {
        let part = &bands[(from.max(0.0) as usize).min(bands.len())..(to.max(0.0) as usize).min(bands.len())];
        std::array::from_fn(|i| part.iter().map(|b| b[i]).sum::<f32>() / part.len().max(1) as f32)
    };
    let half = period * 0.5;
    let weight: Vec<f32> = beats
        .iter()
        .map(|b| {
            let (then, now) = (sound(b.look - 2.0 * period, b.look - 2.0), sound(b.look + 2.0, b.look + 2.0 * period));
            let other = then.iter().zip(&now).map(|(a, b)| (a - b).abs()).sum::<f32>() / N as f32;
            let (low_then, low_now) = (sound(b.look - half, b.look - 2.0), sound(b.look + 2.0, b.look + half));
            let low = (0..N / 4).map(|i| (low_now[i] - low_then[i]).clamp(0.0, 24.0)).sum::<f32>() / (N / 4).max(1) as f32;
            other + 0.35 * low + 2.0 * b.strength
        })
        .collect();
    // Where beats are missing, the count begins again; what a bar is goes by time, not by number.
    let mut count = Vec::with_capacity(beats.len());
    for (i, b) in beats.iter().enumerate() {
        count.push(if i == 0 { 0 } else { count[i - 1] + (((b.look - beats[i - 1].look) / period).round() as usize).max(1) });
    }
    let value = |phase: usize| {
        let own: Vec<f32> = weight.iter().zip(&count).filter(|(_, c)| **c % BAR == phase).map(|(w, _)| *w).collect();
        let kept = beats.iter().zip(&count).any(|(b, c)| c % BAR == phase && before > 0.0 && (b.look - before).abs() < 0.2 * period);
        mean(&own) * if kept { 1.25 } else { 1.0 }
    };
    let Some(phase) = (0..BAR).max_by(|a, b| value(*a).total_cmp(&value(*b))) else { return };
    for (b, c) in beats.iter_mut().zip(&count) {
        b.first = c % BAR == phase;
    }
}

#[cfg(test)]
mod tests {
    use crate::outline::{Listener, Outline};
    use crate::tap::RATE;

    /// Strokes `gap` seconds apart from `first` on, every fourth with a deep note.
    fn outline(seconds: f64, strokes: impl Fn(usize) -> f64) -> Outline {
        let mut samples = vec![0f64; (seconds * RATE) as usize];
        for k in 0.. {
            let start = strokes(k);
            if start >= seconds {
                break;
            }
            for (i, v) in samples[(start * RATE) as usize..].iter_mut().take(RATE as usize / 2).enumerate() {
                let t = i as f64 / RATE;
                let tone = |f: f64| (t * f * std::f64::consts::TAU).sin();
                *v += 0.2 * (-t * 14.0).exp() * (tone(200.0) + tone(1900.0)) + if k % 4 == 1 { 0.3 * (-t * 7.0).exp() * tone(60.0) } else { 0.0 };
            }
        }
        let mut l = Listener::default();
        l.add(&samples.iter().flat_map(|v| ((v * 32000.0) as i16).to_le_bytes()).collect::<Vec<_>>());
        l.outline(1, 0.0, 0.0)
    }

    #[test]
    fn the_beat_and_the_bars_are_found() {
        for gap in [0.41, 0.5, 0.63, 0.75] {
            let o = outline(30.0, |k| 0.3 + k as f64 * gap);
            assert!(o.beats.len() as f64 > 25.0 / gap, "{gap}: {}", o.beats.len());
            for (at, strength, first) in &o.beats {
                let k = (at - 0.3) / gap;
                assert!((k - k.round()).abs() * gap < 0.012, "{gap}: {at} is not on a stroke");
                assert!(*strength > 0.5 && *first == (k.round() as i64 % 4 == 1), "{gap}: {at} {strength} {first}");
            }
        }
    }

    #[test]
    fn a_beat_that_drifts_is_followed() {
        // Like people playing: from 120 to 126 in a minute in half a minute, and a hundredth of a second loose.
        let o = outline(30.0, |k| { let k = k as f64; 0.3 + k * 0.5 - k * k * 0.0002 + 0.01 * (k * 2.4).sin() });
        let far = |at: f64| (0..80).map(|k| { let k = f64::from(k); (0.3 + k * 0.5 - k * k * 0.0002 + 0.01 * (k * 2.4).sin() - at).abs() }).fold(9.0, f64::min);
        assert!(o.beats.len() > 50 && o.beats.iter().all(|b| far(b.0) < 0.02), "{:?}", o.beats);
    }

    #[test]
    fn without_a_beat_there_is_none() {
        let mut x = 7u32;
        let gaps: Vec<f64> = (0..200).scan(0.0, |t, _| { x = x.wrapping_mul(1664525).wrapping_add(1013904223); *t += 0.2 + f64::from(x >> 16) / 65536.0 * 1.4; Some(*t) }).collect();
        let o = outline(40.0, |k| gaps[k]);
        assert!(o.beats.len() < 12, "{:?}", o.beats);
        assert!(o.hits.len() > 15, "but what is struck is still known: {}", o.hits.len());
    }
}
