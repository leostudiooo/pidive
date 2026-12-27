#!/bin/sh
set -eu
cd "$(dirname "$0")"
bun --no-env-file --no-install build main.ts --target=bun --outfile=pidive \
  --banner='#!/usr/bin/env -S bun --no-env-file --no-install'
chmod +x pidive
pi=../../repos/pi/packages/coding-agent
assets=pidive-pi/dist/modes/interactive
mkdir -p "$assets/theme" "$assets/assets"
cp "$pi/package.json" pidive-pi/
cp "$pi"/src/modes/interactive/theme/*.json "$assets/theme/"
cp "$pi"/src/modes/interactive/assets/*.png "$assets/assets/"
