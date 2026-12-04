#!/bin/sh
# Runs tracond in this Terminal window, and starts it again if it stops unexpectedly.
# "./tracon.sh open" and the login item ("./tracon.sh login on") both open this file in Terminal.
# Running inside Terminal keeps tracond's permission to read and type into Terminal tabs.
cd "$(dirname "$0")" || exit 1
printf '\033]0;Tracon\007'
command -v node >/dev/null 2>&1 || PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
PORT=${TRACON_PORT:-7878}
up() { curl -s -m 2 -o /dev/null "http://127.0.0.1:$PORT/"; }

if up; then echo "tracond is already running in another window."; exit 0; fi
fast=0
while :; do
  t0=$(date +%s)
  node tracond/tracond.mjs
  code=$?
  case $code in 0|130|143) exit 0 ;; esac # stopped on purpose: Ctrl-C or ./tracon.sh stop
  [ "$code" -eq 75 ] && continue           # ./tracon.sh restart: start again right away
  if up; then echo "Another tracond is already running, so this one is done."; exit 0; fi
  if [ $(( $(date +%s) - t0 )) -lt 30 ]; then fast=$((fast + 1)); else fast=0; fi
  if [ "$fast" -ge 5 ]; then echo "tracond keeps stopping right after it starts, so it won't be started again. See the errors above."; exit 1; fi
  echo "tracond stopped unexpectedly (exit $code). Starting it again in 5 seconds..."
  sleep 5
done
