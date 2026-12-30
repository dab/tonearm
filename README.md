<img src="app/icons/128x128.png" width="96" alt="">

# <img src="app/icons/wordmark.svg" height="44" alt="Tonearm">

**A quiet, good-looking music player for your own Plex library.** It sends your music to your DAC exactly as it is stored, and shows you whether it really did. For Windows, macOS and Linux. Free, open source, and no Plex Pass needed.

![A tour: an album starts to play, the cover grows, and a click on it turns it into a visualizer](docs/tour.webp)

## Why Tonearm

- **Bit-perfect, and it proves it.** A label next to the volume tells you what reaches your device right now. It says *Bit-perfect* only when every sample arrives unchanged.
- **Simple.** Albums, artists, playlists, one queue. No recommendations, no adverts, no accounts besides your Plex one.
- **Fast.** Your library is kept on your computer, so it opens and searches at once.
- **Small.** No browser packed inside. The app is written in Rust and uses the web view your system already has.

## What it does

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/library-light.webp">
  <img src="docs/library-dark.webp" alt="The library: a wall of album covers, with the player below">
</picture>

- **Library.** Search as you type; sort by artist, title or year; filter by genre, decade and sound quality. If you own an album in several qualities, you see it once and the best version plays. A filter finds damaged files and likely duplicates. Cannot decide? **Random album** opens one for you, from what the filters show, and **Random artist** does the same for artists.
- **Queue.** Play next, add to the end, drag to reorder, shuffle, repeat, undo. It is still there after a restart, paused where you left it. Right-click a song, here or in any list, to go to its artist or album.
- **Playlists.** Make, rename, reorder and delete them. They are stored on your Plex server, so your other Plex apps have them too.
- **Gapless.** Live albums and long mixes play without a break between songs of the same format.
- **Light and dark.** It follows your system, with six accent colours to choose from.

### Know what you hear

<img src="docs/sound.webp" alt="The sound panel: bit-perfect, 24-bit 96 kHz, exclusive">

Click the label next to the volume to choose an output and how to use it. Each output remembers its own settings.

- **Pure** gives Tonearm the output for itself. Your DAC switches to the format of each song and nothing is mixed in. Other apps are silent on that output meanwhile.
- **Shared** lets other apps play too. Your system mixes the sound and may change it.

| The label says | What it means |
| --- | --- |
| **Bit-perfect** | Every sample reaches your device exactly as it is in the file |
| **Untouched** | Nothing is changed on the way, but the file itself is compressed, like MP3 |
| **EQ** | The equalizer is shaping the sound |
| **Volume applied** | The volume is below 100%. For bit-perfect sound, turn it down on your amplifier or DAC instead |
| **Converted** | Your device does not accept the format of the file, so it is converted |
| **Shared** | Your system mixes the music with other sounds |

### An equalizer for your headphones

<img src="docs/equalizer.webp" alt="The equalizer with a preset for a pair of headphones">

