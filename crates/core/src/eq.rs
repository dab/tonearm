//! A parametric equalizer: its bands, its presets and how loud it gets. The filtering itself is done
//! inside libmpv, after the songs are joined; see `tools/mpv/shape.c`.

use std::f64::consts::{LN_2, PI};

use serde::{Deserialize, Serialize};

/// As many as the sound step can take.
pub const MOST: usize = 32;
/// Kept free above the highest boost.
const MARGIN: f64 = 0.2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Peak,
    Low,
    High,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Band {
    pub kind: Kind,
    pub frequency: f64,
    pub gain: f64,
    pub q: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Eq {
    pub on: bool,
    /// The headphones or file it came from; empty for one made by hand.
    pub name: String,
    pub source: String,
    pub bands: Vec<Band>,
}

impl Band {
    fn usable(&self) -> Option<Band> {
        let fine = self.frequency.is_finite() && self.gain.is_finite() && self.q.is_finite();
        fine.then(|| Band {
            kind: self.kind,
            frequency: self.frequency.clamp(10.0, 22000.0),
            gain: self.gain.clamp(-24.0, 24.0),
            q: self.q.clamp(0.1, 20.0),
        })
    }

    /// Decibels at a frequency, for music of this sample rate. The same formulas as in `shape.c`.
    fn at(&self, frequency: f64, rate: f64) -> f64 {
        let a = 10f64.powf(self.gain / 40.0);
        let w = 2.0 * PI * self.frequency.min(rate * 0.49) / rate;
        let (cs, al) = (w.cos(), w.sin() / (2.0 * self.q));
        let (b, d) = if self.kind == Kind::Peak {
            ([1.0 + al * a, -2.0 * cs, 1.0 - al * a], [1.0 + al / a, -2.0 * cs, 1.0 - al / a])
        } else {
            let (t, k) = (if self.kind == Kind::Low { 1.0 } else { -1.0 }, 2.0 * a.sqrt() * al);
            let (p, m) = (a + 1.0, t * (a - 1.0));
            (
                [a * (p - m * cs + k), 2.0 * a * (m - p * cs), a * (p - m * cs - k)],
                [p + m * cs + k, -2.0 * (m + p * cs), p + m * cs - k],
            )
        };
        let x = 2.0 * PI * frequency / rate;
        let power = |[p, q, r]: [f64; 3]| {
            (p + q * x.cos() + r * (2.0 * x).cos()).powi(2) + (q * x.sin() + r * (2.0 * x).sin()).powi(2)
        };
        10.0 * (power(b) / power(d)).log10()
    }
}

impl Eq {
    /// Keeps every number in a range that can be played.
    pub fn tidy(mut self) -> Self {
        self.bands = self.bands.iter().filter_map(Band::usable).take(MOST).collect();
        self
    }

    /// Whether it changes the sound at all.
    pub fn active(&self) -> bool {
        self.on && self.bands.iter().any(|b| b.gain != 0.0)
    }

    /// How far everything is turned down, so that the highest boost stays below full scale.
    pub fn preamp(&self) -> f64 {
        let mut most = 0f64;
        for rate in [44100.0, 192000.0] {
            // A narrow band could hide between the steps, so its own middle is looked at too.
            let steps = (0..=480).map(|i| 20.0 * 1000f64.powf(f64::from(i) / 480.0));
            for f in steps.chain(self.bands.iter().map(|b| b.frequency)).filter(|f| *f < rate / 2.0) {
                most = most.max(self.bands.iter().map(|b| b.at(f, rate)).sum());
            }
        }
        if most < 0.01 { 0.0 } else { -most - MARGIN }
    }

    /// What the sound step is told; empty when nothing is to be changed.
    pub fn shape(&self) -> String {
        if !self.active() {
            return String::new();
        }
        let mut s = format!("{:.3}", self.preamp());
        for b in self.bands.iter().filter(|b| b.gain != 0.0) {
            let kind = match b.kind {
                Kind::Peak => "PK",
                Kind::Low => "LS",
                Kind::High => "HS",
            };
            s += &format!(";{kind},{},{},{}", b.frequency, b.gain, b.q);
        }
        s
    }
}

/// Reads the text files of AutoEq, Equalizer APO and Room EQ Wizard. Also returns how many filters
/// had to be left out because Tonearm has no such kind.
pub fn read(text: &str) -> Result<(Eq, usize), String> {
    let (mut bands, mut left_out) = (Vec::new(), 0);
    for line in text.lines() {
        let line = line.trim().trim_start_matches('\u{feff}');
        let Some((head, rest)) = line.split_once(':') else { continue };
        if !head.trim().to_ascii_lowercase().starts_with("filter") {
            continue;
        }
        let words: Vec<&str> = rest.split_whitespace().collect();
        if !words.first().is_some_and(|w| w.eq_ignore_ascii_case("on")) {
            continue;
        }
        let Some(kind) = words.get(1).map(|w| w.to_ascii_uppercase()) else { continue };
        if kind == "NONE" {
            continue;
        }
        let after = |name: &str| {
            let i = words.iter().position(|w| w.eq_ignore_ascii_case(name))?;
            let number = words.get(i + 1)?.replace(',', ".");
            number.parse::<f64>().ok()
        };
        // Shelves with a slope or a corner instead of a Q are other filters.
        let shelf_by_slope = words.get(2).is_some_and(|w| !w.eq_ignore_ascii_case("fc"));
        let kind = match kind.as_str() {
            "PK" | "PEQ" | "MODAL" => Some(Kind::Peak),
            "LS" | "LSC" | "LSQ" if !shelf_by_slope => Some(Kind::Low),
            "HS" | "HSC" | "HSQ" if !shelf_by_slope => Some(Kind::High),
            _ => None,
        };
        let q = after("Q").or_else(|| after("Oct").map(|o| 0.5 / (LN_2 / 2.0 * o).sinh()));
        let q = q.or((kind != Some(Kind::Peak)).then_some(0.707));
        match (kind, after("Fc"), after("Gain"), q) {
            (Some(kind), Some(frequency), Some(gain), Some(q)) => match (Band { kind, frequency, gain, q }).usable() {
                Some(b) if bands.len() < MOST => bands.push(b),
                _ => left_out += 1,
            },
            _ => left_out += 1,
        }
    }
    if bands.is_empty() {
        return Err("No equalizer was found in this text. Tonearm reads the files of AutoEq, Equalizer APO and Room EQ Wizard.".into());
    }
    Ok((Eq { on: true, bands, ..Eq::default() }, left_out))
}

/// The presets of AutoEq, one on a line: name, who measured it, bands. Made by `tools/headphones.mjs`.
const HEADPHONES: &str = include_str!("headphones.tsv");

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Headphones {
    pub id: usize,
    pub name: String,
    pub source: String,
}

fn letters(text: &str) -> String {
    text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// Headphones by name. A word may be missing from the list ("Pro"), a model number may not.
pub fn find(query: &str) -> Vec<Headphones> {
    let words: Vec<String> = query.split_whitespace().map(letters).filter(|w| !w.is_empty()).collect();
    if words.is_empty() {
        return Vec::new();
    }
    let mut found: Vec<(usize, usize, Headphones)> = Vec::new();
    for (id, line) in HEADPHONES.lines().enumerate() {
        let mut parts = line.split('\t');
        let (Some(name), Some(source)) = (parts.next(), parts.next()) else { continue };
        let plain = letters(name);
        let missing: Vec<&String> = words.iter().filter(|w| !plain.contains(w.as_str())).collect();
        let numbers = words.iter().any(|w| w.chars().any(|c| c.is_ascii_digit()));
        if missing.is_empty() || (numbers && missing.len() < words.len() && !missing.iter().any(|w| w.chars().any(|c| c.is_ascii_digit()))) {
            found.push((missing.len(), plain.len(), Headphones { id, name: name.into(), source: source.into() }));
        }
    }
    found.sort_by(|a, b| (a.0, a.1, &a.2.name).cmp(&(b.0, b.1, &b.2.name)));
    found.into_iter().map(|f| f.2).take(40).collect()
}

/// The equalizer for headphones from [`find`].
pub fn preset(id: usize) -> Option<Eq> {
    let mut parts = HEADPHONES.lines().nth(id)?.split('\t');
    let (name, source) = (parts.next()?.into(), parts.next()?.into());
    let mut bands = Vec::new();
    for band in parts.next()?.split(' ') {
        let kind = match band.get(..1)? {
            "P" => Kind::Peak,
            "L" => Kind::Low,
            _ => Kind::High,
        };
        let mut n = band.get(1..)?.split(',').map(str::parse);
        bands.push(Band { kind, frequency: n.next()?.ok()?, gain: n.next()?.ok()?, q: n.next()?.ok()? });
    }
    Some(Eq { on: true, name, source, bands })
}

#[cfg(test)]
mod tests {
    use super::*;

    const DT1770: &str = "Preamp: -6.2 dB\nFilter 1: ON LSC Fc 105 Hz Gain -1.4 dB Q 0.70\nFilter 2: ON PK Fc 140 Hz Gain -8.6 dB Q 0.97\nFilter 3: ON PK Fc 4127 Hz Gain 6.2 dB Q 1.94\nFilter 4: ON PK Fc 249 Hz Gain 5.2 dB Q 2.08\nFilter 5: ON PK Fc 70 Hz Gain 1.7 dB Q 2.50\nFilter 6: ON HSC Fc 10000 Hz Gain 2.5 dB Q 0.70\nFilter 7: ON PK Fc 2033 Hz Gain 1.6 dB Q 3.52\nFilter 8: ON PK Fc 8477 Hz Gain -2.2 dB Q 4.15\nFilter 9: ON PK Fc 5952 Hz Gain -1.2 dB Q 6.00\nFilter 10: ON PK Fc 38 Hz Gain -0.3 dB Q 3.37\n";

    #[test]
    fn an_autoeq_file_comes_out_as_autoeq_means_it() {
        let (eq, left_out) = read(DT1770).unwrap();
        assert_eq!((eq.bands.len(), left_out), (10, 0));
        assert_eq!(eq.bands[1], Band { kind: Kind::Peak, frequency: 140.0, gain: -8.6, q: 0.97 });
        assert_eq!(eq.bands[5].kind, Kind::High);
        // The level AutoEq itself worked out for these filters, and the margin.
        assert!((eq.preamp() + 6.2 + MARGIN).abs() < 0.05, "{}", eq.preamp());
    }

    #[test]
    fn other_files_are_read_and_what_is_unknown_is_counted() {
        let text = "\u{feff}Filter: ON PEQ Fc 100,5 Hz Gain 1.0 dB BW Oct 1\nFilter 2: OFF PK Fc 50 Hz Gain 9 dB Q 1\nFilter 3: ON LP Fc 50 Hz\nFilter 4: ON LS 6dB Fc 50 Hz Gain 2 dB\nFilter 5: ON HS Fc 9000 Hz Gain -2 dB\nFilter 6: ON None\n";
        let (eq, left_out) = read(text).unwrap();
        assert_eq!(left_out, 2);
        assert_eq!(eq.bands.len(), 2);
        assert!((eq.bands[0].q - 1.414).abs() < 0.001 && eq.bands[0].frequency == 100.5);
        assert!(read("hello").is_err());
    }

    #[test]
    fn a_curve_goes_where_its_bands_say() {
        let peak = Band { kind: Kind::Peak, frequency: 1000.0, gain: 6.0, q: 1.0 };
        let low = Band { kind: Kind::Low, frequency: 100.0, gain: -4.0, q: 0.7 };
        let high = Band { kind: Kind::High, frequency: 5000.0, gain: 3.0, q: 0.7 };
        assert!((peak.at(1000.0, 48000.0) - 6.0).abs() < 1e-9 && peak.at(20.0, 48000.0).abs() < 0.02);
        assert!((low.at(5.0, 48000.0) + 4.0).abs() < 0.05 && low.at(5000.0, 48000.0).abs() < 0.05);
        assert!((high.at(23000.0, 48000.0) - 3.0).abs() < 0.05 && high.at(100.0, 48000.0).abs() < 0.05);
    }

    #[test]
    fn nothing_is_asked_for_when_nothing_changes() {
        let mut eq = Eq { on: true, bands: vec![Band { kind: Kind::Peak, frequency: 100.0, gain: 0.0, q: 1.0 }], ..Eq::default() };
        assert_eq!(eq.shape(), "");
        eq.bands[0].gain = -3.0;
        assert_eq!(eq.shape(), "0.000;PK,100,-3,1");
        eq.on = false;
        assert_eq!(eq.shape(), "");
        eq.bands[0].q = f64::NAN;
        assert!(eq.tidy().bands.is_empty());
    }

    #[test]
    fn headphones_are_found_the_way_people_write_them() {
        for query in ["Beyer dt1770 pro", "DT 1770", "beyerdynamic 1770"] {
            let found = find(query);
            assert!(found.iter().any(|h| h.name.contains("DT 1770") && h.name.contains("leatherette")), "{query}: {found:?}");
        }
        assert!(find("dt 1771").is_empty() && find("  ").is_empty());
        let all = HEADPHONES.lines().count();
        assert!(all > 5000 && (0..all).all(|i| preset(i).is_some_and(|e| !e.bands.is_empty() && e == e.clone().tidy())));
    }
}
