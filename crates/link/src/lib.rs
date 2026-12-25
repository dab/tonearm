//! What the link program and Tonearm agree on: where they meet, and which tools there are.

/// The tools as AI apps see them. Known here too, so that they can be listed while Tonearm is closed.
pub const TOOLS: &str = include_str!("tools.json");

/// The most that is read of one message.
pub const MOST: u64 = 1 << 20;

/// Where Tonearm listens: a pipe that only this user can use, never the network.
pub fn address(dev: bool) -> String {
    let user = std::env::var(if cfg!(windows) { "USERNAME" } else { "USER" }).unwrap_or_default();
    let user: String = user.chars().filter(|c| c.is_alphanumeric()).collect();
    let name = format!("tonearm-{user}{}", if dev { "-dev" } else { "" });
    if cfg!(windows) {
        return format!(r"\\.\pipe\{name}");
    }
    let dir = std::env::var_os("XDG_RUNTIME_DIR").map_or_else(std::env::temp_dir, Into::into);
    dir.join(name + ".sock").to_string_lossy().into_owned()
}
