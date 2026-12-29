//! What the app remembers between runs. The Plex token is not in this file:
//! it lives in the system's own password store. Some Linux systems have none, such as a Steam Deck in
//! Gaming Mode; there it is kept in a file of its own that only this user can read.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tonearm_core::engine::{Profile, Repeat, SYSTEM_DEVICE};
use tonearm_core::eq::Eq;

use crate::window::Place;

/// A server on this network that is used without a Plex account.
#[derive(Clone, Serialize, Deserialize)]
pub struct Local {
    pub id: String,
    pub name: String,
    pub base: String,
}

#[derive(Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub client_id: String,
    /// Set when used without an account; then no sign-in is needed or kept.
    pub local: Option<Local>,
    pub server: Option<String>,
    pub section: Option<String>,
    pub device: String,
    pub profiles: HashMap<String, Profile>,
    /// Headphones and loudspeakers need different ones, so each device keeps its own.
    pub equalizers: HashMap<String, Eq>,
    pub repeat: Repeat,
    /// AI apps on this computer may use the library and the queue.
    pub ai: bool,
    /// The folder with the photos for the visualizer Drift.
    pub photos: Option<PathBuf>,
    pub window: Option<Place>,
    #[serde(skip)]
    path: PathBuf,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            client_id: uuid::Uuid::new_v4().to_string(),
            local: None,
            server: None,
            section: None,
            device: SYSTEM_DEVICE.into(),
            profiles: HashMap::new(),
            equalizers: HashMap::new(),
            repeat: Repeat::Off,
            ai: false,
            photos: None,
            window: None,
            path: PathBuf::new(),
        }
    }
}

impl Settings {
    pub fn load(dir: &Path) -> Self {
        let path = dir.join(if cfg!(debug_assertions) {
            "settings.dev.json"
        } else {
            "settings.json"
        });
        let mut s: Settings = std::fs::read(&path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        s.path = path;
        s.save(); // keeps a newly made client id
        s
    }

    pub fn save(&self) {
        let write = || -> std::io::Result<()> {
            if let Some(dir) = self.path.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let temp = self.path.with_extension("tmp");
            std::fs::write(&temp, serde_json::to_vec_pretty(self)?)?;
            std::fs::rename(&temp, &self.path)
        };
        if let Err(e) = write() {
            eprintln!("Settings could not be saved: {e}");
        }
    }

    pub fn profile(&self, device: &str) -> Profile {
        self.profiles.get(device).copied().unwrap_or_default()
    }

    pub fn equalizer(&self, device: &str) -> Eq {
        self.equalizers.get(device).cloned().unwrap_or_default()
    }
}

/// The page tests give a development build an empty folder for everything it keeps, so that they
/// never touch what a developer has there.
pub fn test_dir() -> Option<PathBuf> {
    if cfg!(debug_assertions) { std::env::var_os("TONEARM_TEST_DIR").map(Into::into) } else { None }
}

/// Development builds keep their own sign-in, so testing never touches the real one.
fn entry() -> Result<keyring::Entry, keyring::Error> {
    if test_dir().is_some() {
        return Err(keyring::Error::NoEntry);
    }
    let service = if cfg!(debug_assertions) {
        "app.tonearm.player.dev"
    } else {
        "app.tonearm.player"
    };
    keyring::Entry::new(service, "plex")
}

pub fn token(dir: &Path) -> Option<String> {
    entry().and_then(|e| e.get_password()).ok().or_else(|| kept::read(dir))
}

pub fn set_token(dir: &Path, token: &str) -> Result<(), String> {
    match entry().and_then(|e| e.set_password(token)) {
        Ok(()) => {
            kept::remove(dir);
            Ok(())
        }
        Err(e) => kept::write(dir, token).map_err(|_| e.to_string()),
    }
}

pub fn forget_token(dir: &Path) {
    let _ = entry().and_then(|e| e.delete_credential());
    kept::remove(dir);
}

#[cfg(target_os = "linux")]
mod kept {
    use std::fs;
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    use std::path::{Path, PathBuf};

    fn file(dir: &Path) -> PathBuf {
        dir.join(if cfg!(debug_assertions) { "sign-in.dev" } else { "sign-in" })
    }

    pub fn read(dir: &Path) -> Option<String> {
        fs::read_to_string(file(dir)).ok().filter(|t| !t.is_empty())
    }

    pub fn write(dir: &Path, token: &str) -> std::io::Result<()> {
        fs::create_dir_all(dir)?;
        // A new file, so that it never has the rights of an older one.
        remove(dir);
        fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(file(dir))?.write_all(token.as_bytes())
    }

    pub fn remove(dir: &Path) {
        let _ = fs::remove_file(file(dir));
    }
}

/// Windows and macOS always have a password store.
#[cfg(not(target_os = "linux"))]
mod kept {
    use std::path::Path;

    pub fn read(_: &Path) -> Option<String> {
        None
    }
    pub fn write(_: &Path, _: &str) -> std::io::Result<()> {
        Err(std::io::ErrorKind::Unsupported.into())
    }
    pub fn remove(_: &Path) {}
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn a_kept_sign_in_is_only_for_this_user() {
        let dir = std::env::temp_dir().join(format!("tonearm-{}", uuid::Uuid::new_v4()));
        super::kept::write(&dir, "one").unwrap();
        super::kept::write(&dir, "two").unwrap();
        assert_eq!(super::kept::read(&dir).as_deref(), Some("two"));
        assert_eq!(std::fs::metadata(dir.join("sign-in.dev")).unwrap().permissions().mode() & 0o777, 0o600);
        super::kept::remove(&dir);
        assert_eq!(super::kept::read(&dir), None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
