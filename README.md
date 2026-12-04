# Tracon

**Air-traffic control for your terminals.** Tracon shows every Terminal tab on your Mac as a flight strip on
your iPad: which Claude Code sessions are working, which have finished, which are waiting for you, and what
your other tabs are running. Answer a permission prompt, reply, send a screenshot, stop a session that's
stuck or start a new one, all from the iPad. Each tap is typed into the right Terminal tab, as if you were at
the keyboard.

![The Tracon board on an iPad. Three sessions need you, one is ready for review and two are working. The panel on the right shows a permission prompt for a Bash command.](docs/board.png)

<sub>All screenshots show sample data.</sub>

- **One board for every session**, sorted by what they need from you: Needs you, Ready for review, Working,
  Idle and Other terminals.
- **Answer from anywhere.** Permission prompts and questions show up on the card. Tap an option, or swipe
  right to allow and left to deny.
- **Review before you reply.** A finished session shows its report rendered from Markdown, the files it
  changed, its recent steps and its live terminal.
- **Images.** Send photos and screenshots from the iPad. They arrive in Claude Code as `[Image #1]`.
- **Alerts.** Tracon flags a session that fails the same command 3 times in a row, or shows no new output
  for 10 minutes while working.
- **Usage.** Tokens, lines changed, working time and prompts for today, 7 days, 30 days or all time, across
  every Claude Code account on the Mac.
- **Ant farm.** AI personas try your website in a real browser and report where they got stuck.
- **Private.** No cloud service and no account. The core has no dependencies. Devices pair with a code
  shown on the Mac, and an optional mode lets in only this Mac and Tailscale devices.

## Contents

- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Using the board](#using-the-board)
- [Usage screen](#usage-screen)
- [Ant farm](#ant-farm)
- [Away from home with Tailscale](#away-from-home-with-tailscale)
- [Commands](#commands)
- [Configuration and files](#configuration-and-files)
- [Hooks](#hooks)
- [How actions reach the Mac](#how-actions-reach-the-mac)
- [Security](#security)
- [HTTP API](#http-api)
- [Project layout](#project-layout)
- [Development](#development)
- [Troubleshooting](#troubleshooting)
- [Uninstall](#uninstall)
- [Limitations](#limitations)
- [License](#license)

## How it works

```mermaid
flowchart LR
  subgraph Device["iPad or iPhone"]
    UI["Tracon board<br/>(Safari)"]
  end
  subgraph Mac
    D["tracond<br/>Node, port 7878"]
    T["Terminal.app<br/>every tab"]
    C["Claude Code<br/>sessions"]
    H["hook.sh"]
    L["Claude Code logs<br/>~/.claude/projects"]
    F["antfarm.mjs<br/>personas + WebKit"]
  end
  UI -- "HTTP and live updates (SSE)" --> D
  D -- "read tabs, type keys (JXA)" --> T
  T --- C
  C -- "hook events" --> H
  H -- "POST /hook on 127.0.0.1" --> D
  D -- "reads" --> L
  D -- "starts runs" --> F
```

1. **tracond** (`tracond/tracond.mjs`) is a small Node server with no dependencies. Every 2 seconds it asks
   Terminal, through its scripting interface (JavaScript for Automation), for each tab's tty, processes and
   visible text.
2. For each tab running Claude Code, it parses the screen (`tracond/lib/screen.mjs`) for an open menu
   (a permission prompt or a question), the working spinner or the "done" line. It also reads the end of the
   session's transcript (`tracond/lib/transcript.mjs`) for the model, branch, context used and last reply.
3. **hook.sh** is installed as an async Claude Code hook on 11 events. It tells tracond, over loopback, which
   tool is running, which files changed, what you asked and when a turn ends. Claude never waits for it.
4. The **board** (`ui/`) is plain HTML, CSS and JavaScript served by tracond. It gets live updates over
   Server-Sent Events and sends your actions back as JSON.
5. **Actions are keystrokes.** tracond types into the tab with Terminal's `do script`: arrow keys and Return
   to pick a menu option, your text and Return to send a message, Ctrl-C to stop.

Nothing goes through a third-party server. The iPad talks to tracond directly, on your Wi-Fi or over
Tailscale.

## Requirements

- A Mac with **Terminal.app**. Tracon reads and types into Terminal's tabs; it doesn't see other terminal
  apps (iTerm2, Ghostty, Warp, the VS Code terminal).
- **Node.js 22** or later.
- **Claude Code**, the `claude` command. Tracon was built against Claude Code 2.1.329 and 2.1.330. It reads
  Claude Code's screen, so a big change to that layout may need a fix in `tracond/lib/screen.mjs`.
- An **iPad** or iPhone with Safari. Other modern browsers work too.
- Optional: **Tailscale** on the Mac and the iPad, to use the board away from home.
- Optional, for the ant farm: npm and Playwright's WebKit ([set up below](#ant-farm)).

## Quick start

```sh
git clone https://github.com/harshsahu1/tracon.git
cd tracon
./tracon.sh hooks     # add Tracon's hook to ~/.claude/settings.json (backs it up first)
./tracon.sh open      # start tracond in its own Terminal window
./tracon.sh status    # print the address to open on the iPad
```

On the iPad:

1. Open the address from `./tracon.sh status` in Safari, for example `http://<your-mac>.local:7878`.
2. Tap **Show code on Mac**. A 6-digit code appears as a notification on the Mac and in tracond's window.
   Type it on the iPad.
3. Optional: tap Share › **Add to Home Screen** for a full-screen app. The Home Screen app keeps its own
   login, so it asks for a code once more.

To start tracond whenever you log in to the Mac, run `./tracon.sh login on`.

> [!NOTE]
> tracond runs inside a Terminal window (`tracond.command`), so it uses Terminal's own permission to read
> and type into Terminal's tabs, and macOS doesn't ask for Automation access. If tracond crashes,
> `tracond.command` starts it again after 5 seconds.

## Using the board

### The list

| Section | What it means | What you can do |
| --- | --- | --- |
| **Needs you** | A permission prompt or a question is open, or Tracon raised an alert | Tap an option on the card. Swipe a permission card right to allow, left to deny. |
| **Ready for review** | Claude finished its turn | Swipe right to say "continue", left to mark it reviewed |
| **Working** | Claude is busy | See the current step and how long it has run. Stop it from the panel. |
| **Idle** | Waiting for your next message. A finished session moves here when you mark it reviewed, or after 45 minutes. | Send a message |
| **Other terminals** | Tabs that aren't Claude: shells, dev servers, builds. Folded away at first. | See the screen, type a command, send Ctrl-C |

Each session gets a callsign from its folder (`billing-api` becomes `BIA 1`) and a ring showing how much
context is left before Claude compacts the conversation.

### The session panel

Tap a session to open its panel:

- **Summary**: the open question, or what the session is doing now and its last 10 minutes of activity. A
  finished session shows its report, rendered from Markdown. Below that are its recent steps: your prompts
  and its tool calls.
- **Terminal**: the tab's live screen.
- **Changes**: the files changed in this task, with lines added and removed.

The message box sends text to the session. Common replies are one tap: **Continue**, **Run the tests**,
**Commit this**, **Explain the change** and **Stop and summarize**. **Show on Mac** brings the tab to the
front on the Mac.

![The panel of a finished session: its report rendered from Markdown and the three files it changed.](docs/review.png)

### More

- **New session** opens a Terminal window in a folder you pick and runs `claude` there with your task and
  model. The folders offered are those of your running sessions, plus every folder in `~/Documents/repos`
  ([to change that](#configuration-and-files)).
- **Message several sessions** (the broadcast button, or B) sends the same message to several sessions at
  once, such as "Commit your work with a clear message, then stop."
- **Images**: tap the photo button, paste a screenshot or drop images onto the board. The iPad shrinks large
  ones to 2000 px on the long side and uploads them to the Mac. They go into your next message as
  `[Image #1]`, `[Image #2]` and so on, up to 6 at a time.
- **Radar** (S) shows the same sessions as targets on a radar screen. The closer to the center, the sooner a
  session needs you.
- **Alerts** move a session to Needs you:
  - **7700**: the same command failed 3 times in a row.
  - **7600**: no new output for 10 minutes while working.

  **Stop and summarize** interrupts the session and asks it what is failing. **Let it continue** mutes the
  alert for 5 minutes.
- **On an iPhone** (900 px wide or less), the panel opens full screen with a back button, and swiping back
  works too.

<p align="center">
  <img src="docs/radar.png" alt="Radar view. Each session is a target, and the ones that need you sit near the center." width="68%">
  &nbsp;
  <img src="docs/iphone.png" alt="The board on an iPhone." width="26%">
</p>

### Keyboard shortcuts

With a keyboard on the iPad, or in a browser on the Mac:

| Keys | Action |
| --- | --- |
| ↑ ↓ or J K | Move between sessions |
| A · D | Allow · deny |
| 1 to 9 | Pick that option |
| R or / | Write a message |
| I | Add images |
| N | Next session that needs you |
| S | Radar |
| B | Message several sessions |
| U · F | Usage · ant farm |
| ? | How it works |
| Esc | Close the sheet or the panel |

## Usage screen

![Usage for the last 7 days: tokens by type, lines changed, Claude's working time, prompts, and charts by day.](docs/usage.png)

The chart button (U) shows how much you've used Claude Code today, in the last 7 or 30 days, or all time:

- tokens, split into written by Claude, new input, cache writes and cache reads;
- lines added and removed, and files changed;
- how long Claude worked, your prompts and the tool calls;
- charts by hour or by day, and bars by account, project, model and tool.

tracond reads Claude Code's own logs (`~/.claude/projects/**/*.jsonl`, and those of [other
accounts](#several-claude-code-accounts)). The first scan reads them all, which took about 3 seconds for
1.2 GB of logs. After that it reads only what's new, once a minute and each time the screen asks (every 5
seconds while it's open). Totals are kept per log and per day in `~/.tracon/stats.json`, so they're still
there after Claude Code deletes old logs, which it does after about a month.

**How tokens are counted.** Claude Code writes each reply to its log as several lines, and its own stats add
up every line. Tracon counts the same way, so its numbers match Claude Code's. The screen also gives the
total counting each reply once, which is what the API actually processed. The all-time total starts from
Claude Code's saved totals (`stats-cache.json`) and adds what has been logged since.

### Several Claude Code accounts

Every folder in your home named `.claude` or `.claude-<name>` that has a `projects/` folder counts as an
account. For example, a second account run with `CLAUDE_CONFIG_DIR=~/.claude-work`. Usage covers all of
them, broken down by account, and tracond looks for transcripts in all of them.

## Ant farm

![The ant farm. Six personas tried a shop and three reached the goal. Findings are grouped worst first, each with a quote and a fix.](docs/farm.png)

A run sends up to 8 AI personas through your site. Each is a different kind of person, and each tries one
goal you give, like "find the price and start a free trial", in a real browser, thinking out loud before
every step.

- **Start a run** from the board: the ant button (F), then **New run**. Give the address, the goal, how many
  personas, the model and which Claude Code account to use. Sites on your Mac, like
  `http://localhost:3000`, work too.
- **Watch it live.** Two personas go at a time, each in its own headless WebKit, as an iPhone 15 or a
  1280×800 laptop. A persona takes a minute or two.
- **Read the findings.** When everyone is done, their problems are grouped worst first, with a quote and a
  fix for each. **Send to a Claude session** types a finding into the session you pick, after you've read
  and edited the message.
- **Replay a visit.** Tap a persona to step through every screen they saw, with what they were thinking and
  what they did. ← and → step through it.
- **Run again**, **Stop the run** and **Delete** are on the run's card. Only one run goes at a time.

The personas, in the order a run uses them:

| Persona | Device | Patience |
| --- | --- | --- |
| Priya, 34, runs a small bakery and checks the site on her phone between customers | iPhone | low |
| Daniel, 41, a CTO comparing vendors, skeptical of marketing | laptop | low |
| Margaret, 67, a retired teacher with weak eyesight who reads every word | laptop | high |
| Arjun, 21, a college student with no money to spend right now | iPhone | medium |
| Sofia, 29, a designer whose first language is Spanish | iPhone | medium |
| Chen, 45, a careful researcher comparing alternatives | laptop | high |
| Rahul, 38, a busy father using his phone with one hand | iPhone | low |
| Aisha, 24, who has never used a product like this | iPhone | medium |

Patience sets how many actions a persona takes before giving up: 8 (low), 15 (medium) or 25 (high).

**Set up once:**

```sh
cd antfarm
npm install
npx playwright install webkit
```

**From a terminal:**

```sh
node antfarm/antfarm.mjs --url https://example.com --goal "Find the price and start a free trial"
```

| Option | Default | |
| --- | --- | --- |
| `--count` | 6 | How many personas, 1 to 8 |
| `--model` | `sonnet` | The model each persona uses, such as `haiku` or `opus` |
| `--parallel` | 2 | How many go at once, 1 to 3 |
| `--account` | `~/.claude`, or `CLAUDE_CONFIG_DIR` if set | Which Claude Code account to use, such as `~/.claude-work` |

The board shows runs started from a terminal too.

**How it works.** Each persona is a headless Claude Code session (`claude -p`) that runs on your existing
Claude Code login, so you don't need an API key. It has no built-in tools at all (`--tools ""`), only a
browser through Microsoft's Playwright MCP server (`@playwright/mcp`, pinned in `antfarm/package.json`).
Browser tools a visitor wouldn't have are turned off: running JavaScript, the console, network requests,
resizing and uploading files. Personas use made-up details in forms, never type a password or a card, and
stop before paying. Playwright refuses `file://` pages, and a persona is stopped after 12 minutes.

**Results** are kept in `~/.tracon/antfarm/<run>/`: `run.json` (personas, outcomes, findings, tokens),
`log.txt`, and for each persona `steps.json` and the screenshots.

**Cost.** Runs count toward that Claude Code account's usage. One persona on Haiku used about 95K tokens,
mostly cached reads. Each run shows its own total.

## Away from home with Tailscale

`.local` and `192.168…` addresses only work on the same Wi-Fi. [Tailscale](https://tailscale.com) puts the
Mac and the iPad on a private, encrypted network, so the board works from any network and nothing is opened
to the internet.

1. **On the Mac**, install Tailscale and log in.
2. **On the iPad**, install Tailscale from the App Store, log in with the same account, allow the VPN
   configuration and leave it switched on.
3. **Open the Tailscale address** that `./tracon.sh status` prints, such as `http://<mac-name>:7878`. Use
   it at home too, so one Home Screen icon works everywhere.
4. **Pair while you're near the Mac**, because the code appears on the Mac's screen. After that it works from
   anywhere.

To refuse every connection except this Mac and Tailscale devices, run `./tracon.sh access tailscale`. This
is safer when the Mac is on public Wi-Fi. `./tracon.sh access lan` lets the local network in again.

- The Mac has to be awake. With the lid closed it usually sleeps, and then the iPad can't reach it.
- Tailscale logs a device out after 180 days by default. To keep the Mac logged in, open the Tailscale admin
  console, go to Machines, open the Mac's ⋯ menu and choose **Disable key expiry**.

## Commands

| Command | What it does |
| --- | --- |
| `./tracon.sh open` | Run tracond in its own Terminal window, started again if it crashes |
| `./tracon.sh start` | Run tracond in this window instead (Ctrl-C stops it) |
| `./tracon.sh stop` | Stop tracond |
| `./tracon.sh restart` | Restart tracond, in place in its own window |
| `./tracon.sh status` | Whether it's running, the addresses to open, who may connect, whether it starts at login |
| `./tracon.sh pair` | Show a new pairing code on the Mac |
| `./tracon.sh login on` / `off` | Start tracond whenever you log in to the Mac, or stop doing that |
| `./tracon.sh access tailscale` / `lan` | Who may connect: this Mac and Tailscale devices only, or the local network too |
| `./tracon.sh hooks` / `unhooks` | Add or remove Tracon's hook in `~/.claude/settings.json` |
| `./tracon.sh` | List the commands |

`login on` writes a launch agent, `~/Library/LaunchAgents/local.tracon.plist`, which opens
`tracond.command` in Terminal at login. macOS lists it under System Settings › General › Login Items &
Extensions, where you can also switch it off.

## Configuration and files

| Setting | Default | What it does |
| --- | --- | --- |
| `TRACON_PORT` environment variable | `7878` | The port tracond listens on. `tracon.sh`, `tracond.command` and `hook.sh` read it too. |
| `access` in `~/.tracon/config.json` | `lan` | `lan`: this Mac, the local network and Tailscale. `tailscale`: this Mac and Tailscale only. Set it with `./tracon.sh access`. |
| `tokens` in `~/.tracon/config.json` | none | The paired devices, as `{ hash, name, created }`. Delete an entry to unpair that device. |
| `CLAUDE_CONFIG_DIR` environment variable | not set | If tracond starts with it set, that folder counts as an account too. |
| `CLAUDE_BIN` environment variable (ant farm) | found on the PATH | The `claude` command the ant farm runs. Without it, the runner also looks in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`. |

tracond re-reads `config.json` within 2 seconds of a change, so editing it needs no restart. When a device's
token is removed, that device's open board is cut off.

**Folders for New session.** The New session sheet offers the folders of your running Claude sessions, plus
every folder directly inside `~/Documents/repos`. To offer other folders, change `allowedDirs()` in
`tracond/tracond.mjs`.

**What tracond keeps** in `~/.tracon/`:

| Path | What |
| --- | --- |
| `config.json` | The access mode and the paired devices (token hashes only). Readable only by you. |
| `stats.json` | Usage totals per log and per day |
| `uploads/YYYY-MM-DD/` | Images sent from the iPad, readable only by you and deleted after 7 days |
| `antfarm/<run>/` | Ant farm runs |

## Hooks

`./tracon.sh hooks` adds `tracond/hook.sh` to 11 Claude Code events in `~/.claude/settings.json`:
`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Notification`,
`PermissionRequest`, `Stop`, `PreCompact`, `PostCompact` and `SessionEnd`.

- Each hook is `async` with a 5-second timeout, so Claude never waits for it.
- The script first saves a dated backup (`settings.json.tracon-backup-<time>`) and leaves your other settings
  alone.
- Running sessions pick the hooks up without a restart.
- `./tracon.sh unhooks` removes them.

The hook forwards the event to tracond on `127.0.0.1`, with the tab's tty. Hook processes have no terminal
of their own, so `hook.sh` walks up its parent processes to find it. tracond accepts hook events only from
this Mac.

Hooks are added to the main account (`~/.claude`) only. For another account, add the same entries to its
`settings.json`. A session that hasn't fired a hook yet is matched to its transcript by the text on its
screen, when the match is certain. Otherwise its model and context show as "—" until its next step.

Tracon works from the screen alone without hooks, but then it can't show recent steps or changed files, or
flag a command that keeps failing.

## How actions reach the Mac

Every action is typed into the Terminal tab with Terminal's `do script`, which always ends with Return:

| On the iPad | Typed into the tab |
| --- | --- |
| Pick a menu option | ↑ or ↓ to that option, then Return. tracond reads the menu again first, and refuses if it changed. |
| Send a message | Your text and Return, then Return again on its own |
| Send images | Each image's file path as a bracketed paste, as when you drag a file into Terminal, then your text and Return |
| Stop, or close a menu | Ctrl-C, at most once every 4 seconds, because a second Ctrl-C quits Claude |
| Show on Mac | Brings the tab's window to the front |
| New session | Opens a Terminal window, `cd`s to the folder and runs `claude "<task>"` |

Quirks of Claude Code in Terminal that shaped this:

- **Esc can't be sent.** Terminal adds Return, and Esc followed by Return reads as Alt+Return. Ctrl-C closes
  menus instead.
- **Long messages.** Claude Code treats a long chunk of typed text as a paste and doesn't send it on the
  Return that follows, so tracond presses Return once more. If the message had already gone, that Return
  lands on an empty prompt and does nothing.
- Line breaks in a message are sent as spaces.

## Security

- **Pairing.** The board's data and actions need a token. A device gets one by typing the 6-digit code
  shown on the Mac. A code allows 5 tries and is valid for 15 minutes.
- **Tokens.** Each paired device has its own random token. Only its SHA-256 hash is stored, in
  `~/.tracon/config.json`. To unpair a device, tap **Unpair this iPad** in the board's ⋯ sheet, or delete its
  entry from the file. Its live board closes within 2 seconds.
- **Who may connect.** This Mac, always. Tailscale devices, when they arrive on the Mac's own Tailscale
  address. The local network, unless `access` is `tailscale`. Internet addresses, never. tracond listens on
  IPv4 only.
- **Hook events** are accepted only from this Mac.
- **Uploads** must really be JPEG, PNG, GIF or WebP, which tracond checks from the file's first bytes, and
  15 MB at most.
- **New session** starts only in the folders on its list, and runs only `claude`.
- **Anyone with a paired device can type into your terminals.** Pair only your own devices, and use
  `access tailscale` on networks you don't trust.
- **The board uses plain HTTP.** Over Tailscale the connection is encrypted by Tailscale (WireGuard). On a
  local network it isn't.
- **Ant farm** personas have only a browser: no shell and no files. A website could still try to trick a
  persona, so read a finding before you send it to a session.

## HTTP API

The board uses this API, and you can script it too. Send the token as `Authorization: Bearer <token>`, or
as `?token=` where a header isn't possible (the live updates and ant farm screenshots).

| Request | Token | What it does |
| --- | --- | --- |
| `GET /` and the board's files | no | The board (`ui/`) |
| `POST /api/pair/start` | no | Show a pairing code on the Mac |
| `POST /api/pair` with `{code, name}` | no | Trade the code for a token: `{token}` |
| `GET /api/events` | yes | Live state, as Server-Sent Events (`event: state`) |
| `GET /api/state` | yes | The same state once, as JSON |
| `POST /api/act` | yes | An action (below) |
| `POST /api/upload` | yes | An image as the raw body, with its `content-type`. Returns `{id, bytes}`. |
| `GET /api/folders` | yes | The folders New session may use |
| `GET /api/stats?range=today` | yes | Usage for `today`, `7d`, `30d` or `all` |
| `POST /api/unpair` | yes | Forget this device's token |
| `GET /api/farm` | yes | Ant farm runs, the accounts, whether it's installed |
| `GET /api/farm/run?id=<run>` | yes | One run with every persona's steps |
| `GET /api/farm/shot?id=<run>&p=<persona>&f=<file>` | yes | One screenshot |
| `POST /api/farm/start` with `{url, goal, count, model, account}` | yes | Start a run |
| `POST /api/farm/stop` or `/api/farm/delete` with `{id}` | yes | Stop or delete a run |
| `POST /hook` | this Mac only | Hook events from `hook.sh` |

Actions for `POST /api/act`. `tty` names the tab, such as `ttys003`.

| `action` | Fields | What it does |
| --- | --- | --- |
| `send` | `tty`, `text`, `images` (upload ids, up to 6) | Types a message |
| `choose` | `tty`, `index`, `expect` (the option's text) | Picks a menu option |
| `cancel` | `tty` | Ctrl-C, if a menu is open or Claude is working |
| `ctrlc` | `tty` | Ctrl-C in any tab |
| `focus` | `tty` | Brings the tab to the front on the Mac |
| `park` | `tty` | Marks a finished session as reviewed |
| `unsquawk` | `tty` | Mutes an alert for 5 minutes |
| `new` | `dir`, `task`, `model` (`opus`, `sonnet` or `haiku`) | Opens a new session |

For example, to list the tabs from the Mac:

```sh
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:7878/api/state \
  | jq '.tabs[] | {tty, kind, status, folder}'
```

## Project layout

```text
tracon/
├── tracon.sh               command-line tool: open, stop, status, pair, login, access, hooks
├── tracond.command         runs tracond in a Terminal window, restarts it after a crash
├── tracond/
│   ├── tracond.mjs         the server: polling, state, pairing, actions, uploads, the API
│   ├── hook.sh             the Claude Code hook (async; finds the tab's tty)
│   ├── install-hooks.mjs   adds or removes the hook in ~/.claude/settings.json
│   └── lib/
│       ├── terminal.mjs    Terminal through JXA: read every tab, type into one, open a window
│       ├── screen.mjs      reads Claude Code's screen: menus, spinner, done line, last reply
│       ├── transcript.mjs  reads the end of a transcript: model, context, last prompt
│       ├── stats.mjs       usage from Claude Code's logs, kept in ~/.tracon/stats.json
│       └── accounts.mjs    finds every Claude Code account folder
├── ui/                     the board: plain HTML, CSS and JavaScript, no build step
│   ├── index.html
│   ├── tracon.css          the look
│   ├── live.js             the connection, live state and actions
│   ├── ui.js               the list and the session panel
│   ├── app.js              pairing, sheets, gestures, keys and start-up
│   ├── md.js               renders Claude's Markdown safely
│   ├── images.js           picks, shrinks and uploads images
│   ├── scope.js            the radar view
│   ├── usage.js            the usage screen
│   └── farm.js             the ant farm view
├── antfarm/
│   ├── antfarm.mjs         the ant farm runner
│   └── package.json        pins @playwright/mcp
└── docs/                   screenshots for this README
```

## Development

There's no build step, and everything except the ant farm runs on Node's standard library.

- Run tracond in the foreground with `./tracon.sh start` (or `node tracond/tracond.mjs`) to watch its log.
- The board's files are served as they are, without caching. Edit `ui/` and reload the page.
- After changing `tracond/`, run `./tracon.sh restart`.
- `/?once=1` loads the state once instead of live, which is handy for screenshots. `?s=ttys003&tab=terminal`
  opens that tab's panel.
- **Don't test actions on sessions you care about.** Start a throwaway session with New session, or with
  `POST /api/act` and `{"action": "new", ...}`, and test on that.
- Claude Code's screen is parsed with regular expressions in `tracond/lib/screen.mjs`. If a Claude Code
  update changes its layout and sessions show the wrong state, look there first.

## Troubleshooting

| Problem | What to try |
| --- | --- |
| The board says **Not paired** | Tap **Show code on Mac**, or run `./tracon.sh pair`, then type the code. |
| "Tracon accepts connections only through Tailscale" | `access` is `tailscale`. Connect the device to Tailscale and open the Tailscale address, or run `./tracon.sh access lan`. |
| The board can't reach the Mac | Check that tracond is running (`./tracon.sh status`), the Mac is awake, and both devices are on the same Wi-Fi or on Tailscale. |
| No tabs show up | Tracon only sees Terminal.app. If tracond was started outside Terminal, macOS may have refused it control of Terminal, and the error shows in the board's top bar. Start it with `./tracon.sh open`, or allow it in System Settings › Privacy & Security › Automation. |
| Model and context show "—" | The session hasn't fired a hook yet and couldn't be matched to its transcript. Run `./tracon.sh hooks`. It fills in at the session's next step. |
| A message didn't send | A menu may be open in that tab; pick an option first. If Claude Code changed how it handles pasted text, press Return on the Mac. |
| tracond keeps stopping | `tracond.command` gives up after 5 quick crashes in a row, and the error is in its window. The port may be taken: set `TRACON_PORT`. |
| Usage is empty at first | The first scan of the logs takes a few seconds. The screen shows its progress. |
| Ant farm says it isn't installed | Run `npm install` and `npx playwright install webkit` in `antfarm/`. |

## Uninstall

```sh
./tracon.sh login off   # stop starting at login
./tracon.sh unhooks     # remove the hook from ~/.claude/settings.json
./tracon.sh stop
rm -rf ~/.tracon        # paired devices, usage totals, uploads and ant farm runs
```

## Limitations

- macOS and Terminal.app only.
- Tracon reads Claude Code's screen, so it depends on Claude Code's layout. It was built against versions
  2.1.329 and 2.1.330.
- Esc can't be typed into a tab ([why](#how-actions-reach-the-mac)).
- Only one ant farm run goes at a time.
- The Mac has to be awake.

## License

Tracon is open source under the [MIT License](LICENSE).
