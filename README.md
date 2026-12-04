<p align="center">
  <img src="docs/hero.png" alt="Tracon: air traffic control for Claude Code. Every Terminal tab on your Mac, live on your iPad, where you approve, review and steer your sessions with a tap." width="100%">
</p>

<h3 align="center">Run 10+ Claude Code sessions. Never miss the one waiting on you.</h3>

<p align="center">
  Tracon turns every Terminal tab on your Mac into a live flight strip on your iPad.<br>
  Tap to approve, reply or stop, and it's typed straight into the right tab.
</p>

<p align="center">
  <a href="#quick-start"><b>Quick start</b></a> ·
  <a href="docs/guide.md"><b>Full guide</b></a> ·
  <a href="LICENSE"><b>MIT license</b></a>
</p>

## What it does

- 🟠 **Approve from anywhere.** Permission prompts and questions land on a card. Tap an option, or swipe right to allow.
- 🟢 **Review what landed.** Every finished session shows its report, the files it changed and its live terminal.
- 🔵 **Watch the work.** See what each session is doing right now, and stop it when it goes wrong.
- 📡 **Squawk alerts.** A session stuck in a failure loop (7700) or silent for 10 minutes (7600) jumps to the top.
- 🚀 **Launch and steer.** Start new sessions, message several at once, or drop a screenshot straight into the prompt.
- 📊 **Usage.** Tokens, lines changed and hours Claude worked, across all your Claude Code accounts.
- 🐜 **Ant farm.** AI personas try your website in a real browser and tell you where they got stuck.

| Review finished work | Every session on radar |
| :---: | :---: |
| ![A finished session's report and the files it changed](docs/review.png) | ![Radar view of every session](docs/radar.png) |
| **Know your usage** | **Let AI personas test your site** |
| ![Usage for the last 7 days](docs/usage.png) | ![Ant farm findings, worst first](docs/farm.png) |

<sub>Screenshots show sample data.</sub>

## Quick start

You need a Mac with Terminal.app, Node.js 22+ and Claude Code.

```sh
git clone https://github.com/harshsahu1/tracon.git && cd tracon
./tracon.sh hooks    # let Claude Code report each step to Tracon
./tracon.sh open     # start Tracon on your Mac
./tracon.sh status   # the address to open on your iPad
```

Open that address in Safari on your iPad and type the 6-digit code that appears on your Mac. Done.
Install [Tailscale](https://tailscale.com) on both to use it from anywhere.

## How it works

A tiny Node daemon with zero dependencies reads every Terminal tab through macOS scripting, follows Claude Code's
screen and hook events, and streams it all to the board. Your taps go back as real keystrokes in the right tab.

No cloud and no API keys. Devices pair with a one-time code, and you can lock it to Tailscale only.

**[Read the full guide →](docs/guide.md)** for every feature, the commands, configuration, the HTTP API, security and
troubleshooting.

## License

[MIT](LICENSE)
