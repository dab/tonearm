//! Works out, from what the engine reports, whether the music reaches the
//! device unchanged. The claim shown to the listener comes only from here.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Verdict {
    /// Lossless file, exclusive device, every sample passed on as stored.
    BitPerfect,
    /// Same path, but the file itself was compressed with loss.
    Untouched,
    /// Exclusive, but the equalizer is shaping the sound.
    Equalizer,
    /// Exclusive, but the app's volume control is changing the samples.
    Volume,
    /// Exclusive, but the device needed another rate, depth or channel layout.
    Converted,
    /// The system mixer sits between the player and the device.
    Shared,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Signal {
    pub codec: String,
    pub source_rate: u32,
    pub source_bits: Option<u32>,
    pub output_rate: u32,
    pub output_bits: Option<u32>,
    pub verdict: Verdict,
    /// The equalizer is at work, whatever else happens on the way.
    pub equalizer: bool,
}

#[derive(Debug, Clone, Default)]
pub struct Facts {
    pub codec: String,
    pub source_rate: u32,
    pub source_channels: u32,
    /// Bit depth of the stored file, when the server knows it.
    pub file_bits: Option<u32>,
    pub decoded_format: String,
    pub output_rate: u32,
    pub output_channels: u32,
    pub output_format: String,
    pub exclusive: bool,
    pub volume: f64,
    pub equalizer: bool,
}

pub fn is_lossless(codec: &str) -> bool {
    let c = codec.to_ascii_lowercase();
    c.starts_with("pcm")
        || ["flac", "alac", "wav", "aiff", "ape", "wavpack", "tta", "mlp", "truehd"].contains(&c.as_str())
}

/// How many bits of an integer sample the format carries exactly.
fn exact_bits(format: &str) -> Option<u32> {
    match format.trim_end_matches('p') {
        "u8" => Some(8),
        "s16" => Some(16),
        "s24" | "float" => Some(24),
        "s32" => Some(32),
        "double" => Some(53),
        _ => None,
    }
}

pub fn judge(f: &Facts) -> Signal {
    let lossless = is_lossless(&f.codec);
    let source_bits = if lossless {
        f.file_bits.or_else(|| exact_bits(&f.decoded_format))
    } else {
        None
    };
    let output_bits = exact_bits(&f.output_format);
    // An unknown output format is never assumed to be good enough.
    let deep_enough = match (source_bits, output_bits) {
        (Some(s), Some(o)) => o >= s,
        (None, Some(o)) => o >= 16,
        _ => false,
    };
    let verdict = if !f.exclusive {
        Verdict::Shared
    } else if f.source_rate != f.output_rate || f.source_channels != f.output_channels || !deep_enough {
        Verdict::Converted
    } else if f.equalizer {
        Verdict::Equalizer
    } else if (f.volume - 100.0).abs() > f64::EPSILON {
        Verdict::Volume
    } else if lossless {
        Verdict::BitPerfect
    } else {
        Verdict::Untouched
    };
    Signal {
        codec: f.codec.clone(),
        source_rate: f.source_rate,
        source_bits,
        output_rate: f.output_rate,
        output_bits,
        verdict,
        equalizer: f.equalizer,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn good() -> Facts {
        Facts {
            codec: "flac".into(),
            source_rate: 96000,
            source_channels: 2,
            file_bits: Some(24),
            decoded_format: "s32".into(),
            output_rate: 96000,
            output_channels: 2,
            output_format: "s32".into(),
            exclusive: true,
            volume: 100.0,
            equalizer: false,
        }
    }

    #[test]
    fn claims_bit_perfect_only_when_nothing_changed() {
        assert_eq!(judge(&good()).verdict, Verdict::BitPerfect);
        let cases = [
            (Facts { exclusive: false, ..good() }, Verdict::Shared),
            (Facts { output_rate: 48000, ..good() }, Verdict::Converted),
            (Facts { output_format: "s16".into(), ..good() }, Verdict::Converted),
            (Facts { output_format: "mystery".into(), ..good() }, Verdict::Converted),
            (Facts { source_channels: 1, ..good() }, Verdict::Converted),
            (Facts { volume: 99.0, ..good() }, Verdict::Volume),
            (Facts { equalizer: true, ..good() }, Verdict::Equalizer),
            (Facts { equalizer: true, exclusive: false, ..good() }, Verdict::Shared),
            (Facts { codec: "mp3".into(), decoded_format: "floatp".into(), ..good() }, Verdict::Untouched),
        ];
        for (facts, expected) in cases {
            assert_eq!(judge(&facts).verdict, expected, "{facts:?}");
        }
    }

    #[test]
    fn float_output_carries_24_bits_but_not_32() {
        let f = Facts { output_format: "float".into(), ..good() };
        assert_eq!(judge(&f).verdict, Verdict::BitPerfect);
        let f = Facts { output_format: "float".into(), file_bits: Some(32), ..good() };
        assert_eq!(judge(&f).verdict, Verdict::Converted);
    }
}
