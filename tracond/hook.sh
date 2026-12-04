#!/bin/sh
# Tracon: forwards a Claude Code hook event to tracond on this Mac.
# Installed as an async hook, so Claude never waits for it. It never fails and never prints.
p=$PPID; tty=""; i=0
while [ -n "$p" ] && [ "$p" -gt 1 ] 2>/dev/null && [ $i -lt 8 ]; do
  t=$(ps -o tty= -p "$p" 2>/dev/null | tr -d ' ')
  if [ -n "$t" ] && [ "$t" != "??" ]; then tty=$t; break; fi
  p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ')
  i=$((i + 1))
done
curl -s -m 2 -o /dev/null -X POST \
  -H 'content-type: application/json' -H 'x-tracon-hook: 1' -H "x-tracon-tty: $tty" \
  --data-binary @- "http://127.0.0.1:${TRACON_PORT:-7878}/hook" >/dev/null 2>&1
exit 0
