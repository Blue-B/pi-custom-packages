/**
 * bash-watchdog.ts
 *
 * WHY: Prevent pi sessions from getting stuck forever in "Working..." when a model
 * launches a foreground server / Windows interop process, or passes a millisecond
 * timeout (e.g. 120000) to pi's bash tool, whose timeout unit is SECONDS.
 *
 * WHAT IT DOES:
 * - Adds a sane default timeout to bash calls with no timeout.
 * - Converts common ms-style timeout mistakes: 120000 -> 120 seconds.
 * - Caps excessively long timeouts.
 * - Uses a shorter default for likely foreground servers when the model gave no timeout.
 *
 * NOTIFICATIONS (PI_BASH_WATCHDOG_NOTIFY):
 * - "all" (default): show the effective timeout for EVERY command, BEFORE it runs,
 *   even ones we leave untouched, so you always know up-front how long it can run.
 *   Calm "info" for untouched / benign default-fill / server caps; loud "warning"
 *   only for genuine model mistakes (ms / over-cap).
 * - "corrections": stay silent unless we actually changed something (ms / cap / server).
 * - "off" (or PI_BASH_WATCHDOG_QUIET=1): apply fixes silently, no UI at all.
 *
 * BYPASS for a single command:
 *   # pi-watchdog:disable
 * or include:
 *   PI_BASH_WATCHDOG_DISABLE=1
 *
 * REVERT: delete this file and run `/reload` in pi (or start a new session).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { waitIssue } from "./waits.ts";

type BashInput = {
  command?: unknown;
  timeout?: unknown;
};

const DEFAULT_TIMEOUT_SEC = readPositiveInt("PI_BASH_WATCHDOG_DEFAULT_SEC", 300);
const MAX_TIMEOUT_SEC = readPositiveInt("PI_BASH_WATCHDOG_MAX_SEC", 1800);
const FOREGROUND_TIMEOUT_SEC = readPositiveInt(
  "PI_BASH_WATCHDOG_FOREGROUND_SEC",
  120,
);

type NotifyMode = "all" | "corrections" | "off";
const NOTIFY_MODE: NotifyMode = resolveNotifyMode();
const WAIT_SEC = process.env.PI_BASH_WATCHDOG_WAIT_SEC === "0"
  ? 0 : readPositiveInt("PI_BASH_WATCHDOG_WAIT_SEC", 30);
const CHECK_TOOLS = new Set(["read", "find", "ls", "grep", "bash", "Shell", "shell"]);

function resolveNotifyMode(): NotifyMode {
  if (process.env.PI_BASH_WATCHDOG_QUIET === "1") return "off";
  const raw = (process.env.PI_BASH_WATCHDOG_NOTIFY || "all").toLowerCase();
  if (raw === "corrections" || raw === "off") return raw;
  return "all";
}

function readPositiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function isBashTool(name: unknown): boolean {
  return name === "bash" || name === "Shell" || name === "shell";
}

function hasBypass(command: string): boolean {
  return (
    command.includes("pi-watchdog:disable") ||
    command.includes("PI_BASH_WATCHDOG_DISABLE=1")
  );
}

function isProbablyDetached(command: string): boolean {
  const c = command.toLowerCase();
  return (
    /\b(nohup|setsid|disown)\b/.test(c) ||
    /\bstart-process\b/.test(c) ||
    /\bstart-job\b/.test(c) ||
    /\s&\s*(?:#.*)?$/.test(command)
  );
}

function isLikelyForegroundLongRunner(command: string): boolean {
  if (isProbablyDetached(command)) return false;
  const c = command.toLowerCase();
  return (
    /\b(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|serve)\b/.test(c) ||
    /\b(uvicorn|gunicorn|fastapi|flask|streamlit|vite|next\s+dev)\b/.test(c) ||
    /\bpython\b.*\b(-m\s+http\.server|server|serve|app\.py)\b/.test(c) ||
    /\bnode\b.*\b(server|serve|standalone)\b/.test(c) ||
    /\btail\s+-f\b/.test(c)
  );
}

type Normalized = {
  value: number;
  explicit?: boolean; // the model chose this timeout itself
  msFrom?: number; // original ms-style value the model passed
  cappedFrom?: number; // pre-cap value (in seconds) before MAX clamp
};

function normalizeTimeout(raw: unknown): Normalized {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    // No usable timeout -> benign default fill (not a model mistake).
    return { value: DEFAULT_TIMEOUT_SEC };
  }

  let value = Math.ceil(raw);
  const out: Normalized = { value, explicit: true };

  // pi bash timeout is seconds. Models often pass tool API milliseconds.
  // 120000 should mean 120s, not 33 hours.
  if (value >= 10_000) {
    out.msFrom = raw;
    value = Math.ceil(value / 1000);
  }

  if (value > MAX_TIMEOUT_SEC) {
    out.cappedFrom = value;
    value = MAX_TIMEOUT_SEC;
  }

  out.value = value;
  return out;
}

export default function (pi: ExtensionAPI) {
  // Wait for evidence of serial probes. No extra model turn, no replay, no
  // mutation of user scripts or machine-readable tool outputs.
  let singleCalls = 0;
  let suggested = false;
  // Promise.allSettled can serialize a rejected Error as {}. Keep the reason
  // (never the command) visible on the enclosing codemode result.
  const blocked = new Map<string, string>();
  pi.on("tool_result", (event) => {
    if (event.toolName !== "codemode" || event.parentToolCallId) return;
    const reason = blocked.get(event.toolCallId);
    if (!reason) return;
    blocked.delete(event.toolCallId);
    return { content: [...event.content, { type: "text", text: reason }] };
  });
  pi.on("agent_start", () => {
    singleCalls = 0;
    suggested = false;
    blocked.clear();
  });
  pi.on("turn_end", ({ toolResults }, ctx) => {
    blocked.clear();
    if (suggested || process.env.PI_BASH_WATCHDOG_BATCH === "off") return;
    const result = toolResults.length === 1 ? toolResults[0] : undefined;
    const nested = result?.nestedCalls;
    let name = result?.toolName;
    if (name === "codemode" && nested?.complete && nested.calls.length === 1 && nested.calls[0].status === "ok") {
      name = nested.calls[0].name;
    }
    if (!name || !CHECK_TOOLS.has(name) || result?.isError) {
      singleCalls = 0;
      return;
    }
    singleCalls++;
    if (singleCalls < 3 || ctx.signal?.aborted || ctx.hasPendingMessages() ||
        !pi.getActiveTools().includes("codemode")) return;
    suggested = true;
    pi.sendMessage({
      customType: "bash-watchdog:batch",
      display: false,
      content: "Three single-tool rounds. If more independent checks are needed, group them in one codemode call with Promise.allSettled (up to 4 at once); combine remote reads per host. Keep dependent steps and writes ordered. Do not repeat work.",
    }, { deliverAs: "steer" });
  });

  pi.on("tool_call", (event, ctx) => {
    if (!isBashTool((event as { toolName?: unknown }).toolName)) return;

    const input = (event as { input?: BashInput }).input;
    if (!input || typeof input !== "object") return;
    const command = typeof input.command === "string" ? input.command : "";
    if (!command || hasBypass(command)) return;

    const before = input.timeout;
    const norm = normalizeTimeout(before);
    let next = norm.value;

    // A "correction" = model passed a real number we had to fix (ms / over-cap).
    // That is the only thing worth a loud warning.
    const corrected = norm.msFrom !== undefined || norm.cappedFrom !== undefined;

    let foregroundCapped = false;
    // An explicit timeout is a decision: builds and tests that mention a server name must not die at 120s.
    if (!norm.explicit && isLikelyForegroundLongRunner(command) && next > FOREGROUND_TIMEOUT_SEC) {
      next = FOREGROUND_TIMEOUT_SEC;
      foregroundCapped = true;
    }

    // Already a sane second value -> don't reassign, but in "all" mode we still
    // surface the effective timeout so the run-time is always visible up-front.
    const unchanged = before === next;
    if (!unchanged) input.timeout = next;

    const issue = waitIssue(command, next, WAIT_SEC);
    if (issue) {
      if (NOTIFY_MODE !== "off" && ctx.hasUI) {
        ctx.ui.notify("watchdog: 긴 대기 감지 · 실행 전 대기 방식 재검토", "warning");
      }
      const reason = "watchdog: this shell call did not start. " + issue +
        " If the delay is essential, use a sufficient timeout and put # pi-watchdog:wait-ok on its own first line. Do not re-run successful sibling calls.";
      if (event.parentToolCallId) blocked.set(event.parentToolCallId, reason);
      return { block: true, reason };
    }

    // --- notification policy ---
    if (NOTIFY_MODE === "off") return;
    // In "corrections" mode, stay silent unless we actually changed something.
    if (NOTIFY_MODE === "corrections" && !corrected && !foregroundCapped) return;

    const tags: string[] = [];
    if (norm.msFrom !== undefined) tags.push(`ms ${norm.msFrom}`);
    if (norm.cappedFrom !== undefined) tags.push(`capped ${norm.cappedFrom}`);
    if (foregroundCapped) tags.push("server");

    const detail = tags.length ? ` · ${tags.join(" · ")}` : "";
    ctx.ui.notify(
      `watchdog ⏱ ${next}s${detail}`,
      corrected ? "warning" : "info",
    );
  });

  pi.registerCommand("bash-watchdog-status", {
    description: "Show bash watchdog timeout policy",
    handler: async (_args, ctx) => {
      ctx.ui.notify(
        `bash-watchdog: default=${DEFAULT_TIMEOUT_SEC}s, max=${MAX_TIMEOUT_SEC}s, foreground=${FOREGROUND_TIMEOUT_SEC}s, wait=${WAIT_SEC}s, batch=${process.env.PI_BASH_WATCHDOG_BATCH !== "off"}, notify=${NOTIFY_MODE}`,
        "info",
      );
    },
  });
}
