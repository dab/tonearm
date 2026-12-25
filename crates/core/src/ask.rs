//! The library in words short enough for an AI app: what is there, never where it is stored.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::library::{plain, Quality, Shelf, Shown};
use crate::plex::Track;

#[derive(Debug, Default, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum What {
    #[default]
    Albums,
    Songs,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Order {
    Match,
    Random,
    Newest,
    Oldest,
    Added,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Wanted {
    pub what: What,
    pub text: String,
    pub artist: String,
    pub genre: String,
    pub from_year: Option<u32>,
    pub to_year: Option<u32>,
    pub quality: Option<Quality>,
    pub order: Option<Order>,
    pub per_artist: Option<usize>,
    pub limit: Option<usize>,
}

/// Without marks, so that "Don't", "Don’t" and "dont" are the same word, and "AC/DC" is "ac dc".
fn loose(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in plain(text).chars() {
        match c {
            '\'' | '’' | '‘' | '`' | '´' => {}
            c if c.is_alphanumeric() => out.push(c),
            _ => out.push(' '),
        }
    }
    out
}

/// True when every word asked for is there.
fn has(all: &str, words: &[String]) -> bool {
    words.iter().all(|w| all.contains(w))
}

/// How closely a name fits: 0 when every word is there as a whole, 1 when words begin so, 2 when they only contain it.
fn closeness(name: &str, words: &[String]) -> Option<u8> {
    let one = |w: &String| name.split_whitespace().filter_map(|n| if n == w { Some(0) } else if n.starts_with(w.as_str()) { Some(1) } else { n.contains(w.as_str()).then_some(2) }).min();
    words.iter().map(one).try_fold(0, |worst, w| Some(worst.max(w?)))
}

fn words(text: &str) -> Vec<String> {
    loose(text).split_whitespace().map(String::from).collect()
}

fn minutes(seconds: f64) -> f64 {
    (seconds / 6.0).round() / 10.0
}

/// Keeps out what says nothing, to keep answers short.
fn slim(mut v: Value) -> Value {
    if let Some(o) = v.as_object_mut() {
        o.retain(|_, x| !x.is_null() && x.as_array().is_none_or(|a| !a.is_empty()));
    }
    v
}

pub fn length(tracks: &[Track]) -> f64 {
    minutes(tracks.iter().map(|t| t.seconds).sum())
}

/// A song as it stands in the queue, where the library may not know it.
pub fn brief(t: &Track) -> Value {
    json!({ "id": t.id, "title": t.title, "artist": t.artist, "album": t.album, "minutes": minutes(t.seconds) })
}

impl Shelf {
    fn album_for_ai(&self, a: &Shown) -> Value {
        slim(json!({
            "id": a.album.id, "title": a.album.title, "artist": a.album.artist, "year": a.album.year,
            "genres": a.album.genres, "songs": a.tracks, "quality": a.quality,
        }))
    }

    fn song_for_ai(&self, t: &Track, a: &Shown) -> Value {
        let artist = if t.artist.is_empty() { &a.album.artist } else { &t.artist };
        slim(json!({
            "id": t.id, "title": t.title, "artist": artist, "album": a.album.title,
            "year": a.album.year, "minutes": minutes(t.seconds), "quality": a.quality,
        }))
    }

    pub fn overview(&self) -> Value {
        // Only the best version of each album counts, as in the interface.
        let albums: Vec<&Shown> = self.albums.iter().filter(|a| a.lead.is_none()).collect();
        let (mut genres, mut decades) = (HashMap::<&str, usize>::new(), BTreeMap::<String, usize>::new());
        for a in &albums {
            for g in a.album.genres.iter().collect::<HashSet<_>>() {
                *genres.entry(g).or_default() += 1;
            }
            if let Some(y) = a.album.year {
                *decades.entry(format!("{}s", y / 10 * 10)).or_default() += 1;
            }
        }
        let mut genres: Vec<_> = genres.into_iter().collect();
        genres.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
        let genres: serde_json::Map<String, Value> = genres.into_iter().take(80).map(|(g, n)| (g.to_string(), n.into())).collect();
        let mut new = albums.clone();
        new.sort_by_key(|a| std::cmp::Reverse(a.album.added));
        json!({
            "albums": albums.len(), "songs": self.songs.len(), "artists": self.artists().len(),
            "hi_res_albums": albums.iter().filter(|a| a.quality == Some(Quality::HiRes)).count(),
            "albums_without_genre": albums.iter().filter(|a| a.album.genres.is_empty()).count(),
            "albums_per_genre": genres, "albums_per_decade": decades,
            "newest_additions": new.iter().take(10).map(|a| self.album_for_ai(a)).collect::<Vec<_>>(),
        })
    }

    pub fn search(&self, w: &Wanted, mut random: impl FnMut(usize) -> usize) -> Value {
        let (text, artist, genre) = (words(&w.text), words(&w.artist), words(&w.genre));
        let fits = |a: &Shown| {
            a.lead.is_none()
                && a.album.year.map_or(w.from_year.is_none() && w.to_year.is_none(), |y| {
                    w.from_year.is_none_or(|f| y >= f) && w.to_year.is_none_or(|t| y <= t)
                })
                && w.quality.is_none_or(|q| a.quality >= Some(q))
                && (genre.is_empty() || a.album.genres.iter().any(|g| has(&loose(g), &genre)))
        };
        // "Gas" is Gas when there is such an artist, and Club des Belugas only when there is none.
        // The whole library decides, so that a filter by year does not let another in.
        let nearest = if artist.is_empty() {
            Some(0)
        } else {
            let names: HashSet<&str> = self.library.records.iter().flat_map(|r| r.tracks.iter().map(|t| t.artist.as_str()).chain([r.album.artist.as_str()])).collect();
            names.into_iter().filter_map(|n| closeness(&loose(n), &artist)).min()
        };
        let is_artist = |name: &str| closeness(name, &artist).is_some_and(|c| Some(c) <= nearest);
        // Each find: how well it fits, its record, its song when songs are asked for, and whose it is.
        let rank = |name: &str, all: &str| {
            if text.is_empty() || name.split_whitespace().eq(&text) {
                0
            } else if closeness(name, &text) == Some(0) {
                1
            } else if closeness(all, &text) == Some(0) {
                2
            } else {
                3
            }
        };
        let mut names = Vec::new();
        let mut found: Vec<(u8, usize, usize, String)> = Vec::new();
        for (i, (a, r)) in self.albums.iter().zip(&self.library.records).enumerate().filter(|(_, (a, _))| fits(a)) {
            let (title, by) = (loose(&a.album.title), loose(&a.album.artist));
            if w.what == What::Albums {
                let all = format!("{title}\n{by}");
                // An album filed under another name is still theirs when most of its songs are.
                let theirs = || r.tracks.iter().filter(|t| is_artist(&loose(&t.artist))).count() * 2 > r.tracks.len();
                if (is_artist(&by) || theirs()) && has(&all, &text) {
                    found.push((rank(&title, &all), i, 0, by));
                }
                continue;
            }
            for (j, t) in r.tracks.iter().enumerate().filter(|(_, t)| t.seconds >= 1.0) {
                let who = if t.artist.is_empty() { by.clone() } else { loose(&t.artist) };
                if !(is_artist(&who) || is_artist(&by)) {
                    continue;
                }
                let name = loose(&t.title);
                let all = format!("{name}\n{who}\n{by}\n{title}");
                if has(&all, &text) {
                    found.push((rank(&name, &all), i, j, who));
                    names.push(name);
                }
            }
        }
        // A song that is on several albums is told once, from the one that sounds best.
        if w.what == What::Songs {
            let mut best = HashMap::<(&str, &str), usize>::new();
            for (k, f) in found.iter().enumerate() {
                let b = best.entry((&f.3, &names[k])).or_insert(k);
                if self.albums[f.1].quality > self.albums[found[*b].1].quality {
                    *b = k;
                }
            }
            let keep: HashSet<usize> = best.into_values().collect();
            let mut k = 0;
            found.retain(|_| {
                k += 1;
                keep.contains(&(k - 1))
            });
        }
        let total = found.len();
        // Mixed in any case: among equals the alphabet must not decide.
        (1..found.len()).rev().for_each(|k| found.swap(k, random(k + 1)));
        let order = w.order.unwrap_or(if text.is_empty() { Order::Random } else { Order::Match });
        let year = |i: usize| self.albums[i].album.year;
        match order {
            Order::Match => found.sort_by_key(|f| f.0),
            Order::Random => {}
            Order::Newest => found.sort_by_key(|f| std::cmp::Reverse(year(f.1))),
            Order::Oldest => found.sort_by_key(|f| (year(f.1).is_none(), year(f.1))),
            Order::Added => found.sort_by_key(|f| std::cmp::Reverse(self.albums[f.1].album.added)),
        }
        let mut count = HashMap::<String, usize>::new();
        found.retain(|f| {
            let n = count.entry(f.3.clone()).or_default();
            *n += 1;
            w.per_artist.is_none_or(|most| *n <= most.max(1))
        });
        let limit = w.limit.unwrap_or(20).clamp(1, 100);
        let list: Vec<Value> = found
            .iter()
            .take(limit)
            .map(|f| match w.what {
                What::Albums => self.album_for_ai(&self.albums[f.1]),
                What::Songs => self.song_for_ai(&self.library.records[f.1].tracks[f.2], &self.albums[f.1]),
            })
            .collect();
        let mut out = json!({ "total": total, "found": list });
        if total == 0 {
            out["hint"] = "Nothing in the library matches all of this. Try fewer words, only the artist, or no genre: many albums have none.".into();
        } else if nearest != Some(0) {
            out["note"] = "No artist here has this name. These names only contain a part of it, so check them before you use one.".into();
        }
        out
    }

    pub fn albums_with_songs(&self, ids: &[String]) -> Value {
        let mut missing = Vec::new();
        let list: Vec<Value> = ids
            .iter()
            .filter_map(|id| {
                let Some((r, a)) = self.records.get(id).map(|&i| (&self.library.records[i], &self.albums[i])) else {
                    missing.push(id);
                    return None;
                };
                let mut v = self.album_for_ai(a);
                v["songs"] = r.tracks.iter().map(|t| json!({ "id": t.id, "title": t.title, "artist": t.artist, "minutes": minutes(t.seconds) })).collect();
                v["minutes"] = length(&r.tracks).into();
                Some(v)
            })
            .collect();
        slim(json!({ "albums": list, "not_found": missing }))
    }

    /// The songs behind these ids, whole albums included, in the order asked; and the ids nobody knows.
    pub fn by_ids(&self, ids: &[String]) -> (Vec<Track>, Vec<String>) {
        let wanted: HashSet<&str> = ids.iter().map(String::as_str).collect();
        let songs: HashMap<&str, &Track> =
            self.library.records.iter().flat_map(|r| &r.tracks).filter(|t| wanted.contains(t.id.as_str())).map(|t| (t.id.as_str(), t)).collect();
        let (mut tracks, mut missing) = (Vec::new(), Vec::new());
        for id in ids {
            if let Some(t) = songs.get(id.as_str()) {
                tracks.push((*t).clone());
            } else if let Some(list) = self.records.get(id).map(|&i| &self.library.records[i].tracks).filter(|l| !l.is_empty()) {
                tracks.extend(list.iter().cloned());
            } else {
                missing.push(id.clone());
            }
        }
        (tracks, missing)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::{record, shelf};

    fn owned() -> Shelf {
        let mut a = record("1", "Don’t Look Back", &["Dawn", "Dusk"], "flac", 24, 1);
        a.album.year = Some(1965);
        a.album.genres = vec!["Jazz".into()];
        a.album.artist = "Nina AC/DC".into();
        let b = record("2", "Harbour", &["Dawn"], "mp3", 0, 2);
        let c = record("3", "Harbour", &["Dawn"], "flac", 16, 3); // the same album, better
        shelf(vec![a, b, c])
    }

    fn ids(v: &Value) -> Vec<&str> {
        let mut ids: Vec<&str> = v["found"].as_array().unwrap().iter().map(|x| x["id"].as_str().unwrap()).collect();
        ids.sort();
        ids
    }

    fn find(w: Value) -> Value {
        owned().search(&serde_json::from_value(w).unwrap(), |_| 0)
    }

    #[test]
    fn marks_and_accents_do_not_matter() {
        assert_eq!(ids(&find(json!({ "text": "dont look" }))), ["1"]);
        assert_eq!(ids(&find(json!({ "artist": "ac dc" }))), ["1"]);
        assert_eq!(ids(&find(json!({ "artist": "olafur", "what": "songs", "order": "match" }))), ["1-Dawn", "1-Dusk"]);
    }

    #[test]
    fn filters_all_count_and_the_best_version_stands_for_all() {
        assert_eq!(ids(&find(json!({ "text": "harbour" }))), ["3"]);
        assert_eq!(ids(&find(json!({ "quality": "hi-res" }))), ["1"]);
        assert_eq!(ids(&find(json!({ "genre": "jazz", "from_year": 1960, "to_year": 1969 }))), ["1"]);
        // An album without a year is not in any period.
        assert_eq!(ids(&find(json!({ "from_year": 1900 }))), ["1"]);
        assert_eq!(find(json!({ "what": "songs", "text": "dawn", "per_artist": 1 }))["found"].as_array().unwrap().len(), 1);
        assert!(find(json!({ "genre": "polka" }))["hint"].is_string());
    }

    fn by_artists(find: Value) -> Value {
        let by = |id: &str, artist: &str, title: &str| {
            let mut r = record(id, title, &["Dawn"], "flac", 16, 1);
            r.album.artist = artist.into();
            r.tracks[0].artist = artist.into();
            r
        };
        let all = vec![by("1", "Club des Belugas", "Swop"), by("2", "Gas", "Pop"), by("3", "Lee Fields & the Expressions", "My World"), by("4", "Gas & Water", "Pipes")];
        shelf(all).search(&serde_json::from_value(find).unwrap(), |_| 0)
    }

    #[test]
    fn a_whole_name_wins_over_a_part_of_another() {
        for what in ["albums", "songs"] {
            let v = by_artists(json!({ "what": what, "artist": "gas" }));
            assert_eq!((v["total"].as_u64(), v["note"].is_null()), (Some(2), true), "{v}");
            assert!(!v.to_string().contains("Belugas"), "{v}");
        }
        // The artist is there, only not from that time: no other takes the place.
        assert_eq!(by_artists(json!({ "artist": "gas", "from_year": 1990 }))["total"], 0);
        // By text, whole words come first.
        let v = by_artists(json!({ "text": "gas" }));
        assert_eq!((v["total"].as_u64(), v["found"][2]["id"].as_str()), (Some(3), Some("1")), "{v}");
    }

    #[test]
    fn an_album_is_found_by_who_plays_on_most_of_it() {
        let mut other_name = record("1", "November", &["Dawn", "Dusk"], "flac", 16, 1);
        let mut mixed = record("2", "Mixed", &["Rain", "Snow", "Hail"], "flac", 16, 1);
        other_name.tracks.iter_mut().for_each(|t| t.artist = "Gas".into());
        mixed.tracks[0].artist = "Gas".into();
        let v = shelf(vec![other_name, mixed]).search(&serde_json::from_value(json!({ "artist": "gas" })).unwrap(), |_| 0);
        assert_eq!(ids(&v), ["1"]);
    }

    #[test]
    fn a_part_of_a_name_still_finds_it_and_says_so() {
        let v = by_artists(json!({ "artist": "belug" }));
        assert_eq!(ids(&v), ["1"]);
        assert!(v["note"].is_string());
        let v = by_artists(json!({ "artist": "The Field" }));
        assert_eq!(ids(&v), ["3"]);
        assert!(v["note"].is_string());
    }

    #[test]
    fn a_song_on_two_albums_is_told_once_from_the_better_one() {
        let s = shelf(vec![record("best-of", "Best Of", &["Dawn"], "mp3", 0, 1), record("first", "First", &["Dawn", "Dusk"], "flac", 24, 2)]);
        let v = s.search(&serde_json::from_value(json!({ "what": "songs" })).unwrap(), |_| 0);
        assert_eq!((ids(&v), v["total"].as_u64()), (vec!["first-Dawn", "first-Dusk"], Some(2)));
    }

    #[test]
    fn songs_and_whole_albums_by_id_and_nothing_made_up() {
        let ask = |l: &[&str]| owned().by_ids(&l.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        let (tracks, missing) = ask(&["1-Dusk", "3", "invented", "1"]);
        assert_eq!(tracks.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["1-Dusk", "3-Dawn", "1-Dawn", "1-Dusk"]);
        assert_eq!(missing, ["invented"]);
    }

    #[test]
    fn says_nothing_about_where_things_are() {
        let s = owned();
        let all = [s.overview(), s.search(&Wanted::default(), |_| 0), s.search(&Wanted { what: What::Songs, ..Default::default() }, |_| 0), s.albums_with_songs(&["1".into()])];
        for v in all {
            let t = v.to_string();
            assert!(!t.contains("Shop") && !t.contains("/library") && !t.contains("path") && !t.contains("folder"), "{t}");
        }
        assert_eq!(s.overview()["albums"], 2);
    }
}
