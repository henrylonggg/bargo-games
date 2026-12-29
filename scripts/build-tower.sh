#!/bin/sh
# Rebuilds public/tower.bundle.js (three.js + Rapier physics + the Tipsy Tower view). Only needed when src/ changes.
# Needs: npm i three @dimforge/rapier3d-compat esbuild   (in a scratch folder — they are NOT dependencies of the server)
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; V="${VEND:-/tmp/vend}"
rm -rf "$V/src" && cp -r "$ROOT/src" "$V/src"
(cd "$V" && ./node_modules/.bin/esbuild src/tower-entry.js --bundle --minify --format=iife --target=es2019 --outfile="$ROOT/public/tower.bundle.js" --log-level=warning)
ls -la "$ROOT/public/tower.bundle.js"
