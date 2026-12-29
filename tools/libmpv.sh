#!/bin/sh
# Builds the libmpv that ships inside Tonearm: sound only, without mpv's GPL parts, with Tonearm's
# own sound step (tools/mpv), and with everything it needs inside one file. Needs a C++ compiler, git,
# nasm, meson, ninja, pkg-config; on Linux also the headers of ALSA, PipeWire, GnuTLS and zlib.
# The one for Windows is built on Linux, with the MinGW-w64 compiler for the UCRT.
#   tools/libmpv.sh <folder to work in> <folder to write to> [windows]
set -eu
here=$(cd "$(dirname "$0")" && pwd) work=$1 out=$2 system=${3:-$(uname)}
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

cross= meson= strip=strip zlib=--enable-zlib
if [ "$system" = windows ]; then
  tool=x86_64-w64-mingw32ucrt
  cross="--enable-cross-compile --cross-prefix=$tool- --arch=x86_64 --target-os=mingw64"
  tls=--enable-schannel sound="-Dwasapi=enabled -Dwin32-threads=enabled" file=libmpv-2.dll strip=$tool-strip zlib=--disable-zlib
  link="-static -static-libgcc -static-libstdc++ -lbcrypt -lsecur32 -lws2_32 -lncrypt -lcrypt32"
  cat > "$work/windows.ini" <<END
[binaries]
c = '$tool-gcc'
cpp = '$tool-g++'
ar = '$tool-gcc-ar'
strip = '$tool-strip'
windres = '$tool-windres'
dlltool = '$tool-dlltool'
pkg-config = 'pkg-config'
[host_machine]
system = 'windows'
cpu_family = 'x86_64'
cpu = 'x86_64'
endian = 'little'
END
  meson="--cross-file $work/windows.ini"
  export PKG_CONFIG_LIBDIR="$work/deps/lib/pkgconfig"
elif [ "$system" = Darwin ]; then
  export MACOSX_DEPLOYMENT_TARGET=${MACOSX_DEPLOYMENT_TARGET:-12.0}
  tls=--enable-securetransport sound="-Dcoreaudio=enabled" file=libmpv.2.dylib
  link="-framework Security -framework CoreFoundation -framework CoreMedia -framework CoreVideo -framework VideoToolbox -framework AudioToolbox -lz"
else
  tls=--enable-gnutls sound="-Dalsa=enabled -Dpipewire=enabled" file=libmpv.so.2
  link="-Wl,--no-as-needed -lgnutls -lz -lm -Wl,--as-needed -Wl,--exclude-libs,ALL -static-libstdc++ -static-libgcc"
fi

# Every way to read music; nothing that writes files, draws or needs the GPL.
cd "$work/ffmpeg"
# On Windows FFmpeg does not notice that a server refuses the connection, and waits forever.
[ "$system" != windows ] || grep -q "refused connection" libavformat/os_support.c || git apply "$here/mpv/ffmpeg.patch"
[ -f ffbuild/config.mak ] || ./configure --prefix="$work/deps" --enable-pic --disable-shared --enable-static --disable-programs --disable-doc \
  --disable-autodetect --disable-avdevice --disable-encoders --disable-muxers --disable-hwaccels $zlib $tls $cross
make -j"$jobs" install > "$work/ffmpeg.log"

cd "$work/mpv"
# Tonearm's sound step: volume, equalizer and dither after the songs are joined.
cp "$here"/mpv/shape.[ch] audio/out/
grep -q shape.c meson.build || git apply "$here/mpv/shape.patch"
# On a Mac mpv leaves out a file that its sound output needs, unless it also gets a window.
grep -q "darwin and not features\[.cocoa" meson.build || git apply "$here/mpv/mac.patch"
# Pure mode on a Mac: DACs that take 24 bits, and an output that is really ours and given back.
grep -q Tonearm audio/out/ao_coreaudio_exclusive.c || git apply "$here/mpv/pure.patch"
for name in libass libplacebo freetype2 fribidi harfbuzz; do
  printf '[wrap-file]\ndirectory = %s\n\n[provide]\ndependency_names = %s\n' "$name" "$name" > "subprojects/$name.wrap"
done
inside=
for name in libass libplacebo freetype2 fribidi harfbuzz; do inside="$inside -D$name:default_library=static"; done
# b_lundef: whatever is missing ends the build here, not the app later.
[ -d build ] || LDFLAGS=$link PKG_CONFIG_PATH="$work/deps/lib/pkgconfig" meson setup build $meson --buildtype release --default-library shared \
  --force-fallback-for libass,libplacebo,freetype2,fribidi,harfbuzz $inside \
  -Db_lundef=true -Dauto_features=disabled -Dgpl=false -Dlibmpv=true -Dcplayer=false -Dgl=disabled -Dbuild-date=false $sound \
  -Dlibass:require-system-font-provider=false -Dlibplacebo:demos=false -Dlibplacebo:vulkan=disabled -Dlibplacebo:opengl=disabled
ninja -C build > "$work/mpv.log" || { tail -40 "$work/mpv.log"; exit 1; }
cp -L "build/$file" "$out/$file"
$strip -x "$out/$file"
# Apple silicon loads only signed code, and strip can break the signature.
[ "$system" != Darwin ] || codesign --force --sign - "$out/$file"

# What is inside, where it comes from, and its licenses.
rm -rf "$out/licenses" && mkdir "$out/licenses"
{
  echo "libmpv ($file)

Tonearm plays music through libmpv, which is a separate file and not part of
Tonearm's own code. You may replace it with your own build of libmpv: put a
file with the same name in its place. It is free software under the GNU Lesser
General Public License, version 2.1 or later, built without mpv's GPL parts.
Tonearm adds its own volume, equalizer and dither to it, corrects a mistake in
FFmpeg's network code on Windows, and on a Mac adds a file that mpv leaves out
and corrects how an output is opened for one app alone.
These changes are in the folder tools/mpv, under the same licenses. You may
modify it for your own use and reverse engineer Tonearm to debug such
modifications.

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
# The Windows one also contains the C library of its compiler.
[ "$system" != windows ] || cp /usr/share/doc/mingw-w64-common/copyright "$out/licenses/libmpv-mingw-w64.txt"
ls -l "$out/$file"
