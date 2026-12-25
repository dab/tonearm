//! The whole library, kept on this computer so that it opens and searches at once.
//! It is only ever read from the server; nothing here changes anything there.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

use crate::plex::{Album, Artist, Listed, Plex, Result, Section, Server, Track};

/// Goes up when the saved form changes; an older file is then read from the server again.
const VERSION: u32 = 1;

#[derive(Serialize, Deserialize)]
pub struct Library {
    version: u32,
    server: String,
    section: String,
    roots: Vec<String>,
    pub changed: Option<u64>,
    /// False while only the album list has been read.
    pub complete: bool,
    pub(crate) artists: Vec<Artist>,
    pub(crate) records: Vec<Record>,
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Record {
    pub(crate) album: Album,
    pub(crate) tracks: Vec<Track>,
    folder: String,
    size: u64,
    bitrate: Option<u32>,
}

/// An album as the interface shows it.
#[derive(Debug, Clone, Serialize)]
pub struct Shown {
    #[serde(flatten)]
    pub album: Album,
    /// Set on the lesser versions of an album: the id of the best one, which stands for them all.
    pub lead: Option<String>,
    pub tracks: usize,
    /// Where it is on the server, inside the library folder.
    pub folder: String,
    pub codec: Option<String>,
    pub bits: Option<u32>,
    pub rate: Option<u32>,
    pub bitrate: Option<u32>,
    pub quality: Option<Quality>,
    pub issues: Vec<Issue>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Quality {
    Compressed,
    Lossless,
    HiRes,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Issue {
    /// The server found no sound in one or more of its files.
    Damaged,
    /// Another version has as many tracks and exactly the same size.
    Copy,
    /// It has no album title.
    Unnamed,
}

#[derive(Debug, Clone, Serialize)]
pub struct Song {
    pub track: Track,
    pub index: usize,
}

#[derive(Debug, Serialize)]
pub struct Songs {
    pub total: usize,
    pub songs: Vec<Song>,
}

/// Lower case without accents, so that "olafur" finds "Ólafur".
pub fn plain(text: &str) -> String {
    text.nfd().filter(|c| !is_combining_mark(*c)).flat_map(char::to_lowercase).collect()
}

/// Letters and digits only, to compare names that differ in punctuation.
fn key(text: &str) -> String {
    let all = plain(text);
    let bare: String = all.chars().filter(|c| c.is_alphanumeric()).collect();
    if bare.is_empty() { all } else { bare }
}

fn unnamed(title: &str) -> bool {
    matches!(key(title).as_str(), "" | "unknownalbum" | "unknown")
}

fn parts(path: &str) -> Vec<&str> {
    path.split(['/', '\\']).filter(|p| !p.is_empty()).collect()
}

/// The folder that holds all these files, without the library's own folder.
fn folder<'a>(files: impl Iterator<Item = &'a str>, roots: &[String]) -> String {
    let mut shared: Option<Vec<&str>> = None;
    for file in files {
        let mut here = parts(file);
        here.pop();
        shared = Some(match shared {
            None => here,
            Some(s) => s.iter().zip(&here).take_while(|(a, b)| a == b).map(|(a, _)| *a).collect(),
        });
    }
    let shared = shared.unwrap_or_default();
    let root = roots.iter().map(|r| parts(r)).filter(|r| shared.starts_with(r)).map(|r| r.len()).max();
    shared[root.unwrap_or(0)..].join("/")
}

/// A name for an album without one: its folder, but not one that only says "CD 2".
fn name_from(folder: &str) -> Option<&str> {
    parts(folder).into_iter().rev().find(|p| {
        let k = key(p);
        let k = k.trim_end_matches(|c: char| c.is_ascii_digit());
        !matches!(k, "" | "cd" | "disc" | "disk" | "cdimage")
    })
}

/// Tags come in many spellings. Splits lists, drops noise and joins the few genres
/// that shops write in another language.
fn genres(tags: &[String]) -> Vec<String> {
    let mut list: Vec<String> = Vec::new();
    for g in tags.iter().flat_map(|t| t.split([',', ';', '|'])) {
        let g = g.trim().trim_start_matches('_');
        let k = key(g);
        if k.is_empty() || k.chars().all(|c| c.is_ascii_digit()) {
            continue;
        }
        let g = match k.as_str() {
            "electronique" => "Electronic",
            "classique" => "Classical",
            "musiquesdumonde" => "International",
            "avantgarde" => "Avant-Garde",
            "other" | "unknown" => continue,
            _ => g,
        };
        if !list.iter().any(|x| key(x) == key(g)) {
            list.push(g.to_string());
        }
    }
    list
}

fn lossless(codec: &str) -> bool {
    matches!(codec, "flac" | "alac" | "ape" | "wavpack" | "tta" | "shorten") || codec.starts_with("pcm") || codec.starts_with("dsd")
}

fn damaged(t: &Track) -> bool {
    t.codec.is_none() || t.seconds <= 0.0
}

impl Record {
    /// The format that most of its tracks have.
    fn format(&self) -> (Option<String>, Option<u32>, Option<u32>) {
        let mut seen: Vec<(&Track, usize)> = Vec::new();
        for t in self.tracks.iter().filter(|t| !damaged(t)) {
            match seen.iter_mut().find(|(s, _)| (&s.codec, s.bits, s.rate) == (&t.codec, t.bits, t.rate)) {
                Some(s) => s.1 += 1,
                None => seen.push((t, 1)),
            }
        }
        seen.iter().max_by_key(|s| s.1).map(|(t, _)| (t.codec.clone(), t.bits, t.rate)).unwrap_or_default()
    }

