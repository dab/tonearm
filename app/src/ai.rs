//! Lets AI apps on this computer look through the library, fill the queue and make new playlists, once
//! the listener has switched it on. They come through a pipe of this user, by way of the link program;
//! nothing listens on the network. They get no volume, output or file, no address or sign-in, and no way
//! to change or delete a playlist.

use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tonearm_core::ask::{self, Wanted};
use tonearm_core::library::Shelf;
use tonearm_core::plex::Track;

use crate::{add, lock, named, random, replace, undo, App, Fail};

const MOST_SONGS: usize = 200;
const LONGEST_TITLE: usize = 100;

#[derive(Deserialize)]
struct Request {
    #[serde(default)]
    client: String,
    tool: String,
    #[serde(default)]
    arguments: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Albums {
    albums: Vec<String>,
}

#[derive(Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Where {
    #[default]
    End,
    Next,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Songs {
    ids: Vec<String>,
    #[serde(default, rename = "where")]
    place: Where,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewPlaylist {
    title: String,
    ids: Vec<String>,
}

/// Starts or stops listening for AI apps.
pub fn listen(handle: &AppHandle, on: bool) {
    let app = handle.state::<App>();
    let mut open = lock(&app.ai);
    if let Some(old) = open.take() {
        old.abort();
    }
    if on {
        let handle = handle.clone();
        *open = Some(tauri::async_runtime::spawn(async move {
            // The last listener may still be on its way out.
            loop {
                if let Err(e) = doors(&handle).await {
                    eprintln!("AI apps cannot connect: {e}");
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        }));
    }
}

#[cfg(windows)]
async fn doors(handle: &AppHandle) -> std::io::Result<()> {
    use tokio::net::windows::named_pipe::ServerOptions;
    let address = tonearm_link::address(cfg!(debug_assertions));
    // Others may not open a pipe of the same name beside ours, and only this user may write to it.
    let mut door = ServerOptions::new().first_pipe_instance(true).create(&address)?;
    loop {
        door.connect().await?;
        let next = ServerOptions::new().create(&address)?;
        let guest = std::mem::replace(&mut door, next);
        tauri::async_runtime::spawn(serve(handle.clone(), guest));
    }
}

#[cfg(unix)]
async fn doors(handle: &AppHandle) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let address = tonearm_link::address(cfg!(debug_assertions));
    let _ = std::fs::remove_file(&address);
    let door = tokio::net::UnixListener::bind(&address)?;
    std::fs::set_permissions(&address, std::fs::Permissions::from_mode(0o600))?;
    loop {
        let (guest, _) = door.accept().await?;
        tauri::async_runtime::spawn(serve(handle.clone(), guest));
    }
}

/// One question and one answer, each on a line.
async fn serve(handle: AppHandle, guest: impl AsyncRead + AsyncWrite + Unpin) {
    let (read, mut write) = tokio::io::split(guest);
    let mut line = String::new();
    let mut read = BufReader::new(read.take(tonearm_link::MOST));
    let asked = read.read_line(&mut line);
    if !matches!(tokio::time::timeout(Duration::from_secs(5), asked).await, Ok(Ok(n)) if n > 0) {
        return;
    }
    let reply = match serde_json::from_str::<Request>(&line) {
        Ok(request) => tauri::async_runtime::spawn_blocking(move || answer(&handle, request))
            .await
            .unwrap_or_else(|_| Err("Something went wrong in Tonearm.".into())),
        Err(_) => Err("This request cannot be read.".into()),
    };
    let reply = match reply {
        Ok(v) => json!({ "ok": true, "text": v.to_string() }),
        Err(text) => json!({ "ok": false, "text": text }),
    };
    let _ = write.write_all(format!("{reply}\n").as_bytes()).await;
    let _ = write.flush().await;
    let _ = write.shutdown().await;
}

fn read<T: serde::de::DeserializeOwned>(arguments: Value) -> Result<T, String> {
    serde_json::from_value(arguments).map_err(|e| format!("The arguments do not fit: {e}"))
}

fn answer(handle: &AppHandle, request: Request) -> Result<Value, String> {
    let app = handle.state::<App>();
    // Asked each time, for a guest who came in before it was switched off.
    if !lock(&app.settings).ai {
        return Err("The listener has switched this off in Tonearm's menu.".into());
    }
    let shelf = || -> Result<Arc<Shelf>, String> {
        let shelf = lock(&app.shelf).clone().ok_or("Tonearm has no library open yet. Ask the listener to connect to the Plex server first.")?;
        if !shelf.library.complete {
            return Err("Tonearm is still reading the library. Try again in a minute.".into());
        }
        Ok(shelf)
    };
    let who = if request.client.to_lowercase().contains("claude") { "Claude" } else { "An AI app" };
    // The page shows what changed and offers the way back.
    let tell = |text: String| {
        let _ = handle.emit("queue", text);
    };
    match request.tool.as_str() {
        "library_overview" => Ok(shelf()?.overview()),
        "search_library" => Ok(shelf()?.search(&read::<Wanted>(request.arguments)?, random)),
        "album_songs" => {
            let ids = read::<Albums>(request.arguments)?.albums;
            if ids.is_empty() || ids.len() > 10 {
                return Err("Ask for 1 to 10 albums at a time.".into());
            }
            Ok(shelf()?.albums_with_songs(&ids))
        }
        "now_playing" => Ok(now(&app)),
        "add_to_queue" | "replace_queue" => {
            let new = request.tool == "replace_queue";
            let songs: Songs = read(request.arguments)?;
            let (tracks, missing) = owned(&*shelf()?, &songs.ids)?;
            let (count, length) = (tracks.len(), ask::length(&tracks));
            let some = if count == 1 { format!("“{}”", tracks[0].title) } else { format!("{count} songs") };
            let failed = |_| String::from("Tonearm could not change the queue.");
            if new {
                replace(&app, tracks, 0, false, true).map_err(failed)?;
                tell(format!("{who} started a new queue with {some}."));
            } else {
                add(&app, tracks, songs.place == Where::Next, true).map_err(failed)?;
                tell(format!("{who} added {some} {}.", if songs.place == Where::Next { "to play next" } else { "to the queue" }));
            }
            let mut done = now(&app);
            done["added"] = json!({ "songs": count, "minutes": length });
            if !missing.is_empty() {
                done["not_found"] = json!(missing);
            }
            Ok(done)
        }
        "create_playlist" => {
            let new: NewPlaylist = read(request.arguments)?;
            let title = new.title.split_whitespace().collect::<Vec<_>>().join(" ");
            let title = named(&title).map_err(|e| e.message)?;
            if title.chars().count() > LONGEST_TITLE {
                return Err(format!("Give a title of at most {LONGEST_TITLE} characters."));
            }
            let (tracks, missing) = owned(&*shelf()?, &new.ids)?;
            let failed = |e: Fail| {
                eprintln!("An AI app could not make a playlist: {}", e.message);
                String::from("The Plex server did not make the playlist. Ask the listener to look at Tonearm.")
            };
            let server = app.current().map_err(failed)?;
            let songs: Vec<String> = tracks.iter().map(|t| t.id.clone()).collect();
            // A second one of the same name would be hard to tell apart, and may only be the same request again.
            let there = tauri::async_runtime::block_on(app.plex.playlists(&server)).map_err(|e| failed(e.into()))?;
            if there.iter().any(|p| p.title.to_lowercase() == title.to_lowercase()) {
                return Err("There is a playlist with this title already, so nothing was made. Playlists that exist cannot be changed from here; choose another title.".into());
            }
            let id = tauri::async_runtime::block_on(app.plex.new_playlist(&server, title, &songs)).map_err(|e| failed(e.into()))?;
            let count = if songs.len() == 1 { "1 song".into() } else { format!("{} songs", songs.len()) };
            let _ = handle.emit("playlist", json!({ "id": id, "text": format!("{who} made the playlist “{title}” with {count}.") }));
            let mut done = json!({ "playlist": title, "songs": songs.len(), "minutes": ask::length(&tracks) });
            if !missing.is_empty() {
                done["not_found"] = json!(missing);
            }
            Ok(done)
        }
        "undo_queue_change" => {
            if lock(&app.queue).by_ai == 0 {
                return Err("There is no change of yours to undo, or the listener has changed the queue since.".into());
            }
            undo(&app).map_err(|_| String::from("Tonearm could not undo this."))?;
            tell(format!("{who} took back its last change."));
            Ok(now(&app))
        }
        _ => Err("This version of Tonearm does not know that tool.".into()),
    }
}

/// The songs of these ids, and the ids that are not in the library.
fn owned(shelf: &Shelf, ids: &[String]) -> Result<(Vec<Track>, Vec<String>), String> {
    if ids.is_empty() || ids.len() > MOST_SONGS {
        return Err(format!("Give 1 to {MOST_SONGS} ids."));
    }
    let (tracks, missing) = shelf.by_ids(ids);
    if tracks.is_empty() {
        return Err("None of these ids is in the library, so nothing was changed. Use ids from search_library.".into());
    }
    if tracks.len() > MOST_SONGS {
        return Err(format!("That is {} songs. At most {MOST_SONGS} at a time, so nothing was changed.", tracks.len()));
    }
    Ok((tracks, missing))
}

/// What plays and what comes next, as the listener sees it.
fn now(app: &App) -> Value {
    let queue = lock(&app.queue);
    let status = app.engine.status();
    let tracks = &queue.tracks;
    let Some(at) = status.index.filter(|i| *i < tracks.len()) else {
        return json!({ "state": "nothing in the queue" });
    };
    let next: &[Track] = &tracks[at + 1..];
    json!({
        "state": if status.playing { "playing" } else { "paused" },
        "song": ask::brief(&tracks[at]),
        "minutes_in": (status.position / 6.0).round() / 10.0,
        "next": next.iter().take(50).map(ask::brief).collect::<Vec<_>>(),
        "songs_next": next.len(),
        "minutes_next": ask::length(next),
    })
}
