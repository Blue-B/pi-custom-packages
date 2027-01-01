# pi-bash-watchdog

> Guards the bash tool timeout: converts millisecond-style mistakes (120000 to 120s), caps foreground dev-server commands, and fills a sane default so sessions never hang on a stuck command.

## Why

The pi bash tool's timeout unit is **seconds**, but models frequently pass millisecond-style values (e.g. `120000` meaning 120 seconds, which become 33 hours). A foreground server (npm run dev, uvicorn, etc.) passed without `nohup` or `&` will hold the session in "Working…" until the timeout expires, potentially hours. And when no timeout is passed at all, a stuck command hangs the session indefinitely.

`pi-bash-watchdog` hooks every `bash`/`Shell` tool call and:

- **Default fill.** If no timeout is set, applies a configurable default (300s).
- **Millisecond detection.** Values ≥ 10,000 are assumed to be milliseconds and divided by 1000.
- **Hard cap.** Values exceeding the maximum (1800s) are clamped.
- **Foreground server cap.** Commands matching common long-running patterns (dev servers, Python servers) get a shorter limit (120s) when the model passed no timeout. An explicit timeout is kept.

It also registers the command `/bash-watchdog-status` so you can inspect the current policy at runtime.

## Install

```bash
git clone https://github.com/Blue-B/pi-custom-packages.git
cd pi-custom-packages
pi install ./packages/pi-bash-watchdog
```

After install, run `/reload` in pi to activate.

### Waits and batching

Before execution, the watchdog asks the agent to reconsider long **leading** literal
sleeps, simple local `date +%H%M` / `%H%M%S` less-than wait loops, and common
single-line counted readiness polls after background launches that omit failure
checks. It blocks only that call, including inside codemode. It never rewrites
shell code, skips ahead to dependent work, or kills a task for being quiet.
It is a heuristic, not a shell parser: embedded code, complex loops and external
scripts may not be detected. Put `# pi-watchdog:wait-ok` on its own first line for
a necessary wait. This retains timeout protection. Allow enough time for the work
afterwards: a delay consuming the full timeout is still rejected.

For a long-running service, capture `pid=$!` immediately after launch and check
that it stays alive while probing readiness. The optional Bash helper is in
`extensions/bash-watchdog/pi-wait-ready` (GNU timeout required):

```bash
pi-wait-ready "$pid" 60 bash -c 'test -s "$1"' _ "$ready_file"
```

Run it by path or link it on PATH. Use a fresh file. A probe returns 0 for
ready, 1 for retry, anything else for failure. Probes are bounded and back off to
4s. The helper does not stop the service. For a finite job use `wait "$pid"` and
verify its output instead.

When codemode is available, three consecutive single check/shell results can
suggest batching independent probes via `Promise.allSettled` once per run.
This is a contextual hint for the next model step, not automatic parallelization.
Dependent work should stay ordered. Already batched calls reset the streak.

### Requirements

- Tested on Pi 1.12; run `npm test` with Node 22.19+.

## Usage

Once installed, the watchdog works automatically on every bash tool call. No manual action needed.

### Bypass a single command

Add `pi-watchdog:disable` in the command, or set the env var:

```bash
PI_BASH_WATCHDOG_DISABLE=1 some-command
```

### Check current policy

```
/bash-watchdog-status
```

## Configuration via environment variables

All options are read at extension load time (before starting a pi session). Set them in your shell profile or pi launcher environment.

| Variable | Default | Description |
|----------|---------|-------------|
| `PI_BASH_WATCHDOG_DEFAULT_SEC` | `300` | Timeout in seconds applied when the model passes no timeout. |
| `PI_BASH_WATCHDOG_MAX_SEC` | `1800` | Absolute maximum timeout in seconds. Any value above this is clamped. |
| `PI_BASH_WATCHDOG_FOREGROUND_SEC` | `120` | Timeout for commands identified as foreground long-runners (dev servers, etc.) when none was passed. |
| `PI_BASH_WATCHDOG_WAIT_SEC` | `30` | Initial idle delay or minimum potential unguarded poll length in seconds. `0` disables wait checks. |
| `PI_BASH_WATCHDOG_BATCH` | `on` | `off` disables the batching suggestion. |
| `PI_BASH_WATCHDOG_NOTIFY` | `"all"` | Notification verbosity: `"all"` – show effective timeout for every bash call (info for benign, warning for corrections). `"corrections"` – quiet unless a ms-style mistake or cap was applied. `"off"` – fully silent. |
| `PI_BASH_WATCHDOG_QUIET=1` | – | Shorthand for `NOTIFY=off`. If set, overrides `PI_BASH_WATCHDOG_NOTIFY`. |

## Commands

| Command | Description |
|---------|-------------|
| `/bash-watchdog-status` | Show current timeout policy (default, max, foreground cap, notify mode). |

## Project layout

```
pi-bash-watchdog/
  extensions/
    bash-watchdog/
      index.ts      # the extension (hooks bash tool calls)
  package.json
  README.md
  LICENSE
```

## License

MIT
