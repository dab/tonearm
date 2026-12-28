//! Signing in to Plex and reading a music library. Uses nothing that needs Plex Pass.

use std::net::IpAddr;
use std::time::Duration;

use reqwest::{Client, RequestBuilder, StatusCode};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use url::Url;

const PRODUCT: &str = "Tonearm";
const ACCOUNT: &str = "https://plex.tv/api/v2";
/// How many items to ask for at once.
const PAGE: usize = 1000;
/// How many songs to put into a playlist at once. They travel in the address, which has a limit.
const AT_ONCE: usize = 100;

#[derive(Debug)]
pub enum Error {
    /// The saved sign-in no longer works.
    SignedOut,
    Message(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::SignedOut => f.write_str("Your Plex sign-in has expired. Please sign in again."),
            Error::Message(m) => f.write_str(m),
        }
    }
}

impl From<reqwest::Error> for Error {
    fn from(e: reqwest::Error) -> Self {
        let what = if e.is_timeout() {
            "Plex took too long to answer"
        } else if e.is_connect() {
            "Plex could not be reached"
        } else if e.is_decode() {
            "Plex sent an answer this app does not understand"
        } else {
            "The request to Plex failed"
        };
        Error::Message(what.into())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone, Deserialize)]
pub struct Pin {
    pub id: u64,
    pub code: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Resource {
    pub name: String,
    #[serde(default)]
    pub provides: String,
    pub client_identifier: String,
    pub access_token: Option<String>,
    #[serde(default)]
    pub connections: Vec<Connection>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Connection {
    pub uri: String,
    pub address: String,
    pub port: u16,
    #[serde(default)]
    pub local: bool,
    #[serde(default)]
    pub relay: bool,
}

/// An empty token means the server lets this network in without a sign-in.
#[derive(Debug, Clone)]
pub struct Server {
    pub id: String,
    pub name: String,
    pub base: Url,
    pub token: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Section {
    pub id: String,
    pub name: String,
    /// Goes up whenever something in the library changes.
    pub changed: Option<u64>,
    /// The folders it is made from.
    pub roots: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Artist {
    pub id: String,
    pub name: String,
    pub art: Option<String>,
    pub genres: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Album {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub artist_id: String,
    pub genres: Vec<String>,
    pub year: Option<u32>,
    pub added: u64,
    pub art: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Track {
    pub id: String,
    #[serde(default)]
    pub album_id: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub art: Option<String>,
    pub disc: u32,
    pub number: u32,
    pub seconds: f64,
    pub path: String,
    pub codec: Option<String>,
    pub bits: Option<u32>,
    pub rate: Option<u32>,
    /// In a queue: the listener asked for this one to play next.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub picked: bool,
    /// In a shuffled queue: where this one belongs when the shuffle is undone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub home: Option<usize>,
}

/// A track with the facts about its file that the library needs.
#[derive(Debug, Clone)]
pub struct Listed {
    pub track: Track,
    pub file: String,
    pub size: u64,
    pub bitrate: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Playlist {
    pub id: String,
    pub title: String,
    /// What its maker wrote about it.
    pub about: String,
    /// Smart playlists fill themselves by a rule and cannot be changed by hand.
    pub smart: bool,
    pub songs: usize,
    pub seconds: f64,
    pub art: Option<String>,
}

/// A song's place in a playlist. The same song can be in it twice, so each place has an id.
#[derive(Debug, Clone, Serialize)]
pub struct Entry {
    pub place: Option<u64>,
    pub track: Track,
}

#[derive(Deserialize)]
struct Envelope {
    #[serde(rename = "MediaContainer")]
    container: Container,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Container {
    machine_identifier: Option<String>,
    total_size: Option<usize>,
    #[serde(rename = "Directory")]
    directory: Vec<Directory>,
    #[serde(rename = "Metadata")]
    metadata: Vec<Meta>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Directory {
    key: String,
    title: String,
    #[serde(rename = "type", default)]
    kind: String,
    content_changed_at: Option<u64>,
    #[serde(rename = "Location", default)]
    location: Vec<Location>,
}

#[derive(Deserialize)]
struct Location {
    path: String,
}

#[derive(Deserialize)]
struct Tag {
    tag: String,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Meta {
    rating_key: String,
    title: String,
    parent_rating_key: Option<String>,
    parent_title: Option<String>,
    grandparent_title: Option<String>,
    original_title: Option<String>,
    year: Option<u32>,
    added_at: Option<u64>,
    thumb: Option<String>,
    parent_thumb: Option<String>,
    index: Option<u32>,
    parent_index: Option<u32>,
    duration: Option<f64>,
    summary: String,
    smart: bool,
    composite: Option<String>,
    leaf_count: Option<usize>,
    #[serde(rename = "playlistItemID")]
    playlist_item: Option<u64>,
    #[serde(rename = "Genre")]
    genre: Vec<Tag>,
    #[serde(rename = "Media")]
    media: Vec<Media>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Media {
    audio_codec: Option<String>,
    bitrate: Option<u32>,
    #[serde(rename = "Part")]
    part: Vec<Part>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Part {
    key: String,
    file: String,
    size: u64,
    #[serde(rename = "Stream")]
    stream: Vec<Stream>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct Stream {
    stream_type: u32,
    bit_depth: Option<u32>,
    sampling_rate: Option<u32>,
}

impl Meta {
    fn genres(&mut self) -> Vec<String> {
        std::mem::take(&mut self.genre).into_iter().map(|g| g.tag).collect()
    }

    fn artist(mut self) -> Artist {
        Artist {
            genres: self.genres(),
            id: self.rating_key,
            name: self.title,
            art: self.thumb,
        }
    }

    fn playlist(self) -> Playlist {
        Playlist {
            id: self.rating_key,
            title: self.title,
            about: self.summary,
            smart: self.smart,
            songs: self.leaf_count.unwrap_or(0),
            seconds: self.duration.unwrap_or(0.0) / 1000.0,
            art: self.composite.or(self.thumb),
        }
    }

    fn listed(mut self) -> Option<Listed> {
        self.parent_rating_key.as_ref()?;
        let media = self.media.first_mut()?;
        let bitrate = media.bitrate;
        let part = media.part.first_mut()?;
        let (file, size) = (std::mem::take(&mut part.file), part.size);
        Some(Listed {
            track: self.track()?,
            file,
            size,
            bitrate,
        })
    }

    fn album(mut self) -> Album {
        Album {
            genres: self.genres(),
            artist_id: self.parent_rating_key.unwrap_or_default(),
            id: self.rating_key,
            title: self.title,
            artist: self.parent_title.unwrap_or_default(),
            year: self.year,
            added: self.added_at.unwrap_or(0),
            art: self.thumb,
        }
    }

    fn track(self) -> Option<Track> {
        let media = self.media.into_iter().next()?;
        let part = media.part.into_iter().next()?;
        if !part.key.starts_with('/') {
            return None;
        }
        let audio = part.stream.iter().find(|s| s.stream_type == 2);
        Some(Track {
            id: self.rating_key,
            album_id: self.parent_rating_key.unwrap_or_default(),
            title: self.title,
            artist: self.original_title.or(self.grandparent_title).unwrap_or_default(),
            album: self.parent_title.unwrap_or_default(),
            art: self.thumb.or(self.parent_thumb),
            disc: self.parent_index.unwrap_or(1),
            number: self.index.unwrap_or(0),
            seconds: self.duration.unwrap_or(0.0) / 1000.0,
            codec: media.audio_codec,
            bits: audio.and_then(|s| s.bit_depth),
            rate: audio.and_then(|s| s.sampling_rate),
            path: part.key,
            picked: false,
            home: None,
        })
    }
}

fn is_private(address: &str) -> bool {
    match address.parse() {
        Ok(IpAddr::V4(a)) => a.is_private() || a.is_loopback() || a.is_link_local(),
        Ok(IpAddr::V6(a)) => a.is_loopback() || (a.segments()[0] & 0xfe00) == 0xfc00,
        Err(_) => false,
    }
}

/// Addresses to try, best first: encrypted on the local network, plain on the
/// local network (many routers block Plex's local certificates), then remote.
fn routes(connections: &[Connection]) -> Vec<Vec<String>> {
    let https = |c: &&Connection| c.uri.starts_with("https://");
    let uri = |c: &Connection| c.uri.clone();
    let mut tiers = vec![
        connections.iter().filter(|c| c.local && !c.relay).filter(https).map(uri).collect::<Vec<_>>(),
        connections
            .iter()
            .filter(|c| c.local && !c.relay && is_private(&c.address))
            .map(|c| {
                let host = if c.address.contains(':') { format!("[{}]", c.address) } else { c.address.clone() };
                format!("http://{host}:{}", c.port)
            })
            .collect(),
        connections.iter().filter(|c| !c.local && !c.relay).filter(https).map(uri).collect(),
        connections.iter().filter(|c| c.relay).filter(https).map(uri).collect(),
    ];
    tiers.retain(|t| !t.is_empty());
    tiers
}

#[derive(Clone)]
pub struct Plex {
    http: Client,
    client_id: String,
}

impl Plex {
    pub fn new(client_id: String) -> Result<Self> {
        let http = Client::builder()
            .user_agent(PRODUCT)
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(30))
            // The token travels in a header; never let a redirect carry it elsewhere.
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Plex { http, client_id })
    }

    async fn send<T: DeserializeOwned>(&self, request: RequestBuilder, token: Option<&str>) -> Result<T> {
        let mut request = request
            .header("Accept", "application/json")
            .header("X-Plex-Product", PRODUCT)
            .header("X-Plex-Client-Identifier", &self.client_id);
        if let Some(t) = token.filter(|t| !t.is_empty()) {
            request = request.header("X-Plex-Token", t);
        }
        let response = request.send().await?;
        match response.status() {
            s if s.is_success() => understand(&response.bytes().await?),
            StatusCode::UNAUTHORIZED => Err(Error::SignedOut),
            s => Err(Error::Message(format!("Plex answered with an error ({})", s.as_u16()))),
        }
    }

    /// Start a sign-in. The listener approves it on Plex's own page.
    pub async fn new_pin(&self) -> Result<Pin> {
        self.send(self.http.post(format!("{ACCOUNT}/pins")).query(&[("strong", "true")]), None).await
    }

    pub fn sign_in_page(&self, pin: &Pin) -> String {
        let query = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("clientID", &self.client_id)
            .append_pair("code", &pin.code)
            .append_pair("context[device][product]", PRODUCT)
            .finish();
        format!("https://app.plex.tv/auth#?{query}")
    }

    /// The account token, once the sign-in has been approved.
    pub async fn check_pin(&self, pin: &Pin) -> Result<Option<String>> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Answer {
            auth_token: Option<String>,
        }
        let answer: Answer = self
            .send(self.http.get(format!("{ACCOUNT}/pins/{}", pin.id)).query(&[("code", &pin.code)]), None)
            .await?;
        Ok(answer.auth_token.filter(|t| !t.is_empty()))
    }

    /// The name of the account, to show who is signed in.
    pub async fn account(&self, token: &str) -> Result<String> {
        #[derive(Deserialize)]
        #[serde(default)]
        #[derive(Default)]
        struct User {
            username: String,
            email: String,
        }
        let user: User = self.send(self.http.get(format!("{ACCOUNT}/user")), Some(token)).await?;
        Ok(if user.username.is_empty() { user.email } else { user.username })
    }

    pub async fn servers(&self, token: &str) -> Result<Vec<Resource>> {
        let all: Vec<Resource> = self
            .send(
                self.http.get(format!("{ACCOUNT}/resources")).query(&[("includeHttps", "1"), ("includeRelay", "1")]),
                Some(token),
            )
            .await?;
        Ok(all.into_iter().filter(|r| r.provides.split(',').any(|p| p == "server")).collect())
    }

    /// Confirm that this address is the server we expect, without sending the token.
    async fn identify(&self, base: &str, id: &str) -> Option<Url> {
        let request = self.http.get(format!("{base}/identity")).timeout(Duration::from_secs(4));
        let found: Envelope = self.send(request, None).await.ok()?;
        (found.container.machine_identifier.as_deref() == Some(id)).then(|| Url::parse(base).ok())?
    }

    /// A server at a known address that lets this network in without a sign-in.
    /// Gives None if it does want one. Without `id`, whatever server is there will do.
    pub async fn open_server(&self, base: &str, id: Option<&str>, name: &str) -> Result<Option<Server>> {
        let gone = || Error::Message("No Plex server answered at that address".into());
        let request = self.http.get(format!("{base}/identity")).timeout(Duration::from_secs(4));
        let found: Envelope = self.send(request, None).await.map_err(|_| gone())?;
        let found = found.container.machine_identifier.ok_or_else(gone)?;
        if id.is_some_and(|id| id != found) {
            return Err(gone());
        }
        let base = Url::parse(base).map_err(|_| gone())?;
        let server = Server { id: found, name: name.into(), base, token: String::new() };
        match self.read(&server, "/library/sections", &[]).await {
            Ok(_) => Ok(Some(server)),
            Err(Error::SignedOut) => Ok(None),
            Err(e) => Err(e),
        }
    }

    pub async fn connect(&self, resource: &Resource) -> Result<Server> {
        let token = resource.access_token.clone().ok_or(Error::SignedOut)?;
        for tier in routes(&resource.connections) {
            let mut tries = tokio::task::JoinSet::new();
            for base in tier {
                let (plex, id) = (self.clone(), resource.client_identifier.clone());
                tries.spawn(async move { plex.identify(&base, &id).await });
            }
            while let Some(done) = tries.join_next().await {
                if let Ok(Some(base)) = done {
                    return Ok(Server {
                        id: resource.client_identifier.clone(),
                        name: resource.name.clone(),
                        base,
                        token,
                    });
                }
            }
        }
        Err(Error::Message(format!("{} did not answer. Is it switched on and on this network?", resource.name)))
    }

    async fn read(&self, server: &Server, path: &str, query: &[(&str, &str)]) -> Result<Container> {
        let url = server.url(path)?;
        let envelope: Envelope = self.send(self.http.get(url).query(query), Some(&server.token)).await?;
        Ok(envelope.container)
    }

    pub async fn sections(&self, server: &Server) -> Result<Vec<Section>> {
        let found = self.read(server, "/library/sections", &[]).await?;
        Ok(found
            .directory
            .into_iter()
            .filter(|d| d.kind == "artist")
            .map(|d| Section {
                id: d.key,
                name: d.title,
                changed: d.content_changed_at,
                roots: d.location.into_iter().map(|l| l.path).collect(),
            })
            .collect())
    }

    async fn page(&self, server: &Server, section: &str, start: usize, query: &[(&str, &str)]) -> Result<Container> {
        let path = format!("/library/sections/{}/all", number(section)?);
        let (start, size) = (start.to_string(), PAGE.to_string());
        let mut all = vec![("X-Plex-Container-Start", start.as_str()), ("X-Plex-Container-Size", &size)];
        all.extend_from_slice(query);
        self.read(server, &path, &all).await
    }

    async fn all(&self, server: &Server, section: &str, query: &[(&str, &str)]) -> Result<Vec<Meta>> {
        let mut list = Vec::new();
        loop {
            let page = self.page(server, section, list.len(), query).await?;
            let count = page.metadata.len();
            list.extend(page.metadata);
            if count == 0 || list.len() >= page.total_size.unwrap_or(0) {
                return Ok(list);
            }
        }
    }

    /// Every album, ordered by artist and year.
    pub async fn albums(&self, server: &Server, section: &str) -> Result<Vec<Album>> {
        let list = self.all(server, section, &[("type", "9"), ("sort", "artist.titleSort,album.year")]).await?;
        Ok(list.into_iter().map(Meta::album).collect())
    }

    /// Every artist, in alphabetical order.
    pub async fn artists(&self, server: &Server, section: &str) -> Result<Vec<Artist>> {
        let list = self.all(server, section, &[("type", "8"), ("sort", "titleSort")]).await?;
        Ok(list.into_iter().map(Meta::artist).collect())
    }

    /// Every track. This takes a while in a large library, so `progress` is told how
    /// far it is and can end it by returning false.
    pub async fn all_tracks(&self, server: &Server, section: &str, progress: impl Fn(usize, usize) -> bool) -> Result<Vec<Listed>> {
        const QUERY: &[(&str, &str)] = &[
            ("type", "10"),
            ("sort", "id"),
            ("excludeFields", "summary"),
            // The plain listing leaves out bit depth and sample rate.
            ("includeElements", "Stream"),
        ];
        let first = self.page(server, section, 0, QUERY).await?;
        let total = first.total_size.unwrap_or(first.metadata.len());
        let mut read = first.metadata.len();
        let mut list: Vec<Listed> = first.metadata.into_iter().filter_map(Meta::listed).collect();
        let mut starts = (PAGE..total).step_by(PAGE);
        let mut pages = tokio::task::JoinSet::new();
        loop {
            // A few at a time: quick, but the server can still do other things.
            while pages.len() < 4 {
                let Some(start) = starts.next() else { break };
                let (plex, server, section) = (self.clone(), server.clone(), section.to_string());
                pages.spawn(async move { plex.page(&server, &section, start, QUERY).await });
            }
            if !progress(read, total) {
                return Err(Error::Message("Stopped".into()));
            }
            let Some(page) = pages.join_next().await else { break };
            let page = page.map_err(|_| Error::Message("The library could not be read".into()))??;
            read += page.metadata.len();
            list.extend(page.metadata.into_iter().filter_map(Meta::listed));
        }
        if read < total {
            return Err(Error::Message("The library changed while it was being read".into()));
        }
        Ok(list)
    }

    pub async fn tracks(&self, server: &Server, album: &str) -> Result<Vec<Track>> {
        let list = self.read(server, &format!("/library/metadata/{}/children", number(album)?), &[]).await?;
        let ids: Vec<&str> = list.metadata.iter().map(|m| m.rating_key.as_str()).collect();
        // The plain listing leaves out bit depth and sample rate.
        let detailed = if ids.is_empty() {
            None
        } else {
            self.read(server, &format!("/library/metadata/{}", ids.join(",")), &[]).await.ok()
        };
        let mut tracks: Vec<Track> = match detailed {
            Some(d) if d.metadata.len() == list.metadata.len() => d.metadata,
            _ => list.metadata,
        }
        .into_iter()
        .filter_map(Meta::track)
        .collect();
        tracks.sort_by_key(|t| (t.disc, t.number));
        Ok(tracks)
    }

    /// The music playlists, as the server orders them.
    pub async fn playlists(&self, server: &Server) -> Result<Vec<Playlist>> {
        let found = self.read(server, "/playlists", &[("playlistType", "audio")]).await?;
        Ok(found.metadata.into_iter().map(Meta::playlist).collect())
    }

    /// The first `limit` songs of a playlist.
    pub async fn playlist(&self, server: &Server, id: &str, limit: usize) -> Result<Vec<Entry>> {
        let path = format!("/playlists/{}/items", number(id)?);
        let mut list = Vec::new();
        let mut read = 0;
        while read < limit {
            let (start, size) = (read.to_string(), PAGE.min(limit - read).to_string());
            let page = self
                .read(server, &path, &[("X-Plex-Container-Start", &start), ("X-Plex-Container-Size", &size), ("excludeFields", "summary")])
                .await?;
            let count = page.metadata.len();
            read += count;
            list.extend(page.metadata.into_iter().filter_map(|m| Some(Entry { place: m.playlist_item, track: m.track()? })));
            if count == 0 || read >= page.total_size.unwrap_or(0) {
                break;
            }
        }
        Ok(list)
    }

    /// Makes a playlist with these songs. Gives its id.
    pub async fn new_playlist(&self, server: &Server, title: &str, songs: &[String]) -> Result<String> {
        let (first, rest) = songs.split_at(songs.len().min(AT_ONCE));
        let uri = songs_uri(server, first)?;
        let query = [("type", "audio"), ("smart", "0"), ("title", title), ("uri", uri.as_str())];
        let request = self.http.post(server.url("/playlists")?).query(&query);
        let made: Envelope = understand(&self.change(server, request).await?)?;
        let made = made.container.metadata.into_iter().next();
        let id = made.ok_or_else(|| Error::Message("The playlist could not be made".into()))?.rating_key;
        if !rest.is_empty() {
            if let Err(e) = self.add_to_playlist(server, &id, rest).await {
                let _ = self.delete_playlist(server, &id).await; // no half playlist that nobody knows of
                return Err(e);
            }
        }
        Ok(id)
    }

    /// Adds songs to the end of a playlist, in this order.
    pub async fn add_to_playlist(&self, server: &Server, playlist: &str, songs: &[String]) -> Result<()> {
        let url = server.url(&format!("/playlists/{}/items", number(playlist)?))?;
        for some in songs.chunks(AT_ONCE) {
            let request = self.http.put(url.clone()).query(&[("uri", songs_uri(server, some)?)]);
            self.change(server, request).await?;
        }
        Ok(())
    }

    /// Moves a song in a playlist to right after another place, or to the top.
    pub async fn move_in_playlist(&self, server: &Server, playlist: &str, place: u64, after: Option<u64>) -> Result<()> {
        let url = server.url(&format!("/playlists/{}/items/{place}/move", number(playlist)?))?;
        let mut request = self.http.put(url);
        if let Some(after) = after {
            request = request.query(&[("after", after)]);
        }
        self.change(server, request).await.map(drop)
    }

    pub async fn rename_playlist(&self, server: &Server, playlist: &str, title: &str) -> Result<()> {
        let url = server.url(&format!("/playlists/{}", number(playlist)?))?;
        self.change(server, self.http.put(url).query(&[("title", title)])).await.map(drop)
    }

    pub async fn delete_playlist(&self, server: &Server, playlist: &str) -> Result<()> {
        let url = server.url(&format!("/playlists/{}", number(playlist)?))?;
        self.change(server, self.http.delete(url)).await.map(drop)
    }

    pub async fn remove_from_playlist(&self, server: &Server, playlist: &str, place: u64) -> Result<()> {
        let url = server.url(&format!("/playlists/{}/items/{place}", number(playlist)?))?;
        self.change(server, self.http.delete(url)).await.map(drop)
    }

    /// Sends a request that changes something on the server.
    async fn change(&self, server: &Server, request: RequestBuilder) -> Result<Vec<u8>> {
        let response = request
            .header("Accept", "application/json")
            .header("X-Plex-Product", PRODUCT)
            .header("X-Plex-Client-Identifier", &self.client_id)
            .headers(server.headers())
            .send()
            .await?;
        match response.status().as_u16() {
            200..=299 => Ok(response.bytes().await?.to_vec()),
            // Reading still works, so this is no reason to end the connection.
            401 | 403 if server.token.is_empty() => Err(Error::Message(
                "Your server only lets a signed-in account change playlists. You can sign in under Switch account or server.".into(),
            )),
            401 | 403 => Err(Error::Message("This account may not change playlists on this server.".into())),
            s => Err(Error::Message(format!("Plex did not make the change ({s})"))),
        }
    }

    /// Cover art, resized by the server. Returns the content type and the image.
    pub async fn art(&self, server: &Server, path: &str, size: u32) -> Result<(String, Vec<u8>)> {
        if !path.starts_with("/library/") && !path.starts_with("/playlists/") {
            return Err(Error::Message("Not a cover".into()));
        }
        let size = size.clamp(64, 1200).to_string();
        let response = self
            .http
            .get(server.url("/photo/:/transcode")?)
            .query(&[("width", size.as_str()), ("height", &size), ("minSize", "1"), ("url", path)])
            .headers(server.headers())
            .send()
            .await?
            .error_for_status()?;
        let kind = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .filter(|v| v.starts_with("image/"))
            .unwrap_or("image/jpeg")
            .to_string();
        Ok((kind, response.bytes().await?.to_vec()))
    }
}

/// Old file names can hold bytes that are not valid text, and Plex passes them on.
/// One such name must not make a whole answer unreadable.
fn understand<T: DeserializeOwned>(body: &[u8]) -> Result<T> {
    serde_json::from_str(&String::from_utf8_lossy(body)).map_err(|e| {
        eprintln!("Plex sent something unexpected: {e}");
        Error::Message("Plex sent an answer this app does not understand".into())
    })
}

fn songs_uri(server: &Server, songs: &[String]) -> Result<String> {
    if songs.is_empty() {
        return Err(Error::Message("There is nothing to add".into()));
    }
    let ids = songs.iter().map(|s| number(s)).collect::<Result<Vec<_>>>()?.join(",");
    Ok(format!("server://{}/com.plexapp.plugins.library/library/metadata/{ids}", server.id))
}

/// Library ids are numbers. Anything else has no place in a request path.
fn number(id: &str) -> Result<&str> {
    if !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) {
        Ok(id)
    } else {
        Err(Error::Message("Unknown item".into()))
    }
}

/// Turns what a person types ("192.168.1.5", "nas:32400") into a server address.
pub fn typed_address(text: &str) -> Option<String> {
    let text = text.trim().trim_end_matches('/');
    let full = if text.contains("://") { text.to_string() } else { format!("http://{text}") };
    let mut url = Url::parse(&full).ok()?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() {
        return None;
    }
    let default_port = url.port().is_none() && !text.starts_with("https://");
    if default_port {
        url.set_port(Some(32400)).ok()?;
    }
    Some(url.origin().ascii_serialization())
}

impl Server {
    fn headers(&self) -> reqwest::header::HeaderMap {
        let mut h = reqwest::header::HeaderMap::new();
        if let (false, Ok(t)) = (self.token.is_empty(), self.token.parse()) {
            h.insert("X-Plex-Token", t);
        }
        h
    }

    pub fn url(&self, path: &str) -> Result<Url> {
        let url = self.base.join(path).map_err(|_| Error::Message("Bad address".into()))?;
        // `join` lets "//host/x" replace the host; the token must only go to our server.
        if url.origin() == self.base.origin() {
            Ok(url)
        } else {
            Err(Error::Message("Bad address".into()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn connection(uri: &str, address: &str, local: bool, relay: bool) -> Connection {
        Connection { uri: uri.into(), address: address.into(), port: 32400, local, relay }
    }

    #[test]
    fn prefers_the_local_network_and_never_sends_plain_http_outside_it() {
        let tiers = routes(&[
            connection("https://relay.plex.direct:443", "1.2.3.4", false, true),
            connection("https://8-8-8-8.x.plex.direct:32400", "8.8.8.8", false, false),
            connection("https://192-168-1-5.x.plex.direct:32400", "192.168.1.5", true, false),
            connection("http://8.8.4.4:32400", "8.8.4.4", true, false),
        ]);
        assert_eq!(
            tiers,
            vec![
                vec!["https://192-168-1-5.x.plex.direct:32400".to_string()],
                vec!["http://192.168.1.5:32400".to_string()],
                vec!["https://8-8-8-8.x.plex.direct:32400".to_string()],
                vec!["https://relay.plex.direct:443".to_string()],
            ]
        );
    }

    #[test]
    fn a_file_name_in_an_old_encoding_does_no_harm() {
        let body = b"{\"MediaContainer\":{\"Metadata\":[{\"ratingKey\":\"7\",\"title\":\"Espa\xf1ol\"}]}}";
        let answer: Envelope = understand(body).unwrap();
        assert_eq!(answer.container.metadata[0].rating_key, "7");
    }

    #[test]
    fn understands_typed_addresses() {
        for (typed, expected) in [
            (" 192.168.1.5 ", Some("http://192.168.1.5:32400")),
            ("nas.local:1234/", Some("http://nas.local:1234")),
            ("http://192.168.1.5:32400/web/index.html", Some("http://192.168.1.5:32400")),
            ("https://plex.example.com", Some("https://plex.example.com")),
            ("", None),
            ("file:///etc", None),
        ] {
            assert_eq!(typed_address(typed).as_deref(), expected, "{typed}");
        }
    }

    #[test]
    fn the_token_cannot_be_sent_to_another_host() {
        let server = Server {
            id: "a".into(),
            name: "a".into(),
            base: Url::parse("http://192.168.1.5:32400").unwrap(),
            token: "t".into(),
        };
        assert!(server.url("/library/parts/1/2/file.flac").is_ok());
        assert!(server.url("//evil.example/x").is_err());
        assert!(server.url("https://evil.example/x").is_err());
    }
}
