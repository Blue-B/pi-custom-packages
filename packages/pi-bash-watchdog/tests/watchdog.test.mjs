import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { waitIssue } from "../extensions/bash-watchdog/waits.ts";

for (const key of Object.keys(process.env)) {
  if (key.startsWith("PI_BASH_WATCHDOG_")) delete process.env[key];
}
process.env.PI_BASH_WATCHDOG_NOTIFY = "off";
const { default: watchdog } = await import("../extensions/bash-watchdog/index.ts");

function setup(codemode = true) {
  const handlers = {};
  const sent = [];
  const ctx = { hasPendingMessages: () => false };
  watchdog({
    on: (event, handler) => { handlers[event] = handler; },
    registerCommand() {},
    getActiveTools: () => codemode ? ["codemode", "read", "bash"] : ["read", "bash"],
    sendMessage: (...args) => sent.push(args),
  });
  handlers.agent_start();
  const call = (command, timeout, opts = {}) => {
    const input = { command, timeout };
    const outcome = handlers.tool_call({ toolName: "bash", input, ...opts }, ctx);
    assert.equal(input.command, command);
    return { ...outcome, timeout: input.timeout };
  };
  const turn = (...tools) => handlers.turn_end({
    toolResults: tools.map((v) => typeof v === "string" ? { toolName: v } : v),
  }, ctx);
  return { call, turn, sent, ctx, handlers };
}

test("preserves timeout normalization and explicit foreground timeouts", () => {
  const { call } = setup();
  assert.equal(call("make").timeout, 300);
  assert.equal(call("npm run dev").timeout, 120);
  assert.equal(call("npm run dev", 450).timeout, 450);
  assert.equal(call("build", 5000).timeout, 1800);
  assert.equal(call("build", 120000).timeout, 120);
  assert.equal(call("nohup npm run dev &").timeout, 300);
  assert.equal(call("sleep 120", 4000, { toolName: "read" }).timeout, 4000);
});

test("rejects the recorded impossible deadline without starting the shell", () => {
  const at = new Date(2027, 0, 1, 15, 13, 54);
  const cmd = 'while [ "$(date +%H%M)" -lt 1521 ]; do sleep 10; done; date';
  assert.match(waitIssue(cmd, 400, 30, at), /430s.*400s/);
  assert.match(waitIssue("sleep 19; " + cmd, 300, 30, at), /429s/);
  assert.match(waitIssue(cmd.replace("%H%M)", "%H%M%S)").replace("1521", "152105"), 600, 30, at), /440s/);
  const near = new Date(2027, 0, 1, 15, 20, 50);
  assert.match(waitIssue(cmd.replace("sleep 10", "sleep 60"), 30, 30, near), /60s.*30s/);
  assert.equal(waitIssue(cmd, 300, 30, new Date(2027, 0, 1, 15, 22)), undefined);
  assert.equal(waitIssue(cmd, 300, 0, at), undefined);
});

test("catches slow leading delays in direct and nested calls and respects intentional waits", () => {
  const { call } = setup();
  assert.equal(call("sleep 45; date").block, true);
  assert.equal(call("sleep 1m && date", 80, { parentToolCallId: "code" }).block, true);
  assert.equal(call("sleep 0.5m", 120, { toolName: "Shell" }).block, true);
  assert.equal(call("# pi-watchdog:wait-ok\nsleep 45; date", 60).block, undefined);
  assert.equal(call("# pi-watchdog:wait-ok\nsleep 45; date", 40).block, true);
  assert.deepEqual(call("# pi-watchdog:disable\nsleep 70", 4000), { timeout: 4000 });
  for (const cmd of ["sleep 2", "sleep 45 &", "sleep 40ms", "echo sleep 50", "printf 'sleep 200'", "cat <<EOF\nsleep 75\nEOF", "make && sleep 90", "npm test"]) {
    assert.equal(call(cmd, 300).block, undefined, cmd);
  }
});

test("codemode sees a nested block even when allSettled serializes the error as {}", () => {
  const { call, handlers } = setup();
  call("sleep 60; echo secret", 100, { parentToolCallId: "code" });
  const event = { toolName: "codemode", toolCallId: "code", content: [{ type: "text", text: "ok" }] };
  assert.equal(handlers.tool_result({ ...event, toolCallId: "other" }), undefined);
  const result = handlers.tool_result(event);
  assert.equal(result.content[0].text, "ok");
  assert.match(result.content[1].text, /wait of 60s/);
  assert.doesNotMatch(result.content[1].text, /secret/);
  assert.equal(handlers.tool_result(event), undefined);
});

test("background service launch plus unguarded readiness loop is caught before any launch", () => {
  const { call } = setup();
  const launch = "setsid nohup emulator >emu.log 2>&1 &\nA=adb\n";
  const loop = 'for i in $(seq 1 90); do [ "$($A shell getprop sys.boot_completed)" = 1 ] && break; sleep 4; done';
  assert.match(call(launch + loop, 900).reason, /kill -0/);
  assert.equal(call(loop, 900).block, undefined);
  assert.equal(call(launch + loop.replace("do ", 'do kill -0 "$pid" || exit 1; ')).block, undefined);
  assert.equal(call(launch + loop.replace("1 90", "1 3")).block, undefined);
  assert.equal(call("cat <<END\n" + launch + loop + "\nEND").block, undefined);
});

test("readiness helper checks pid, probe status, and timeout; never stops the service", () => {
  const helper = fileURLToPath(new URL("../extensions/bash-watchdog/pi-wait-ready", import.meta.url));
  const check = (pid, ...args) => spawnSync("bash", [helper, String(pid), "1", ...args], { timeout: 3500 }).status;
  assert.equal(check(process.pid, "true"), 0);
  assert.equal(check(99999999, "true"), 3);
  assert.equal(check(process.pid, "bash", "-c", "exit 12"), 12);
  assert.equal(check(process.pid, "sleep", "30"), 124);
  assert.equal(check(0, "true"), 2);
});

test("nudges once after lone calls, resets for multiple calls or a new run", () => {
  const { turn, sent, handlers } = setup();
  const one = { toolName: "codemode", nestedCalls: { complete: true, calls: [{ name: "read", status: "ok" }] } };
  turn("read"); turn("find"); turn("bash", "read");
  turn(one); turn(one); turn({ ...one, nestedCalls: { complete: true, calls: [{}, {}] } });
  turn("read"); turn("bash");
  assert.equal(sent.length, 0);
  turn(one); turn("grep"); turn("bash"); turn("find");
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0][1], { deliverAs: "steer" });
  assert.match(sent[0][0].content, /Promise.allSettled/);
  handlers.agent_start();
  turn("ls"); turn("ls"); turn("ls");
  assert.equal(sent.length, 2);
});

test("does not steer when codemode is absent, user input is pending, or calls fail", () => {
  for (const active of [true, false]) {
    const { turn, ctx, sent } = setup(active);
    turn("read"); turn("read"); turn({ toolName: "bash", isError: true });
    turn("ls"); turn("ls"); turn("edit");
    ctx.hasPendingMessages = () => active;
    turn("ls"); turn("ls"); turn("ls");
    assert.equal(sent.length, 0);
  }
});