    fn show(&self, artist: Option<&Artist>) -> Shown {
        let (codec, bits, rate) = self.format();
        let quality = codec.as_deref().map(|c| match lossless(c) {
            true if c.starts_with("dsd") || bits > Some(16) || rate > Some(48000) => Quality::HiRes,
            true => Quality::Lossless,
            false => Quality::Compressed,
        });
        let mut album = self.album.clone();
        let mut issues = Vec::new();
        if self.tracks.iter().any(damaged) {
            issues.push(Issue::Damaged);
        }
        if unnamed(&album.title) {
            issues.push(Issue::Unnamed);
            album.title = name_from(&self.folder).unwrap_or("Untitled album").into();
        }
        if album.artist.is_empty() {
            album.artist = "Unknown artist".into();
        }
        album.genres = genres(&album.genres);
        if album.genres.is_empty() {
            album.genres = artist.map(|a| genres(&a.genres)).unwrap_or_default();
        }
        Shown {
            album,
            lead: None,
            tracks: self.tracks.len(),
            folder: self.folder.clone(),
            codec,
            bits,
            rate,
            bitrate: self.bitrate,
            quality,
            issues,
        }
    }

    fn titles(&self) -> HashSet<String> {
        self.tracks.iter().map(|t| key(&t.title)).collect()
    }
}

/// Whether two albums of the same name hold mostly the same tracks. Without this,
/// two different "Greatest Hits" or two halves of a set would pass for versions.
fn same_music(a: &HashSet<String>, b: &HashSet<String>) -> bool {
    let smaller = a.len().min(b.len());
    smaller > 0 && a.intersection(b).count() * 2 >= smaller
}

impl Library {
    /// Only the albums, which is quick. Enough to browse until the rest has been read.
    pub async fn albums_only(plex: &Plex, server: &Server, section: &Section) -> Result<Self> {
        let albums = plex.albums(server, &section.id).await?;
        Ok(Self::build(server, section, Vec::new(), albums, Vec::new(), false))
    }

    pub async fn read(plex: &Plex, server: &Server, section: &Section, progress: impl Fn(usize, usize) -> bool) -> Result<Self> {
        let artists = plex.artists(server, &section.id).await?;
        let albums = plex.albums(server, &section.id).await?;
        let tracks = plex.all_tracks(server, &section.id, progress).await?;
        Ok(Self::build(server, section, artists, albums, tracks, true))
    }

