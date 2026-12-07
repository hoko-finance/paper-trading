#!/bin/sh
# Copies this image's frontend build into the web volume as a new release and
# switches the `current` symlink to it in one rename, so the gateway never
# serves a half-copied build. The previous releases stay for clients still
# holding an older index.html.
set -eu
root=/srv/web
id=$(date -u +%Y%m%d%H%M%S)
mkdir -p "$root/releases"
rm -rf "$root/releases/$id.tmp"
cp -a /dist "$root/releases/$id.tmp"
mv "$root/releases/$id.tmp" "$root/releases/$id"
ln -sfn "releases/$id" "$root/current.next"
mv -Tf "$root/current.next" "$root/current"
ls -1d "$root"/releases/* | sort | head -n -3 | xargs -r rm -rf
echo "web release $id published"
