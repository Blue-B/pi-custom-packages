# pi-elapsed-timer

Shows how long pi has been working on the current request. The working row above
the editor updates once a second:

```text
4분 33초 동안 작업 중입니다 · 도구 실행
```

The row can show `응답 중` (assistant response), `도구 실행` (tool) or `입력 대기`
(waiting for input). When the run ends, the normal working message returns and
the footer keeps its total, for example `✓ 4분 33초`.

## Install

From a local clone of this repository:

```bash
pi install ./packages/pi-elapsed-timer
```

Then run `/reload` in pi. The repository's root bundle includes this package too:

```bash
pi install git:github.com/Blue-B/pi-custom-packages
```

If you already use a standalone `~/.pi/agent/extensions/elapsed-timer.ts`, disable
or move that file outside the extensions directory before loading this package.
Do not load both copies: they would update the same working message and footer.

## Timing

The timer uses a monotonic clock from `agent_start` to `agent_end`, including
tool calls and input waits. It shows whole seconds and leaves the previous
footer total in place for runs shorter than one second. The working row shows
input waits before active tools, and active tools before assistant responses.

The timer keeps no request history. It adds no commands, disk writes, model
calls, or per-token callbacks. Non-interactive runs do not display the timer.

## Requirements and tests

Targets the Pi 1.12 extension API. No additional runtime dependencies.
The Node.js tests simulate lifecycle events and the monotonic clock.

From this package directory:

```bash
node --experimental-strip-types --test tests/*.test.mjs
```

MIT. See [LICENSE](./LICENSE).