    fn build(server: &Server, section: &Section, artists: Vec<Artist>, albums: Vec<Album>, tracks: Vec<Listed>, complete: bool) -> Self {
        let mut by_album: HashMap<String, Vec<Listed>> = HashMap::new();
        let mut seen = HashSet::new();
        for t in tracks {
            if seen.insert(t.track.id.clone()) {
                by_album.entry(t.track.album_id.clone()).or_default().push(t);
            }
        }
        let records = albums
            .into_iter()
            .map(|album| {
                let mut list = by_album.remove(&album.id).unwrap_or_default();
                list.sort_by_key(|t| (t.track.disc, t.track.number));
                Record {
                    folder: folder(list.iter().map(|t| t.file.as_str()), &section.roots),
                    size: list.iter().map(|t| t.size).sum(),
                    bitrate: list.iter().filter_map(|t| t.bitrate).max(),
                    tracks: list.into_iter().map(|t| t.track).collect(),
                    album,
                }
            })
            .collect();
        Library {
            version: VERSION,
            server: server.id.clone(),
            section: section.id.clone(),
            roots: section.roots.clone(),
            changed: section.changed,
            complete,
            artists,
            records,
        }
    }

    pub fn is_for(&self, server: &str, section: &str) -> bool {
        self.server == server && self.section == section
    }

    /// Whether the server still has what was read. If it cannot tell, the answer is no.
    pub fn is_current(&self, section: &Section) -> bool {
        self.complete && self.changed.is_some() && self.changed == section.changed && self.roots == section.roots
    }

    pub fn load(path: &Path, server: &str, section: &str) -> Option<Self> {
        let library: Library = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
        (library.version == VERSION && library.complete && library.is_for(server, section)).then_some(library)
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let temp = path.with_extension("tmp");
        std::fs::write(&temp, serde_json::to_vec(self)?)?;
        std::fs::rename(&temp, path)
    }
}

/// The library arranged for looking at and searching.
pub struct Shelf {
    pub library: Library,
    pub albums: Vec<Shown>,
    /// What each song is searched by, with its record and place in it.
    pub(crate) songs: Vec<(String, usize, usize)>,
    /// Which record belongs to an album id.
    pub(crate) records: HashMap<String, usize>,
}

impl Shelf {
    pub fn new(library: Library) -> Self {
        let artists: HashMap<&str, &Artist> = library.artists.iter().map(|a| (a.id.as_str(), a)).collect();
        let mut albums: Vec<Shown> = library.records.iter().map(|r| r.show(artists.get(r.album.artist_id.as_str()).copied())).collect();
        join_versions(&library.records, &mut albums);
        let mut songs = Vec::new();
        for (i, (record, album)) in library.records.iter().zip(&albums).enumerate() {
            // The best version stands for the others, or every song would be there twice.
            if album.lead.is_none() {
                for (j, t) in record.tracks.iter().enumerate() {
                    songs.push((plain(&format!("{}\n{}\n{}", t.title, t.artist, album.album.title)), i, j));
                }
            }
        }
        let records = library.records.iter().enumerate().map(|(i, r)| (r.album.id.clone(), i)).collect();
        Shelf { library, albums, songs, records }
    }

    /// Artists that have an album, in alphabetical order.
    pub fn artists(&self) -> &[Artist] {
        &self.library.artists
    }

    pub fn tracks(&self, album: &str) -> Option<&[Track]> {
        let record = &self.library.records[*self.records.get(album)?];
        (self.library.complete && !record.tracks.is_empty()).then_some(&record.tracks)
    }

    /// What the library knows about a track. Playlists leave out bit depth and sample rate.
    pub fn track(&self, album: &str, id: &str) -> Option<&Track> {
        self.records.get(album).and_then(|&i| self.library.records[i].tracks.iter().find(|t| t.id == id))
    }

