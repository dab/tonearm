//! What the app remembers between runs. The Plex token is not in this file:
//! it lives in the system's own password store.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tonearm_core::engine::{Profile, Repeat, SYSTEM_DEVICE};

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
    pub repeat: Repeat,
    /// AI apps on this computer may use the library and the queue.
    pub ai: bool,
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
            repeat: Repeat::Off,
            ai: false,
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
}

/// Development builds keep their own sign-in, so testing never touches the real one.
fn entry() -> Result<keyring::Entry, keyring::Error> {
    let service = if cfg!(debug_assertions) {
        "app.tonearm.player.dev"
    } else {
        "app.tonearm.player"
    };
    keyring::Entry::new(service, "plex")
}

pub fn token() -> Option<String> {
    entry().and_then(|e| e.get_password()).ok()
}

pub fn set_token(token: &str) -> Result<(), String> {
    entry().and_then(|e| e.set_password(token)).map_err(|e| e.to_string())
}

pub fn forget_token() {
    let _ = entry().and_then(|e| e.delete_credential());
}
