#!/bin/sh
# Turns the .deb into a Flatpak, one file that also runs on a Steam Deck. Needs only the flatpak program.
#   tools/flatpak.sh <Tonearm.deb> <file to write, such as dist/Tonearm.flatpak>
set -eu
id=app.tonearm.player runtime=51
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
dpkg-deb -x "$1" "$work/deb"
from=$work/deb/usr app=$work/app

# What "flatpak build-init" writes; that one asks for the whole developer kit.
mkdir -p "$app/files" "$app/var"
printf "[Application]\nname=$id\nruntime=org.gnome.Platform/x86_64/$runtime\nsdk=org.gnome.Sdk/x86_64/$runtime\n" > "$app/metadata"
cp -r "$from/bin" "$from/lib" "$from/share" "$app/files/"
mv "$app"/files/share/applications/*.desktop "$app/files/share/applications/$id.desktop"
sed -i "s/^Icon=.*/Icon=$id/" "$app/files/share/applications/$id.desktop"
find "$app/files/share/icons" -name 'tonearm.png' | while read -r icon; do mv "$icon" "$(dirname "$icon")/$id.png"; done
rm -rf "$app"/files/share/icons/hicolor/*@2

# The network for the server, the sound, and DACs without anything in between (--device=all: ALSA).
# The keyring keeps the sign-in.
flatpak build-finish "$app" --command=tonearm --share=network --share=ipc --socket=wayland --socket=fallback-x11 --socket=pulseaudio \
  --device=all --filesystem=xdg-run/pipewire-0 --talk-name=org.freedesktop.secrets --own-name=$id.SingleInstance
flatpak build-export --disable-sandbox "$work/repo" "$app"
mkdir -p "$(dirname "$2")"
flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo "$work/repo" "$2" $id
ls -l "$2"
