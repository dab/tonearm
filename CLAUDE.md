# Working on Tonearm

<!-- For people and for Claude Code alike. Claude reads it at the start of every session, so keep it
     under 200 lines and leave out what the code says itself. What matters for one part only is in
     .claude/rules. Notes about your own computer belong in CLAUDE.local.md, which Git ignores. -->

Tonearm is a minimal, bit-perfect music player for Plex: Rust, Tauri 2 and libmpv. What it does for listeners is in `README.md`.

## What it stands for

When two of these pull in different directions, the upper one wins.

1. **The sound is not touched.** In Pure mode at 100% volume without equalizer, every sample arrives as stored, also across a gapless join.
2. **It claims only what is true.** The label in the player comes from `crates/core/src/signal.rs` and nowhere else. If a fact is missing, it is not bit-perfect.
3. **It respects the listener's things.** On the server only playlists change, and only when asked. Undo works for everything done to the queue.
4. **It stays small and quiet.** A feature needs a reason to exist. Before designing one, look at how the best players (Roon, Plexamp, Apple Music) solve it, then build the simplest version.

Decided already: no Electron, no Plex Pass features, nothing behind a paywall, no tracking.

## Where things are

- `crates/core`: Plex, library, queue and audio engine. No user interface code in here.
- `crates/link`: the small MCP program through which AI apps reach a running Tonearm. Its tools are in `src/tools.json`.
- `app`: the desktop shell. `src/main.rs` has the commands the page calls; `src/ai.rs` answers the link program.
- `ui`: the page. Plain HTML, CSS and JavaScript, no framework, no build step, no packages.
- `tests`: plays the page like a listener, in the running app. The tests of the Rust parts are in `crates`.
- `tools`: scripts for Node and sh. `tools/mpv` is our change to libmpv, `tools/pictures` makes the pictures in `docs`.
- `vendor/mpv/<system>`: the built libmpv. Not in Git; make it first, see Build.

Each source file begins with a comment that says what it is for. Read that first.

## Commands

```sh
cargo test -p tonearm-core                          # seconds, once built; needs libmpv in vendor/
cargo test -p tonearm-core eq::                     # one part
cargo test -p tonearm-core --test engine an_album   # one test of the engine
cargo test --workspace                              # what GitHub runs; on macOS and Linux after `node tools/licenses.mjs dist`
cargo clippy --workspace --all-targets

node tests/run.mjs "<name of an unused output>" queue sound   # the page, on Windows; without names all of it, about 5 minutes

node tools/test-server.mjs                          # a stand-in Plex server; MUSIC=1 for something to look at, SILENT=1 for silence
TONEARM_TEST_SERVER=http://127.0.0.1:32499 cargo run -p tonearm
```

- A debug build keeps its own settings and library (`settings.dev.json`, `library.dev`), so it does not disturb an installed Tonearm.
- `tests/run.mjs` builds the app first. Each scene has its own server, folder and web view, so your settings stay as they are. Their windows stay behind all others and never take the keyboard. The music is silent, but Pure mode takes the output for itself, so name one that nobody is listening to. When a scene fails, there is a picture in `target/tests`.
- `TONEARM_LOG=1` prints what mpv says. `TONEARM_DEV=1` makes `tonearm-link` talk to the debug build.
- `cargo test -p tonearm-core -- --ignored --nocapture hardware` opens **every** sound output exclusively and plays silence. It interrupts whoever is listening on this computer, so ask first.
- `cargo run --release -p tonearm-core --example check_server` and `--example check_library -- library.json` read a real server on this network. They change nothing and make no sound, but what they write is private: never commit it.
- `node tools/pictures/make.mjs "<name of an unused output>"` makes the pictures of `README.md` again, on Windows. Run it after a visible change. It plays aloud on that output.

### Before you call something done

- Core or engine: `cargo test -p tonearm-core` passes, and clippy says nothing new.
- Interface: the page tests for what you touched pass (all of them after a change to `app.js` or `style.css` that reaches far), and you have looked at it in the running app, light and dark, wide and at 420 pixels. New behaviour gets a scene in `tests`.
- Say plainly what you could not try, such as another system or a real DAC.

## Conventions

- **Do not run `cargo fmt`.** The code is laid out by hand with long lines, and it would rewrite nearly every file.
- Write like the code around you: short names, few comments, and those say why.
- Comments, commits and the texts in the app use plain, short words and British spelling (colour, minimise; but license). Say what happened and what to do, without jargon: "Your system mixes this with other sounds", not "Shared-mode resampling active".
- Prefer a few lines of our own to a new dependency. A new one must be under a permissive license: **no GPL or AGPL**, which also rules out `bliss-audio`. libmpv stays a separate, LGPL-only library, loaded at run time.
- Names, addresses, tokens, library contents and screenshots of a real library never go into the repository. Invent them, as `tools/pictures/library.mjs` does.