Type the name of your headphones and pick them: there are about 6,000 presets from [AutoEq](https://github.com/jaakkopasanen/AutoEq). Then drag the points until you like it, or draw your own curve. Files from AutoEq, Equalizer APO and Room EQ Wizard open as well. Each output keeps its own curve. Switched off, it does not touch a single sample.

### Something to look at

<img src="docs/horizon.webp" alt="Horizon: a record as wide as a galaxy, with a needle writing the music into its groove">

Click the cover to turn it into a visualizer, and right-click to choose one: Magnet, Flow, Lathe, or Horizon, above. They follow the music, and take their colours from the cover. The sound stays bit-perfect.

Classic, Silk and Mirror are in the spirit of the visualizers of the nineties: the wave of the music draws a shape, and all that was drawn before streams away from it. Shapes, streams and colours change where a bar begins. Classic has strong colours of its own. Silk and Mirror use those of the cover, one with light and shadow like cloth, the other folded like a kaleidoscope.

Drift shows your own photos instead. Choose a folder with JPEG, PNG or WebP files. It is a calm slideshow: one photo at a time, as large as the picture, while the view slowly moves closer, away or along it. A photo stays for four to six seconds or so, a whole number of bars where the music has a beat, and a new part of the song brings a new photo. Nothing else moves with the music. Photos are only read, and stay on your computer.

<img src="docs/playing.webp" width="49%" alt="Now Playing: the cover, with the queue beside it"> <img src="docs/magnet.webp" width="49%" alt="The same view with the visualizer Magnet in the place of the cover">

### Ask an AI for music, if you want to

Tell Claude "a calm hour of jazz, then something livelier", and it fills your queue from the albums you own, or makes a playlist of them. This is **off** until you switch it on in the menu.

- It can search your library, see what is playing, and add to the queue, or replace it when you ask for that. It can also make a new playlist. Every change is shown to you and can be undone.
- It sees the names of songs, albums and artists. It never sees your server's address, your sign-in or where files are.
- It cannot change the volume, the output, or the playlists you have.

## Get it

| System | Download | State |
| --- | --- | --- |
| **Windows** 11 | [Installer](../../releases/latest/download/Tonearm-windows-setup.exe) | Made and used on it |
| **Linux**, Steam Deck | [Flatpak](../../releases/latest/download/Tonearm-linux.flatpak), or [.deb](../../releases/latest/download/Tonearm-linux.deb) for Debian and Ubuntu | Its automatic tests pass. Not tried on a real Steam Deck |
| **macOS** 13 or later, Apple silicon | [Disk image](../../releases/latest/download/Tonearm-mac.dmg) | Its automatic tests pass. Not tried on a real Mac |

What is new in each version is on the page of [releases](../../releases).

- **Windows.** The installer is not signed, so Windows may warn you the first time. Choose **More info**, then **Run anyway**.
- **Linux.** Open the Flatpak with your software centre, or run `flatpak install Tonearm-linux.flatpak`. On a Steam Deck, do this in Desktop Mode.
- **macOS.** The app is not signed by a registered developer, so the Mac stops it the first time. Go to **System Settings > Privacy & Security** and choose **Open Anyway**.

## Start

1. You need a [Plex Media Server](https://www.plex.tv/media-server-downloads/) with a music library.
2. Open Tonearm. It looks for servers on your network.
3. Press **Sign in with Plex** and confirm in your browser. Or press **Enter an address**, if your server [lets your network in without a sign-in](https://support.plex.tv/articles/200890058-authentication-for-local-network-access/).
4. Click an album, then **Play album**.
5. For the best sound, click the label next to the volume, choose your DAC, and choose **Pure**.

### Connect Claude

1. In Tonearm, open the menu and switch on **Let AI apps use Tonearm**.
2. On Windows, download the [extension](../../releases/latest/download/Tonearm-for-Claude-windows.mcpb). On other systems, [build it](CLAUDE.md#build).
3. In the [Claude desktop app](https://claude.com/download), go to **Settings > Extensions** and install that file.

Other AI apps that speak MCP can start the program `tonearm-link` themselves.

### Keys

| Key | What it does |
| --- | --- |
| `Space` | Play or pause |
| `←` `→` | Ten seconds back or forward |
| `/` | Search |
| `F11`, on a Mac `Ctrl` `⌘` `F` | Full screen |
| `F` | Only the cover or visualizer, on the whole screen |
| `V` | Cover or visualizer, while Now Playing is open |
| `,` `.` | Previous or next visualizer |
| `Esc` | One step back |

## Questions

**No server was found.** Check that you signed in with the account that owns the server, or that it was shared with. The menu has **Switch account or server**. On the same network, **Enter an address** also works.

**Pure does not work with my output, or I hear nothing.** Another app may be using the output; close it and try again. Some outputs do not allow this at all, and then **Shared** is the one to use.

**The label says *Volume applied*.** Click it, then choose **Set volume to 100%**. Careful: turn down your amplifier first.

**What does it change on my server?** Only playlists, and only when you do it or ask an AI for a new one. It never touches your files.

**What does it send, and where?** It talks to your server, and to plex.tv to sign you in and find your servers. There is no tracking. On Windows, macOS and most Linux systems your sign-in is kept in the system's own password store; signing out deletes the copy of your library.

## Help out

Found a problem? [Open an issue](../../issues) and tell what you did, what you expected, your system, and what the label next to the volume said. To change something in Tonearm yourself, start with [CLAUDE.md](CLAUDE.md): it is the guide for people as well as for Claude.

## License and thanks

Tonearm is free under the [MIT license](LICENSE). It is an independent project, not made or endorsed by Plex.

- Music plays through [mpv](https://mpv.io)'s library, a separate file under the LGPL. Tonearm's changes to it are in [`tools/mpv`](tools/mpv), under the same license.
- Headphone presets come from [AutoEq](https://github.com/jaakkopasanen/AutoEq), under [MIT](licenses/AutoEq.txt), and the people whose measurements it is built on.
- Beats and bars for the visualizers are found by the small model of [Beat This!](https://github.com/CPJKU/beat_this), converted by [beat-this-rs](https://github.com/danigb/beat-this-rs), both under [MIT](licenses/Beat-This.txt). It runs on your computer.
- The font is Instrument Sans, under the [SIL Open Font License](ui/fonts/LICENSE).

The music, names and covers in the pictures are made up.
