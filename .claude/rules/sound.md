---
paths:
  - "tools/mpv/**"
  - "tools/libmpv.sh"
  - "crates/core/src/{engine,mpv,eq,signal,tap}.rs"
  - "crates/core/tests/engine.rs"
---

# The sound

- Volume, equalizer and dither happen in one place: `tools/mpv/shape.c`, the last step before the output, after songs are joined. Do not use mpv's `af` filters; they start anew at each song and end bit-perfect output.
- With no bands and full volume that step does not touch a sample. Any change here must keep it so, joins included.
- Every change of volume or curve is blended in over 30 ms. Settings that did not change are ignored, for mpv sends the same volume again at each song.
- Boosts are paid for: everything is turned down by the peak of the curve plus 0.2 dB (`eq.rs`), so the equalizer itself cannot clip.
- In Pure mode the output gets `s32`, in Shared `float`. mpv does not take "no" for that option.
- Never resample to stay gapless. When the format changes, the device is opened anew.

## A new mpv or FFmpeg

`tools/libmpv.sh` pins the versions. After changing one:

1. Apply `shape.patch`, `ffmpeg.patch`, `mac.patch` and `pure.patch` again; they are made for the pinned versions.
2. Run all core tests. The engine tests compare every sample.
3. Measure what the tests do not: the curve against theory, clicks while a band moves, and the time it takes at 192 kHz.
4. Try a server that refuses the connection, and one that does not answer. Without `ffmpeg.patch`, Windows waits forever on the first.
5. Check that the build still has `-Dgpl=false` for mpv and no `--enable-gpl` for FFmpeg.

What went in must say so in `signal.rs`: a new step that changes samples needs its own verdict and a test for it.
