import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const STATUS_KEY = "elapsed";
function formatElapsed(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	const minutes = Math.floor(total / 60);
	const seconds = total % 60;
	return minutes > 0 ? `${minutes}분 ${seconds}초` : `${seconds}초`;
}

class Run {
	readonly startedAt = performance.now();
	readonly tools = new Set<string>();
	responding = false;
	waiting = false;

	get phase(): string {
		if (this.waiting) return "입력 대기";
		if (this.tools.size) return "도구 실행";
		return this.responding ? "응답 중" : "";
	}
}

export default function (pi: ExtensionAPI) {
	let run: Run | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let hasTotal = false;

	const stopTimer = () => {
		if (timer !== undefined) {
			clearInterval(timer);
			timer = undefined;
		}
	};

	pi.on("agent_start", (_event, ctx) => {
		stopTimer();
		run = ctx.hasUI ? new Run() : undefined;
		if (!run) return;

		const tick = () => {
			if (!run) return;
			const phase = run.phase;
			ctx.ui.setWorkingMessage(`${formatElapsed(performance.now() - run.startedAt)} 동안 작업 중입니다${phase ? ` · ${phase}` : ""}`);
		};
		tick();
		timer = setInterval(tick, 1000);
	});

	pi.on("message_start", ({ message }) => {
		if (run && message.role === "assistant") run.responding = true;
	});
	pi.on("message_end", ({ message }) => {
		if (run && message.role === "assistant") run.responding = false;
	});
	pi.on("tool_execution_start", ({ toolCallId }) => {
		run?.tools.add(toolCallId);
	});
	pi.on("tool_execution_end", ({ toolCallId }) => {
		run?.tools.delete(toolCallId);
	});
	pi.on("ui_prompt_start", () => {
		if (run) run.waiting = true;
	});
	pi.on("ui_prompt_end", () => {
		if (run) run.waiting = false;
	});

	pi.on("agent_end", (_event, ctx) => {
		stopTimer();
		if (!run) return;
		const total = performance.now() - run.startedAt;
		run = undefined;
		if (!ctx.hasUI) return;

		ctx.ui.setWorkingMessage();
		if (total >= 1000) {
			hasTotal = true;
			ctx.ui.setStatus(STATUS_KEY, ctx.ui.theme.fg("dim", `✓ ${formatElapsed(total)}`));
		}
	});

	const reset = (_event: unknown, ctx: ExtensionContext) => {
		stopTimer();
		if (ctx.hasUI && run) ctx.ui.setWorkingMessage();
		if (ctx.hasUI && hasTotal) ctx.ui.setStatus(STATUS_KEY, undefined);
		run = undefined;
		hasTotal = false;
	};
	pi.on("session_start", reset);
	pi.on("session_shutdown", reset);
}
