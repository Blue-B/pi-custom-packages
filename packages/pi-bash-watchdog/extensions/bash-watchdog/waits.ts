// Deliberately match only a small set of Bash idioms, not arbitrary shell text.
// The guard runs BEFORE any side effects. It never removes a sleep or replays a command.
const clockLoop = /^while\s+\[\s+"?\$\(date +\+%H%M(%S)?\)"?\s+-lt\s+(\d{4}|\d{6})\s+\]\s*;\s*do\s+sleep\s+(\d+(?:\.\d+)?)s?\s*;\s*done(?=\s|;|$)/;
const leadingSleep = /^sleep[ \t]+(\d+(?:\.\d+)?)([smh]?)[ \t]*(?=;|&&|\r?\n|$)/;
const scales: Record<string, number> = { "": 1, s: 1, m: 60, h: 3600 };

function clockDelay(match: RegExpExecArray, now: Date): number {
  const target = match[2];
  if (target.length !== (match[1] ? 6 : 4)) return 0;
  const h = Number(target.slice(0, 2));
  const m = Number(target.slice(2, 4));
  const s = Number(target.slice(4) || 0);
  if (h > 23 || m > 59 || s > 59) return 0;
  // The date loop tests "less than" today, not "wait until tomorrow".
  const then = new Date(now);
  then.setHours(h, m, s, 0);
  const interval = Number(match[3]);
  const seconds = (then.getTime() - now.getTime()) / 1000;
  // A check just before the target still sleeps the whole polling interval.
  return interval > 0 && seconds > 0 ? Math.ceil(seconds / interval) * interval : 0;
}

function unguardedPoll(script: string, threshold: number): boolean {
  // Only a simple, bounded readiness loop following a background launch.
  // Ignore heredocs and multiline quoting rather than treating payload text as code.
  if (!script.includes("break") || !script.includes("&") || script.includes("<<")) return false;
  let launched = false;
  for (const line of script.split("\n")) {
    if (line.length > 4096 || /['"]/.test(line.replace(/"[^"]*"|'[^']*'/g, ""))) return false;
    const code = line.trim();
    if (!code || code.startsWith("#")) continue;
    if (/(?:^|[ \t])&$/.test(code)) launched = true;
    if (!launched || !code.startsWith("for ")) continue;
    const poll = /^for +\w+ +in +(?:\$\(seq +1 +(\d+)\)|\{1\.\.(\d+)\}); *do +(.+?); *sleep +(\d+(?:\.\d+)?); *done(?:\s*;|$)/.exec(code);
    if (!poll || !poll[3].includes("break") || /\b(?:kill|pgrep|ps|wait|exit|return|FATAL)\b|\/proc\//.test(poll[3])) continue;
    if (Number(poll[1] ?? poll[2]) * Number(poll[4]) >= threshold) return true;
  }
  return false;
}

export function waitIssue(command: string, timeout: number, threshold: number, now = new Date()): string | undefined {
  if (!threshold || !command.includes("sleep")) return;
  const body = command.trimStart();
  const approved = /^# pi-watchdog:wait-ok[ \t]*(?:\r?\n|$)/.test(body);
  const script = body.replace(/^(?:#[^\n]*\n\s*)+/, "");
  const start = leadingSleep.exec(script);
  // "sleep 20; while ... clock ...": the clock deadline includes the initial sleep.
  const rest = start ? script.slice(start[0].length).replace(/^(?:;|&&)?\s*/, "") : script;
  const clock = clockLoop.exec(rest);
  const sleep = start ? Number(start[1]) * scales[start[2]] : 0;
  const delay = clock ? sleep + clockDelay(clock, new Date(now.getTime() + sleep * 1000)) : sleep;
  if (delay > 0 && delay >= timeout) {
    return `Initial wait (${delay}s) uses the entire ${timeout}s timeout. Check state now; if the wait is required, allow time for the actual work too.`;
  }
  if (approved) return;
  if (delay >= threshold) {
    return `Initial idle wait of ${delay}s. Check the current state now. For required work, use a completion signal or a bounded readiness check; finish and verify it before reporting.`;
  }
  if (unguardedPoll(script, threshold)) {
    return "Background launch followed by a long readiness poll without a failure check. Capture pid=$! immediately, stop polling if kill -0 \"$pid\" fails, inspect the log and fix the failure. For a service use pi-wait-ready PID LIMIT_SECONDS PROBE [ARGS...].";
  }
}
