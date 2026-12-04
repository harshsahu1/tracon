#!/bin/sh
# Tracon: run the Mac side (tracond) and manage its settings.
#   ./tracon.sh open                   run tracond in its own Terminal window (started again if it crashes)
#   ./tracon.sh start                  run tracond in this window instead (Ctrl-C stops it)
#   ./tracon.sh stop                   stop tracond
#   ./tracon.sh restart                stop tracond and open it again
#   ./tracon.sh status                 is it running, and which address to open on the iPad
#   ./tracon.sh pair                   show a new pairing code on this Mac
#   ./tracon.sh login on|off           start tracond when you log in to this Mac, or stop doing that
#   ./tracon.sh access tailscale|lan   who may connect: only devices on Tailscale, or this Wi-Fi too
#   ./tracon.sh hooks | unhooks        add or remove Tracon's hook in ~/.claude/settings.json
cd "$(dirname "$0")" || exit 1
HERE=$(pwd)
PORT=${TRACON_PORT:-7878}
CONF="$HOME/.tracon/config.json"
LABEL=local.tracon
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
up() { curl -s -m 2 -o /dev/null "http://127.0.0.1:$PORT/"; }
mode() { node -e 'try{const c=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(c.access==="tailscale"?"tailscale":"lan")}catch{console.log("lan")}' "$CONF"; }
# Tailscale's CLI is inside the Mac app unless it was also installed on the PATH.
TS=$(command -v tailscale 2>/dev/null)
[ -z "$TS" ] && [ -x /Applications/Tailscale.app/Contents/MacOS/Tailscale ] && TS=/Applications/Tailscale.app/Contents/MacOS/Tailscale

case "$1" in
  open)
    if up; then echo "tracond is already running."
    else open -a Terminal "$HERE/tracond.command" && echo "tracond is starting in a new Terminal window."; fi ;;
  start) exec node tracond/tracond.mjs ;;
  stop) pkill -f "node tracond/tracond.mjs" && echo "Stopped." || echo "tracond was not running." ;;
  restart)
    # In its window, tracond restarts in place. Otherwise (or if it doesn't come back) open a new window.
    if pkill -USR2 -f "node tracond/tracond.mjs"; then
      i=0; while up && [ $i -lt 20 ]; do sleep 0.25; i=$((i + 1)); done
      i=0; while ! up && [ $i -lt 48 ]; do sleep 0.25; i=$((i + 1)); done
    fi
    if up; then echo "tracond restarted."
    else open -a Terminal "$HERE/tracond.command" && echo "tracond is starting in a new Terminal window."; fi ;;
  pair)
    curl -s -X POST "http://127.0.0.1:$PORT/api/pair/start" >/dev/null \
      && echo "A pairing code is showing as a notification, and in tracond's window." \
      || echo "tracond is not running. Start it with: ./tracon.sh open" ;;
  login)
    case "$2" in
      on)
        mkdir -p "$HOME/Library/LaunchAgents"
        cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/open</string><string>-g</string><string>-a</string><string>Terminal</string>
    <string>$HERE/tracond.command</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict>
</plist>
EOF
        launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
        # Loading the login item also runs it once, so only load it now if tracond isn't already running.
        if up; then echo "Done. tracond will start in a Terminal window each time you log in to this Mac."
        else launchctl bootstrap "gui/$(id -u)" "$PLIST" && echo "Done. tracond is starting now, and will start each time you log in to this Mac."; fi ;;
      off)
        launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null; rm -f "$PLIST"
        echo "tracond will no longer start at login." ;;
      *) [ -f "$PLIST" ] && echo "tracond starts at login." || echo "tracond does not start at login. Turn it on with: ./tracon.sh login on" ;;
    esac ;;
  access)
    case "$2" in
      tailscale|lan)
        node -e '
const fs = require("fs"), path = require("path"), [f, m] = process.argv.slice(1);
let c = {};
try { c = JSON.parse(fs.readFileSync(f, "utf8")); }
catch (e) { if (e.code !== "ENOENT") { console.error("Could not read " + f + ": " + e.message); process.exit(1); } }
c.access = m; c.tokens = c.tokens || [];
fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
fs.writeFileSync(f + ".tmp", JSON.stringify(c, null, 2), { mode: 0o600 });
fs.renameSync(f + ".tmp", f);' "$CONF" "$2" || exit 1
        if [ "$2" = tailscale ]; then echo "Now only this Mac and devices on Tailscale can connect. On the iPad, use the Tailscale address."
        else echo "Devices on the same Wi-Fi can connect again, as well as devices on Tailscale."; fi ;;
      *) [ "$(mode)" = tailscale ] && echo "access: tailscale (only this Mac and devices on Tailscale)" \
           || echo "access: lan (this Mac, this Wi-Fi and devices on Tailscale)" ;;
    esac ;;
  hooks) node tracond/install-hooks.mjs ;;
  unhooks) node tracond/install-hooks.mjs --remove ;;
  status)
    if up; then
      m=$(mode)
      echo "tracond is running. On the iPad, open:"
      if [ -n "$TS" ]; then
        tsj=$(perl -e 'alarm 8; exec @ARGV' "$TS" status --json 2>/dev/null)
        name=$(printf '%s' "$tsj" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);if(j.BackendState==="Running"&&j.CurrentTailnet&&j.CurrentTailnet.MagicDNSEnabled&&j.Self&&j.Self.DNSName)console.log(j.Self.DNSName.split(".")[0])}catch{}})')
        tip=$(printf '%s' "$tsj" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);if(j.BackendState==="Running")console.log((j.Self.TailscaleIPs||[]).find(a=>a.includes("."))||"")}catch{}})')
        [ -n "$name" ] && echo "  http://$name:$PORT   (Tailscale: works from any network)"
        [ -n "$tip" ] && echo "  http://$tip:$PORT   (Tailscale address, if the name doesn't load)"
        [ -z "$tip" ] && echo "  (Tailscale is installed but not logged in. Log in from its menu-bar icon.)"
      elif [ "$m" = tailscale ]; then echo "  (Tailscale isn't installed on this Mac, so no other device can connect.)"
      fi
      if [ "$m" = lan ]; then
        echo "  http://$(scutil --get LocalHostName 2>/dev/null || hostname -s).local:$PORT   (same Wi-Fi only)"
        ipconfig getifaddr en0 >/dev/null 2>&1 && echo "  http://$(ipconfig getifaddr en0):$PORT   (same Wi-Fi only)"
        echo "Who can connect: this Mac, this Wi-Fi and Tailscale. (./tracon.sh access tailscale for Tailscale only)"
      else
        echo "Who can connect: only this Mac and devices on Tailscale. (./tracon.sh access lan allows this Wi-Fi too)"
      fi
    else echo "tracond is not running. Start it with: ./tracon.sh open"; fi
    [ -f "$PLIST" ] && echo "Starts at login: yes" || echo "Starts at login: no (./tracon.sh login on)"
    true ;;
  *) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