### AI apps

They are off until the listener switches them on. They come through a pipe of the same user, never over the network.

- They use only songs found in the library, and unknown ids are refused.
- Adding to the queue is the default; replacing it only when the listener asks. Each change is announced and can be undone.
- They may make a new playlist when the listener asks for one. It is announced with Undo. The playlists that exist cannot be changed or deleted.
- Out of reach: volume, output and files.
- Never sent: the server's address, the sign-in, and file paths.

Keep all five when you add a tool, and mention it in `README.md` if listeners can notice.

### Git

- Commits carry the name of the person who makes them and **nothing else**: no `Co-Authored-By`, no "Generated with", no link to a session. The same goes for pull requests.
- The first line says what changes for the listener, in the imperative ("Let AI apps search the library"). Below it, why, if that is not obvious.
- Commit when asked to. Push only when asked to: each push to `main` starts builds on GitHub, and what is pushed is public.

## Build

Needs [Rust](https://rustup.rs), Node 22 and [what Tauri needs](https://tauri.app/start/prerequisites/) on your system.

**1. libmpv.** The script takes a few minutes. It builds libmpv for sound only, without GPL parts, and with the volume, equalizer and dither from `tools/mpv`.

```sh
sh tools/libmpv.sh <work folder> vendor/mpv/macos-arm64           # macOS: brew install meson nasm ninja pkgconf
sh tools/libmpv.sh <work folder> vendor/mpv/linux-x64             # Linux: packages in .github/workflows/build.yml
sh tools/libmpv.sh <work folder> vendor/mpv/windows-x64 windows   # for Windows, run on Linux or in WSL
```

For Windows that is Debian 13 with `gcc-mingw-w64-ucrt64 g++-mingw-w64-ucrt64 meson ninja-build nasm git pkgconf python3-jinja2 make gcc libc6-dev`. Any other `libmpv-2.dll` works too, without the equalizer; the tests of the equalizer then fail.

**2. The app.**

```sh
npx @tauri-apps/cli@2 build --no-bundle                               # Windows: target/release/tonearm.exe
node tools/licenses.mjs dist && npx @tauri-apps/cli@2 build           # macOS (.dmg) and Linux (.deb)
sh tools/flatpak.sh target/release/bundle/deb/*.deb Tonearm.flatpak   # any Linux, also a Steam Deck
```

On Windows, put `tonearm.exe` and `libmpv-2.dll` in one folder. Before you share it, add the licenses: `node tools/licenses.mjs <that folder>`.

**3. The extension for Claude**, if you want it. This writes `Tonearm for Claude.mcpb`:

```sh
cargo build --release -p tonearm-link
node tools/extension.mjs target/release <folder>
```

GitHub builds the apps for all three systems after each push to `main` (`.github/workflows/build.yml`), and installs and starts the one for Windows once. The installer's own settings are in `app/installer.windows.json`.

### A release

Only when the maintainer asks for one. It is made of the very files a passing build produced:

1. Raise `version` in `Cargo.toml` and `app/tauri.conf.json`, correct the README, push, and wait until all jobs pass.
2. `gh run download <run> -D <empty folder>` fetches the files.
3. `gh release create v<version> <files> --target <commit of that run> --draft --title "Tonearm <version>" --notes-file <file>`. The notes say what changes for listeners, and what was not tried.
4. Look at the draft, then `gh release edit v<version> --draft=false`.

Keep the names of the files: `README.md` links to them.

## Traps

- The page is built into the program. After a change in `ui/` alone, cargo may see nothing to do: `touch app/src/main.rs`, then build.
- mpv refuses unknown options and values, and we pass that on as an error. Try a new one against the libmpv in `vendor/`, not against what mpv's website says.
- The visualizers read the song through a second, silent mpv (`tap.rs`). Never put a filter for them into the player's own chain; that would end bit-perfect output. Beats and bars come from a small model (`beat.rs`, `crates/core/models`), new parts from `outline.rs`; try changes there on real songs with `--example hear_song`, because made-up ones are too easy.
- `crates/core/src/headphones.tsv` is made by `tools/headphones.mjs`. Do not edit it by hand.
- Windows: the web view sometimes ends by itself in its first seconds. The app then makes its window anew, and the page tests play the scene again and say so. Look closer only when it is always the same scene.
- Windows: a web view that outlives its app keeps port and folder busy. Drive a debug build with `stdio: 'ignore'` and end it when done, as `tools/pictures/make.mjs` does.
