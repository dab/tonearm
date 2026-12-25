<img src="app/icons/128x128.png" width="96" alt="">

# <img src="app/icons/wordmark.svg" height="44" alt="Tonearm">

A minimal, bit-perfect music player for Plex on Windows, macOS and Linux. No Plex Pass needed.

- `crates/core` – Plex access, queue and audio engine (libmpv), with no user interface code
- `crates/link` – the small program through which AI apps reach a running Tonearm (MCP)
- `app` – the desktop shell (Tauri 2)
- `ui` – the interface: plain HTML, CSS and JavaScript, no build step

## How it keeps things

- The library is read once in the background, kept in the app's cache folder and read again when the server says it changed. Signing out deletes it.
- The queue and the place in it are saved there too, and come back paused.
- Play keeps the order; Shuffle mixes, and switching it off puts the queue back in order. Repeat works on the queue or one song and is remembered.
- The current song in the player bar opens Now Playing: the cover with the queue beside it. Esc or the same spot goes back.
- A click on the cover shows a visualizer, a right click chooses one (keys: `v`, `,` and `.`). They are drawn with WebGL2; each is one file in `ui/visuals`, and `index.js` there tells how to add another. The picture follows the music: quiet parts stay small and dim beside the loudest part of the same song, and lively music moves faster, sharper and in stronger colours than calm music. Their sound comes from a second, silent decoder (`crates/core/src/tap.rs`), so the output stays bit-perfect.
- `F11` gives the player the whole screen, `f` only the visualizer or the cover; there the controls hide until the pointer moves. `Esc` goes one step back.
- The interface follows the light or dark theme of the system. Colours are set in OKLCH in `ui/style.css`; text keeps a contrast of at least 4.5:1 and controls 3:1, also over black or white covers. The menu offers six accents, 60 degrees of hue apart and equal in contrast; the greys lean with them. To add one, add a line to the list at the top of that file and a button in `ui/index.html`.
- The equalizer has up to 32 bands (bell, low and high shelf) and belongs to the output, so headphones and loudspeakers keep their own. It works inside Tonearm's build of libmpv (`tools/mpv/shape.c`), after the songs are joined: in 64-bit, with dither, and blended in whenever something changes. Switched off, with the volume at 100%, it does not touch a sample. Everything is turned down just enough for the highest boost. Presets for about 6,000 headphones come from [AutoEq](https://github.com/jaakkopasanen/AutoEq), made by `tools/headphones.mjs`; files of AutoEq, Equalizer APO and Room EQ Wizard can be opened too.
- Albums that exist in several qualities show as one; the best complete version leads.
- The only things ever changed on the server are playlists, and only when asked to.
- AI apps on this computer can search the library, see what plays and fill the queue, once that is switched on in the menu. They come through a pipe of the same user, never over the network, and can use only songs that are in the library. What they change is announced and can be undone. They cannot reach the volume, the output, playlists or files, and get no address, sign-in or path.

## Build

Needs Rust, Node and the platform's C++ tools. libmpv is loaded at run time:

- **Windows:** `sh tools/libmpv.sh <work folder> vendor/mpv/windows-x64 windows`, on Linux or in WSL: Debian 13 with `gcc-mingw-w64-ucrt64 g++-mingw-w64-ucrt64 meson ninja-build nasm git pkgconf python3-jinja2 make gcc`
- **macOS:** `sh tools/libmpv.sh <work folder> vendor/mpv/macos-arm64`, with meson, ninja and nasm from Homebrew
- **Linux:** `sh tools/libmpv.sh <work folder> vendor/mpv/linux-x64`; the packages it needs are listed in `.github/workflows/build.yml`

The script builds libmpv for sound only, without GPL parts, and adds Tonearm's own volume, equalizer and dither from `tools/mpv`. Another libmpv works as well, without the equalizer.

```
npx @tauri-apps/cli@2 build --no-bundle                             # Windows
node tools/licenses.mjs dist && npx @tauri-apps/cli@2 build         # macOS (.dmg) and Linux (.deb)
sh tools/flatpak.sh target/release/bundle/deb/*.deb Tonearm.flatpak # any Linux, also a Steam Deck
```

GitHub builds the macOS and Linux apps after every push. The macOS app is not signed by a registered developer, so the first start needs System Settings > Privacy & Security > Open Anyway.

Before sharing a built Windows app, put the licenses of everything in it next to it.

```
node tools/licenses.mjs dist/Tonearm
```

The extension for the Claude desktop app is made from the link program. Install it there under Settings > Extensions. Other MCP apps can start `tonearm-link` themselves.

```
cargo build --release -p tonearm-link
node tools/extension.mjs target/release dist/Tonearm
```

## Test

```
cargo test -p tonearm-core
cargo test -p tonearm-core -- --ignored --nocapture hardware   # plays silence on every output
node tools/test-server.mjs                                     # a stand-in Plex server
```


Two read-only checks run against a real server on this network and make no sound:

```
cargo run --release -p tonearm-core --example check_server
cargo run --release -p tonearm-core --example check_library -- library.json
```

Development builds use the stand-in server when `TONEARM_TEST_SERVER=http://127.0.0.1:32499` is set.

## License

[MIT](LICENSE). The font, Instrument Sans, is under the [SIL Open Font License](ui/fonts/LICENSE). The headphone presets are from [AutoEq](licenses/AutoEq.txt), under MIT. Music plays through libmpv, a separate file under the LGPL; so is Tonearm's change to it in `tools/mpv`.
