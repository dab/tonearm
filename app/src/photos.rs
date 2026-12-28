//! The listener's own photos, for the visualizer Drift. They come from one folder that the listener
//! chose, are only read, and stay on this computer. The page asks for them by number.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::{lock, settings, App, Reply};

/// What every web view can show. No RAW files and no HEIC.
const KINDS: [&str; 4] = ["jpg", "jpeg", "png", "webp"];
const MOST: usize = 50_000;
/// Larger files are not photos to look at, and would fill the memory.
const LARGEST: u64 = 100 << 20;

/// The photos of a folder, in the order of their names.
#[derive(Default)]
pub struct Photos {
    folder: PathBuf,
    files: Vec<PathBuf>,
}

#[derive(Serialize)]
pub struct Found {
    folder: String,
    count: usize,
    /// Where another folder begins. Photos of one folder belong together.
    parts: Vec<usize>,
}

impl Photos {
    fn read(folder: &Path) -> Self {
        let (mut files, mut todo) = (Vec::new(), vec![folder.to_path_buf()]);
        while let Some(dir) = todo.pop() {
            for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                // Hidden ones too: macOS leaves a "._" file beside each photo on a card.
                if entry.file_name().to_string_lossy().starts_with('.') {
                    continue;
                }
                // A link is not followed, or a folder could hold itself.
                match entry.file_type() {
                    Ok(t) if t.is_dir() => todo.push(entry.path()),
                    Ok(t) if t.is_file() && is_photo(&entry.path()) => files.push(entry.path()),
                    _ => {}
                }
            }
            if files.len() >= MOST {
                break;
            }
        }
        files.truncate(MOST);
        files.sort_by_cached_key(|f| (f.parent().map(natural), natural(f)));
        Photos { folder: folder.into(), files }
    }

    fn found(&self) -> Found {
        let starts = |i: &usize| *i == 0 || self.files[*i].parent() != self.files[*i - 1].parent();
        Found {
            folder: self.folder.file_name().unwrap_or(self.folder.as_os_str()).to_string_lossy().into_owned(),
            count: self.files.len(),
            parts: (0..self.files.len()).filter(starts).collect(),
        }
    }
}

fn is_photo(file: &Path) -> bool {
    file.extension().is_some_and(|e| KINDS.iter().any(|k| e.eq_ignore_ascii_case(k)))
}

/// Sorts "2.jpg" before "10.jpg": numbers are filled up with zeros.
fn natural(path: &Path) -> String {
    let (mut out, mut number) = (String::new(), String::new());
    for c in path.to_string_lossy().to_lowercase().chars().chain(['\0']) {
        if c.is_ascii_digit() {
            number.push(c);
            continue;
        }
        if !number.is_empty() {
            out.push_str(&format!("{number:0>20}"));
            number.clear();
        }
        out.push(c);
    }
    out
}

/// The photos in use. With `choose` the listener picks the folder first; None when nothing was picked.
#[tauri::command]
pub async fn photos(handle: AppHandle, app: State<'_, App>, choose: bool) -> Reply<Option<Found>> {
    let folder = if choose { pick(&handle).await? } else { lock(&app.settings).photos.clone() };
    let Some(folder) = folder else { return Ok(None) };
    let known = lock(&app.photos).clone();
    let photos = if !choose && known.folder == folder && !known.files.is_empty() {
        known
    } else {
        // A folder on a NAS can take a while.
        let from = folder.clone();
        Arc::new(tauri::async_runtime::spawn_blocking(move || Photos::read(&from)).await.map_err(|e| e.to_string())?)
    };
    let found = photos.found();
    // A folder without photos does not take the place of a good one.
    if found.count > 0 {
        *lock(&app.photos) = photos;
        if choose {
            let mut s = lock(&app.settings);
            s.photos = Some(folder);
            s.save();
        }
    }
    Ok(Some(found))
}

/// One photo as it is in its file.
#[tauri::command(async)]
pub fn photo(app: State<'_, App>, number: usize) -> Reply<tauri::ipc::Response> {
    let photos = lock(&app.photos).clone();
    let file = photos.files.get(number).ok_or_else(|| "There is no such photo".to_string())?;
    let read = || -> std::io::Result<Vec<u8>> {
        if std::fs::metadata(file)?.len() > LARGEST {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
        std::fs::read(file)
    };
    Ok(tauri::ipc::Response::new(read().map_err(|e| e.to_string())?))
}

/// The system's own window to choose a folder in.
async fn pick(handle: &AppHandle) -> Result<Option<PathBuf>, String> {
    // The page tests cannot steer that window, so there it stands for a folder of theirs.
    if let Some(dir) = settings::test_dir() {
        return Ok(Some(dir.join("photos")));
    }
    use tauri::Manager;
    let window = handle.get_webview_window("main");
    let (tell, told) = tokio::sync::oneshot::channel();
    // macOS opens windows only from the main thread.
    handle
        .run_on_main_thread(move || {
            let mut dialog = rfd::AsyncFileDialog::new().set_title("Choose a folder with photos");
            if let Some(w) = &window {
                dialog = dialog.set_parent(w);
            }
            let _ = tell.send(dialog.pick_folder());
        })
        .map_err(|e| e.to_string())?;
    Ok(told.await.map_err(|e| e.to_string())?.await.map(|f| f.path().to_path_buf()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn photos_are_found_in_all_folders_and_nothing_else_is() {
        let dir = std::env::temp_dir().join(format!("tonearm-{}", uuid::Uuid::new_v4()));
        for f in ["b/10.JPG", "b/2.jpg", "b/._2.jpg", "b/notes.txt", "a/x.png", "a/film.mov", ".hidden/no.jpg", "top.webp"] {
            let f = dir.join(f);
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::write(f, "x").unwrap();
        }
        let p = Photos::read(&dir);
        let names: Vec<_> = p.files.iter().map(|f| f.strip_prefix(&dir).unwrap().to_string_lossy().replace('\\', "/")).collect();
        assert_eq!(names, ["top.webp", "a/x.png", "b/2.jpg", "b/10.JPG"]);
        assert_eq!(p.found().parts, [0, 1, 2]);
        assert_eq!(Photos::read(&dir.join("gone")).found().count, 0);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
