import assert from "node:assert/strict";
import test from "node:test";
import elapsedTimer from "../extensions/elapsed-timer/index.ts";

function setup(t, hasUI = true) {
	t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 0 });
	let monotonic = 0;
	t.mock.method(performance, "now", () => monotonic);
	const tick = (ms) => {
		monotonic += ms;
		t.mock.timers.tick(ms);
	};
	const handlers = new Map();
	const working = [];
	const statuses = [];
	const ctx = {
		hasUI,
		ui: {
			setWorkingMessage: (text) => working.push(text),
			setStatus: (key, text) => statuses.push({ key, text }),
			theme: { fg: (_color, text) => text },
		},
	};
	elapsedTimer({ on: (event, handler) => handlers.set(event, handler) });
	const emit = (event, data = {}) => handlers.get(event)(data, ctx);
	return { working, statuses, tick, emit };
}

test("updates seconds and minutes, then leaves the total in the footer", (t) => {
	const { working, statuses, emit, tick } = setup(t);
	emit("agent_start");
	assert.equal(working.at(-1), "0초 동안 작업 중입니다");
	tick(59_000);
	assert.equal(working.at(-1), "59초 동안 작업 중입니다");
	tick(1_000);
	assert.equal(working.at(-1), "1분 0초 동안 작업 중입니다");
	tick(33_500);
	assert.equal(working.at(-1), "1분 33초 동안 작업 중입니다");
	emit("agent_end");
	assert.equal(working.at(-1), undefined);
	assert.deepEqual(statuses, [{ key: "elapsed", text: "✓ 1분 33초" }]);
	const count = working.length;
	tick(10_000);
	assert.equal(working.length, count);
});

test("starts the next run at zero and replaces the previous total", (t) => {
	const { working, statuses, emit, tick } = setup(t);
	emit("agent_start");
	tick(4_500);
	emit("agent_end");
	assert.equal(statuses.at(-1).text, "✓ 4초");
	tick(20_000);
	emit("agent_start");
	assert.equal(working.at(-1), "0초 동안 작업 중입니다");
	tick(2_000);
	emit("agent_end");
	assert.equal(statuses.at(-1).text, "✓ 2초");
});

test("a repeated start stops the old interval", (t) => {
	const { working, emit, tick } = setup(t);
	emit("agent_start");
	tick(500);
	emit("agent_start");
	const count = working.length;
	tick(1_000);
	assert.equal(working.length, count + 1);
	assert.equal(working.at(-1), "1초 동안 작업 중입니다");
	emit("agent_end");
});

test("a subsecond run restores the working message without replacing the footer", (t) => {
	const { working, statuses, emit, tick } = setup(t);
	emit("agent_start");
	tick(5_000);
	emit("agent_end");
	emit("agent_start");
	tick(999);
	emit("agent_end");
	assert.equal(working.at(-1), undefined);
	assert.deepEqual(statuses, [{ key: "elapsed", text: "✓ 5초" }]);
});

test("shutdown stops the interval and can run twice", (t) => {
	const { working, emit, tick } = setup(t);
	emit("agent_start");
	tick(2_000);
	emit("session_shutdown");
	emit("session_shutdown");
	const count = working.length;
	tick(10_000);
	assert.equal(working.length, count);
});

test("runs without UI do not write working messages or footer statuses", (t) => {
	const { working, statuses, emit, tick } = setup(t, false);
	emit("agent_start");
	emit("message_start", { message: { role: "assistant" } });
	emit("tool_execution_start", { toolCallId: "a" });
	tick(10_000);
	emit("agent_end");
	emit("session_shutdown");
	assert.deepEqual(working, []);
	assert.deepEqual(statuses, []);
});

test("shows the active phase across nested tools, input waits and clock changes", (t) => {
	const { working, emit, tick } = setup(t);
	const assistant = { message: { role: "assistant" } };
	emit("agent_start");
	emit("message_start", assistant);
	t.mock.timers.setTime(90_000);
	tick(1000);
	assert.equal(working.at(-1), "1초 동안 작업 중입니다 · 응답 중");
	emit("message_end", assistant);
	emit("tool_execution_start", { toolCallId: "outer" });
	emit("tool_execution_start", { toolCallId: "outer/1" });
	emit("ui_prompt_start");
	tick(1000);
	assert.match(working.at(-1), /입력 대기$/);
	emit("ui_prompt_end");
	emit("tool_execution_end", { toolCallId: "outer/1" });
	tick(1000);
	assert.match(working.at(-1), /도구 실행$/);
	emit("tool_execution_end", { toolCallId: "outer" });
	tick(1000);
	assert.equal(working.at(-1), "4초 동안 작업 중입니다");
	emit("agent_end");
});

test("switching sessions clears the footer and any unfinished phase", (t) => {
	const { working, statuses, emit, tick } = setup(t);
	emit("agent_start");
	tick(2000);
	emit("agent_end");
	emit("agent_start");
	emit("ui_prompt_start");
	emit("session_start");
	assert.equal(working.at(-1), undefined);
	assert.deepEqual(statuses.at(-1), { key: "elapsed", text: undefined });
	emit("agent_start");
	assert.equal(working.at(-1), "0초 동안 작업 중입니다");
	emit("agent_end");
});
