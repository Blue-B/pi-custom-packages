import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const MODEL_ID = "gpt-6.3-astra";
const ENTRY = "openai-persistent/v1";

function unavailableReason({ model, modelRegistry }: ExtensionContext) {
	if (model?.provider !== "openai" || model.id !== MODEL_ID || model.api !== "openai-responses" ||
		model.baseUrl !== "https://api.openai.com/v1") {
		const current = model ? `${model.provider}/${model.id}` : "none";
		return `Persistent Mode is unavailable on ${current}. Run /model openai/${MODEL_ID}, then /persistent on.`;
	}
	if (!modelRegistry.isUsingOAuth(model)) {
		return "This Persistent Mode extension works with Sign in with ChatGPT, not an API key. Use /login for the openai provider.";
	}
}

function active(ctx: ExtensionContext) {
	return saved(ctx) && unavailableReason(ctx) === undefined;
}

function saved(ctx: ExtensionContext) {
	const entry = ctx.sessionManager.getBranch().findLast((entry) => entry.type === "custom" && entry.customType === ENTRY);
	return entry?.type === "custom" && entry.data === true;
}

// A pi-subagents launch can start its child with Persistent Mode on:
// options.extensionBindings = { "pi-openai-persistent/1": { "on": true } }
function requestedByLauncher() {
	try {
		return JSON.parse(process.env.PI_SUBAGENT_EXTENSION_BINDINGS ?? "{}")["pi-openai-persistent/1"]?.on === true;
	} catch {
		return false;
	}
}

function updateStatus(ctx: ExtensionContext) {
	ctx.ui.setStatus(ENTRY, active(ctx) ? "∞ Persistent" : undefined);
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", (_event, ctx) => {
		if (requestedByLauncher() && !saved(ctx) && unavailableReason(ctx) === undefined) pi.appendEntry(ENTRY, true);
		updateStatus(ctx);
	});
	pi.on("session_tree", (_event, ctx) => updateStatus(ctx));
	pi.on("model_select", (_event, ctx) => updateStatus(ctx));

	pi.registerCommand("persistent", {
		description: "Toggle OpenAI Astra Persistent Mode for this session (on | off | status)",
		handler: async (args, ctx) => {
			const action = args.trim().toLowerCase();
			if (action === "status") {
				let status = "off";
				if (active(ctx)) status = "on";
				else if (saved(ctx)) status = "inactive on this model or login";
				ctx.ui.notify(`Persistent Mode: ${status}`, "info");
				return;
			}
			if (action && action !== "on" && action !== "off") {
				ctx.ui.notify("Usage: /persistent [on|off|status]", "warning");
				return;
			}
			if (!ctx.isIdle()) {
				ctx.ui.notify("Wait for the current response to finish, or press Esc first.", "warning");
				return;
			}
			const next = action === "on" || (action === "" && !saved(ctx));
			const reason = next ? unavailableReason(ctx) : undefined;
			if (reason) {
				ctx.ui.notify(reason, "warning");
				return;
			}
			if (next !== saved(ctx)) pi.appendEntry(ENTRY, next);
			updateStatus(ctx);
			ctx.ui.notify(`Persistent Mode: ${next ? "on (may use more of your quota)" : "off"}`, "info");
		},
	});

	pi.on("cache_warming_decision", (_event, ctx) => {
		if (active(ctx)) return { action: "stop" };
	});

	pi.on("before_provider_request", (event, ctx) => {
		if (!active(ctx) || !event.payload || typeof event.payload !== "object") return;
		const payload = event.payload as { model?: string; stream?: boolean; input?: unknown; reasoning?: object; include?: string[] };
		if (payload.model !== MODEL_ID || payload.stream !== true || !Array.isArray(payload.input)) return;
		const utc = new Date().toISOString().slice(0, 19).replace("T", " ");
		return {
			...payload,
			// Codex wire alias for Persistent, not Pi's "off" or the public API beta.
			reasoning: { summary: "auto", ...payload.reasoning, effort: "disabled" },
			include: [...new Set([...(payload.include ?? []), "reasoning.encrypted_content"])],
			input: [...payload.input, {
				type: "message",
				role: "developer",
				content: `<persistent_mode>Keep working within the user's authorized scope while there is a useful next step. Check progress, recover from failures, and verify the requested outcome before giving the final answer. Respect all approvals, scope, and stopping conditions; do not invent work.</persistent_mode>\n<current_time_reminder>It is ${utc} UTC.</current_time_reminder>`,
			}],
		};
	});
}
