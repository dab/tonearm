//! Checks a real server on this network. It only reads, makes no sound and
//! stops within a minute: cargo run -p tonearm-core --example check_server
use std::collections::BTreeMap;
use std::path::Path;
use std::time::{Duration, Instant};
use tonearm_core::engine::{Engine, Item};
use tonearm_core::{discover, plex::Plex};

#[tokio::main]
async fn main() {
    let begin = Instant::now();
    let plex = Plex::new("tonearm-check".into()).unwrap();
    let found = discover::servers(Duration::from_millis(1500));
    println!("found {} server(s)", found.len());
    for f in found {
        let Ok(Some(server)) = plex.open_server(&f.base, Some(&f.id), &f.name).await else {
            println!("a server asks for a sign-in");
            continue;
        };
        for section in plex.sections(&server).await.unwrap() {
            let t = Instant::now();
            let albums = plex.albums(&server, &section.id).await.unwrap();
            let bare = albums.iter().filter(|a| a.art.is_none()).count();
            println!("{} albums in {:?}, {bare} without a cover", albums.len(), t.elapsed());
            if let Some(path) = albums.iter().find_map(|a| a.art.clone()) {
                let (kind, image) = plex.art(&server, &path, 360).await.unwrap();
                println!("cover: {kind}, {} bytes", image.len());
            }
            // One track of each format, from albums spread over the library.
            let mut kinds = BTreeMap::new();
            for a in albums.iter().step_by((albums.len() / 60).max(1)) {
                if begin.elapsed() > Duration::from_secs(20) {
                    break;
                }
                for t in plex.tracks(&server, &a.id).await.unwrap_or_default() {
                    kinds.entry((t.codec.clone(), t.bits, t.rate)).or_insert(t);
                }
            }
            println!("{} formats seen after {:?}", kinds.len(), begin.elapsed());
            let dirs = [Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vendor/mpv/windows-x64")];
            let engine = Engine::new(&dirs, &[("ao", "null")], Box::new(|_| {})).unwrap();
            for ((codec, bits, rate), t) in kinds {
                if begin.elapsed() > Duration::from_secs(50) {
                    break;
                }
                let start = Instant::now();
                let url = server.url(&t.path).unwrap().into();
                engine.play(vec![Item { url, codec: codec.clone(), bits }], 0).unwrap();
                let mut s = engine.status();
                while start.elapsed() < Duration::from_secs(4) && !(s.position > 0.05 && s.signal.is_some()) {
                    std::thread::sleep(Duration::from_millis(10));
                    s = engine.status();
                }
                let result = if s.signal.is_some() { "plays" } else { "FAILED" };
                println!("{codec:?} {bits:?} {rate:?}: {result} after {:?}, engine sees {:?} Hz", start.elapsed(), s.signal.map(|g| g.source_rate));
            }
        }
    }
}
