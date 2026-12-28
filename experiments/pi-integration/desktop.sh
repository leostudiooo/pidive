#!/bin/bash
# SPDX-License-Identifier: MIT
set -eu
cd "$HOME/.local/share/pidive"
export PATH="$HOME/.local/bin:$PATH"
if [[ $# == 0 ]]; then set -- cue conflict move duplicate tie stop timeout; fi
for task in "$@"; do
  unit=pidive-test-$$-$RANDOM
  systemd-run --user --quiet --unit="$unit" --setenv=GDK_BACKEND=x11 /usr/bin/python3 "$PWD/fixture.py" "$task"
  trap 'systemctl --user stop "$unit" || true' EXIT
  sleep 1
  pid=$(systemctl --user show "$unit" -p MainPID --value)
  bun --no-env-file desktop.js "$pid" "$task"
  systemctl --user stop "$unit"
  trap - EXIT
done