    /// Songs with all of these words, those whose title begins with them first.
    pub fn find_songs(&self, text: &str, limit: usize) -> Songs {
        let text = plain(text);
        let words: Vec<&str> = text.split_whitespace().collect();
        if words.is_empty() {
            return Songs { total: 0, songs: Vec::new() };
        }
        let mut found: Vec<(u8, usize, usize)> = self
            .songs
            .iter()
            .filter_map(|(all, i, j)| {
                let title = all.split('\n').next().unwrap_or_default();
                // At least one word must be in the title; an artist's or album's name finds those instead.
                if !words.iter().all(|w| all.contains(w)) || !words.iter().any(|w| title.contains(w)) {
                    return None;
                }
                let rank = if title == text.trim() {
                    0
                } else if title.starts_with(text.trim()) {
                    1
                } else if words.iter().all(|w| title.contains(w)) {
                    2
                } else {
                    3
                };
                Some((rank, *i, *j))
            })
            .collect();
        found.sort_by_key(|f| f.0);
        Songs {
            total: found.len(),
            songs: found
                .into_iter()
                .take(limit)
                .map(|(_, i, j)| Song {
                    track: self.library.records[i].tracks[j].clone(),
                    index: j,
                })
                .collect(),
        }
    }
}

/// Finds albums that are there more than once and lets the best version lead.
fn join_versions(records: &[Record], albums: &mut [Shown]) {
    let mut named: HashMap<(String, String), Vec<usize>> = HashMap::new();
    for (i, r) in records.iter().enumerate() {
        if !unnamed(&r.album.title) && !r.tracks.is_empty() {
            named.entry((key(&r.album.artist), key(&r.album.title))).or_default().push(i);
        }
    }
    for list in named.into_values().filter(|l| l.len() > 1) {
        let mut groups: Vec<(HashSet<String>, Vec<usize>)> = Vec::new();
        for i in list {
            let titles = records[i].titles();
            match groups.iter_mut().find(|(t, _)| same_music(t, &titles)) {
                Some(g) => g.1.push(i),
                None => groups.push((titles, vec![i])),
            }
        }
        for (_, mut group) in groups.into_iter().filter(|g| g.1.len() > 1) {
            let most = group.iter().map(|&i| albums[i].tracks).max().unwrap_or(0);
            // A whole, sound album beats a better-sounding part of one.
            group.sort_by_key(|&i| {
                let a = &albums[i];
                let whole = !a.issues.contains(&Issue::Damaged) && a.tracks * 5 >= most * 4;
                std::cmp::Reverse((whole, a.quality, a.bits, a.rate, a.bitrate, a.tracks, a.album.art.is_some()))
            });
            for (n, &i) in group.iter().enumerate() {
                let same = |&j: &usize| records[j].size == records[i].size && records[j].tracks.len() == records[i].tracks.len();
                if group[..n].iter().any(same) {
                    albums[i].issues.push(Issue::Copy);
                }
            }
            let lead = group[0];
            for &i in &group[1..] {
                albums[i].lead = Some(albums[lead].album.id.clone());
                // What one version knows is true for all of them.
                if albums[lead].album.art.is_none() {
                    albums[lead].album.art = albums[i].album.art.clone();
                }
                if albums[lead].album.year.is_none() {
                    albums[lead].album.year = albums[i].album.year;
                }
                if albums[lead].album.genres.is_empty() {
                    albums[lead].album.genres = albums[i].album.genres.clone();
                }
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn record(id: &str, title: &str, tracks: &[&str], codec: &str, bits: u32, size: u64) -> Record {
        let track = |t: &&str| Track {
            id: format!("{id}-{t}"),
            album_id: id.into(),
            title: t.to_string(),
            artist: "Ólafur Bech".into(),
            album: title.into(),
            art: None,
            disc: 1,
            number: 1,
            seconds: 60.0,
            path: "/library/parts/1/1/file".into(),
            codec: Some(codec.into()),
            bits: Some(bits),
            rate: Some(44100),
            picked: false,
            home: None,
        };
        Record {
            album: Album { id: id.into(), title: title.into(), artist: "Ólafur Bech".into(), ..Default::default() },
            tracks: tracks.iter().map(track).collect(),
            folder: format!("Shop/{id}/CD 2"),
            size,
            bitrate: None,
        }
    }

    pub(crate) fn shelf(records: Vec<Record>) -> Shelf {
        Shelf::new(Library {
            version: VERSION,
            server: "s".into(),
            section: "2".into(),
            roots: Vec::new(),
            changed: Some(1),
            complete: true,
            artists: Vec::new(),
            records,
        })
    }

    #[test]
    fn the_best_whole_version_leads() {
        let s = shelf(vec![
            record("mp3", "Harbour", &["a", "b", "c", "d", "e"], "mp3", 0, 5),
            record("cd", "Harbour!", &["a", "b", "c", "d", "e"], "flac", 16, 20),
            record("cd-copy", "harbour", &["a", "b", "c", "d", "e"], "flac", 16, 20),
            record("part", "Harbour", &["a", "b"], "flac", 24, 30),
            record("other", "Harbour", &["x", "y", "z"], "flac", 24, 40),
        ]);
        let leads: Vec<_> = s.albums.iter().map(|a| a.lead.as_deref()).collect();
        assert_eq!(leads, [Some("cd"), None, Some("cd"), Some("cd"), None]);
        let copies: Vec<_> = s.albums.iter().filter(|a| a.issues.contains(&Issue::Copy)).map(|a| a.album.id.as_str()).collect();
        assert_eq!(copies, ["cd-copy"]);
        assert_eq!(s.albums[3].quality, Some(Quality::HiRes));
    }

    #[test]
    fn a_damaged_version_never_leads() {
        let mut broken = record("broken", "Harbour", &["a", "b"], "flac", 24, 9);
        broken.tracks[0].codec = None;
        let s = shelf(vec![broken, record("mp3", "Harbour", &["a", "b"], "mp3", 0, 5)]);
        assert_eq!(s.albums[0].lead.as_deref(), Some("mp3"));
        assert!(s.albums[0].issues.contains(&Issue::Damaged));
    }

    #[test]
    fn albums_without_a_name_take_their_folders_and_stay_apart() {
        let s = shelf(vec![
            record("Blue Cellar", "[Unknown Album]", &["a"], "flac", 16, 1),
            record("Red Cellar", "[Unknown Album]", &["a"], "flac", 16, 1),
        ]);
        let names: Vec<_> = s.albums.iter().map(|a| (a.album.title.as_str(), a.lead.is_none())).collect();
        assert_eq!(names, [("Blue Cellar", true), ("Red Cellar", true)]);
    }

    #[test]
    fn songs_are_found_without_accents_and_only_once() {
        let s = shelf(vec![
            record("a", "Harbour", &["Morning", "Møre", "Évening"], "flac", 16, 1),
            record("b", "Harbour", &["Morning", "Møre", "Évening"], "mp3", 0, 2),
        ]);
        let ids = |q: &str| s.find_songs(q, 9).songs.into_iter().map(|x| (x.track.album_id, x.index)).collect::<Vec<_>>();
        assert_eq!(ids("evening"), [("a".to_string(), 2)]);
        assert_eq!(ids("morn olafur"), [("a".to_string(), 0)]);
        assert!(ids("olafur").is_empty() && ids(" ").is_empty());
    }

    #[test]
    fn folders_are_shown_inside_the_library() {
        let roots = ["/volume1/Music".to_string(), "D:\\Music".to_string()];
        let f = |files: &[&str]| folder(files.iter().copied(), &roots);
        assert_eq!(f(&["/volume1/Music/A/X/CD1/1.flac", "/volume1/Music/A/X/CD2/1.flac"]), "A/X");
        assert_eq!(f(&["D:\\Music\\A\\1.flac"]), "A");
        assert_eq!(f(&["/volume1/Music/1.flac"]), "");
        assert_eq!(f(&[]), "");
        assert_eq!(name_from("A/X/Disc 2"), Some("X"));
        assert_eq!(name_from(""), None);
    }

    #[test]
    fn genres_are_tidied() {
        let g = |t: &[&str]| genres(&t.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert_eq!(g(&["Électronique, Dance", "Electronic"]), ["Electronic", "Dance"]);
        assert_eq!(g(&["Pop/Rock", "0", "_Live"]), ["Pop/Rock", "Live"]);
    }

    #[test]
    fn it_is_the_same_after_saving() {
        let dir = std::env::temp_dir().join(format!("tonearm-test-{}", std::process::id()));
        let path = dir.join("2.json");
        shelf(vec![record("a", "Harbour", &["a"], "flac", 16, 1)]).library.save(&path).unwrap();
        assert!(Library::load(&path, "s", "2").is_some_and(|l| l.records.len() == 1));
        assert!(Library::load(&path, "another", "2").is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
