//! Reads a real library on this network, arranges it and prints what it found.
//! It only reads: cargo run --release -p tonearm-core --example check_library -- <file to keep it in>
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tonearm_core::library::{Library, Shelf};
use tonearm_core::{discover, plex::Plex};

#[tokio::main]
async fn main() {
    let path = PathBuf::from(std::env::args().nth(1).expect("a file to keep the library in"));
    let plex = Plex::new("tonearm-check".into()).unwrap();
    for f in discover::servers(Duration::from_millis(1500)) {
        let Ok(Some(server)) = plex.open_server(&f.base, Some(&f.id), &f.name).await else { continue };
        for section in plex.sections(&server).await.unwrap() {
            let t = Instant::now();
            let library = Library::read(&plex, &server, &section, |_, _| true).await.unwrap();
            println!("read in {:?}, change number {:?}", t.elapsed(), library.changed);
            library.save(&path).unwrap();
            let t = Instant::now();
            let library = Library::load(&path, &server.id, &section.id).unwrap();
            println!("loaded {} MB in {:?}", std::fs::metadata(&path).unwrap().len() >> 20, t.elapsed());
            let t = Instant::now();
            let shelf = Shelf::new(library);
            println!("arranged in {:?}", t.elapsed());
            let leads: Vec<_> = shelf.albums.iter().filter(|a| a.lead.is_none()).collect();
            println!("{} albums, {} after joining versions, {} artists", shelf.albums.len(), leads.len(), shelf.artists().len());
            let mut count: BTreeMap<String, usize> = BTreeMap::new();
            for a in &leads {
                *count.entry(format!("quality {:?}", a.quality)).or_default() += 1;
                if a.album.genres.is_empty() {
                    *count.entry("without a genre".into()).or_default() += 1;
                }
            }
            for a in &shelf.albums {
                for i in &a.issues {
                    *count.entry(format!("issue {i:?}")).or_default() += 1;
                }
            }
            println!("{count:#?}");
            let mut genres: BTreeMap<&str, usize> = BTreeMap::new();
            for g in leads.iter().flat_map(|a| &a.album.genres) {
                *genres.entry(g).or_default() += 1;
            }
            let mut genres: Vec<_> = genres.into_iter().collect();
            genres.sort_by_key(|g| std::cmp::Reverse(g.1));
            println!("{} genres: {:?}", genres.len(), &genres[..genres.len().min(45)]);
            for q in ["love", "марш", "bjork", "so what", "e"] {
                let t = Instant::now();
                let s = shelf.find_songs(q, 3);
                println!("{q}: {} in {:?}, {:?}", s.total, t.elapsed(), s.songs.iter().map(|s| &s.track.title).collect::<Vec<_>>());
            }
            let some: Vec<_> = shelf.albums.iter().filter(|a| format!("{:?}", a.issues).contains("Unnamed")).step_by(70).map(|a| (&a.album.title, &a.folder)).collect();
            println!("{some:#?}");
        }
    }
}
