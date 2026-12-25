#!/bin/sh
# Builds the libmpv that ships inside Tonearm for macOS and Linux: sound only, without mpv's GPL
# parts, and with everything it needs inside one file. Needs a C++ compiler, git, nasm, meson, ninja,
# pkg-config; on Linux also the headers of ALSA, PipeWire, GnuTLS and zlib.
#   tools/libmpv.sh <folder to work in> <folder to write to>
set -eu
work=$1 out=$2
mkdir -p "$work" "$out"
work=$(cd "$work" && pwd) out=$(cd "$out" && pwd)
jobs=$(getconf _NPROCESSORS_ONLN)

get() { # folder, address, tag
  [ -d "$work/$1" ] || git -c advice.detachedHead=false clone -q --depth 1 --recurse-submodules --shallow-submodules -b "$3" "$2" "$work/$1"
}
get mpv https://github.com/mpv-player/mpv v0.42.0
get ffmpeg https://github.com/FFmpeg/FFmpeg n8.1.4
get mpv/subprojects/libplacebo https://code.videolan.org/videolan/libplacebo.git v7.387.0
get mpv/subprojects/libass https://github.com/libass/libass 0.17.4
get mpv/subprojects/freetype2 https://gitlab.freedesktop.org/freetype/freetype.git VER-2-13-3
get mpv/subprojects/fribidi https://github.com/fribidi/fribidi v1.0.16
get mpv/subprojects/harfbuzz https://github.com/harfbuzz/harfbuzz 10.4.0

if [ "$(uname)" = Darwin ]; then
  export MACOSX_DEPLOYMENT_TARGET=${MACOSX_DEPLOYMENT_TARGET:-12.0}
  tls=--enable-securetransport sound="-Dcoreaudio=enabled" file=libmpv.2.dylib
  link="-framework Security -framework CoreFoundation -framework CoreMedia -framework CoreVideo -framework VideoToolbox -framework AudioToolbox -lz"
else
  tls=--enable-gnutls sound="-Dalsa=enabled -Dpipewire=enabled" file=libmpv.so.2
  link="-Wl,--no-as-needed -lgnutls -lz -lm -Wl,--as-needed -Wl,--exclude-libs,ALL -static-libstdc++ -static-libgcc"
fi

# Every way to read music; nothing that writes files, draws or needs the GPL.
cd "$work/ffmpeg"
[ -f ffbuild/config.mak ] || ./configure --prefix="$work/deps" --enable-pic --disable-shared --enable-static --disable-programs --disable-doc \
  --disable-autodetect --disable-avdevice --disable-encoders --disable-muxers --disable-hwaccels --enable-zlib $tls
make -j"$jobs" install > "$work/ffmpeg.log"

cd "$work/mpv"
for name in libass libplacebo freetype2 fribidi harfbuzz; do
  printf '[wrap-file]\ndirectory = %s\n\n[provide]\ndependency_names = %s\n' "$name" "$name" > "subprojects/$name.wrap"
done
inside=
for name in libass libplacebo freetype2 fribidi harfbuzz; do inside="$inside -D$name:default_library=static"; done
[ -d build ] || LDFLAGS=$link PKG_CONFIG_PATH="$work/deps/lib/pkgconfig" meson setup build --buildtype release --default-library shared \
  --force-fallback-for libass,libplacebo,freetype2,fribidi,harfbuzz $inside \
  -Dauto_features=disabled -Dgpl=false -Dlibmpv=true -Dcplayer=false -Dgl=disabled -Dbuild-date=false $sound \
  -Dlibass:require-system-font-provider=false -Dlibplacebo:demos=false -Dlibplacebo:vulkan=disabled -Dlibplacebo:opengl=disabled
ninja -C build > "$work/mpv.log" || { tail -40 "$work/mpv.log"; exit 1; }
cp -L "build/$file" "$out/$file"
strip -x "$out/$file"
# Apple silicon loads only signed code, and strip can break the signature.
[ "$(uname)" != Darwin ] || codesign --force --sign - "$out/$file"

# What is inside, where it comes from, and its licenses.
rm -rf "$out/licenses" && mkdir "$out/licenses"
{
  echo "libmpv ($file)

Tonearm plays music through libmpv, which is a separate file and not part of
Tonearm's own code. You may replace it with your own build of libmpv: put a
file with the same name in its place. It is free software under the GNU Lesser
General Public License, version 2.1 or later, built without mpv's GPL parts and
not modified by Tonearm. You may modify it for your own use and reverse engineer
Tonearm to debug such modifications.

It was built with tools/libmpv.sh of Tonearm from this source code, whose
licenses are in the files next to this one:
"
  for d in mpv ffmpeg mpv/subprojects/libplacebo mpv/subprojects/libass mpv/subprojects/freetype2 mpv/subprojects/fribidi mpv/subprojects/harfbuzz; do
    echo "$(git -C "$work/$d" describe --tags --always)  $(git -C "$work/$d" remote get-url origin)"
  done
} > "$out/licenses/libmpv.txt"
for d in mpv:LICENSE.LGPL ffmpeg:COPYING.LGPLv2.1 libplacebo:LICENSE libass:COPYING freetype2:docs/FTL.TXT fribidi:COPYING harfbuzz:COPYING; do
  name=${d%%:*} from=$work/mpv/subprojects/$name
  [ -d "$from" ] || from=$work/$name
  cp "$from/${d#*:}" "$out/licenses/libmpv-$name.txt"
done
ls -l "$out/$file"
