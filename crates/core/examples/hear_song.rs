//! Shows what the photos will follow in a song: `cargo run --release -p tonearm-core --example hear_song -- song.flac`
//! It makes no sound and changes nothing.

use std::time::Instant;

use tonearm_core::outline::Listener;
use tonearm_core::{mpv, tap};

fn main() {
    for song in std::env::args().skip(1) {
        let file = std::env::temp_dir().join(format!("tonearm-hear-{}.pcm", std::process::id()));
        let options = [("config", "no"), ("terminal", "no"), ("idle", "once"), ("vid", "no"), ("ao", "pcm"), ("ao-pcm-file", file.to_str().expect("a plain path")), ("ao-pcm-waveheader", "no"), ("audio-format", "s16"), ("audio-samplerate", "22050"), ("audio-channels", "mono")];
        let mpv = mpv::Mpv::new(&[mpv::vendored()], &options).expect("libmpv in vendor/");
        mpv.command(&["loadfile", &song]).expect("a song");
        let size = || std::fs::metadata(&file).map_or(0, |m| m.len());
        let mut before = 0;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(700));
            if size() == before && before > 0 { break; }
            before = size();
        }
        drop(mpv);
        let samples = std::fs::read(&file).expect("decoded");
        let _ = std::fs::remove_file(&file);
        let mut listener = Listener::default();
        let began = Instant::now();
        listener.add(&samples);
        listener.settle();
        let o = listener.outline(0, 0.0, 0.0);
        println!("{song}\n{:.0} s, looked at in {:?}; {} hits", samples.len() as f64 / 2.0 / tap::RATE, began.elapsed(), o.hits.len());
        for t in &o.turns {
            println!("  {}:{:04.1}  {:+5.1} dB  clear {:.2}", (t.at / 60.0) as u32, t.at % 60.0, t.lift, t.clear);
        }
        let new: Vec<String> = o.bars.iter().filter(|b| b.new > 0.0).map(|b| format!("{}:{:04.1} ({:.1})", (b.at / 60.0) as u32, b.at % 60.0, b.new)).collect();
        println!("  {} bars; new parts at {}", o.bars.len(), new.join(", "));
        let row: String = o.loud.chunks((5.0 / o.step) as usize).map(|c| b" .:-=+*#%@"[((c.iter().sum::<f32>() / c.len() as f32 + 45.0) / 4.0).clamp(0.0, 9.0) as usize] as char).collect();
        println!("  loud, 5 s each: {row}");
    }
}
