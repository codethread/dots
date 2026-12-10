import type {EngineInterface, Register} from "claude-code";
import {composeStatusline} from "./format";

interface Cache {
	cwd: string;
	root: string;
	branch: string | null;
	inContainer: boolean;
	identity: string | null;
	model: string;
	effort: string | null;
	lastMessageAt: number | null;
}

/** Re-read what a status render cannot await: git, the filesystem and Botlake. */
async function refresh($: EngineInterface, cache: Cache, isLight = false): Promise<void> {
	const sessionId = await $.session.id();
	cache.cwd = await $.session.cwd();
	cache.root = await $.session.root();
	cache.model = await $.session.model();

	const git = await $.process
		.run(["git", "branch", "--show-current"], {cwd: cache.cwd, timeoutMs: 3000})
		.catch(() => null);
	cache.branch = git?.exitCode === 0 ? git.stdout.trim() || null : null;

	const exists = (path: string) =>
		$.fs.stat(path).then(
			() => true,
			() => false,
		);
	const cgroup = await $.fs.read("/proc/1/cgroup").catch(() => "");
	cache.inContainer =
		(await exists("/.containerenv")) ||
		(await exists("/.dockerenv")) ||
		(typeof cgroup === "string" && /\/(docker|podman|kubepods|lxc)\//i.test(cgroup));

	// The identity is stable for a session: look it up until found, then keep it.
	if (!isLight && !cache.identity) {
		const script = `
			const page = await api.call("node", {
				command: "list",
				where: q.and(
					q.eq(q.attr("identity/session"), true),
					q.eq(q.attr("identity/provider"), "claude"),
					q.eq(q.attr("identity/native-session-id"), ${JSON.stringify(sessionId)})
				),
				lean: false,
				limit: 2
			});
			return page.total === 1 ? page.nodes[0].attributes["identity/id"] : null;
		`;
		const out = await $.process
			.run(["botlake", "lake", "eval", script], {cwd: cache.cwd, timeoutMs: 5000})
			.catch(() => null);
		try {
			const id: unknown = out ? JSON.parse(out.stdout) : null;
			cache.identity = typeof id === "string" && id.trim() ? id : null;
		} catch {
			cache.identity = null;
		}
	}

	$.ui.invalidate("ui.render");
}

export const register: Register = (on) => {
	const cache: Cache = {
		cwd: "",
		root: "",
		branch: null,
		inContainer: false,
		identity: null,
		model: "",
		effort: null,
		lastMessageAt: null,
	};

	on("session.start", async ($, e, next) => {
		await refresh($, cache);
		return next(e);
	});

	on("turn.complete", async ($, e, next) => {
		await refresh($, cache);
		return next(e);
	});

	// The effort the main loop's next request carries; subagents set their own, so skip them.
	on("turn.step", async function* ($, e, next) {
		if (e.agentId === undefined) {
			const effort = typeof e.effort === "string" ? e.effort : null;
			if (effort !== cache.effort) {
				cache.effort = effort;
				$.ui.invalidate("ui.render");
			}
		}
		return yield* next(e);
	});

	// A shell command can change branch or directory; re-read them once it ends.
	on("tool.call", {tool: "Bash"}, async ($, e, next) => {
		const ran = await next(e);
		await refresh($, cache, true);
		return ran;
	});

	// Cost and context move when a response lands, mid-turn too. A cost change is a response:
	// stamp it (the prompt cache expires from there).
	on("session.measure", async ($, e, next) => {
		if (e.changed.includes("cost")) cache.lastMessageAt = await $.clock.now();
		$.ui.invalidate("ui.render");
		return next(e);
	});

	on("ui.render", {component: "StatusLine"}, async ($, e, next) => {
		if (e.props.isManaged) return next(e);

		const usage = await $.session.usage();
		const text = composeStatusline({
			...cache,
			contextPercent: usage.context.percent ?? 0,
			contextWindow: usage.context.window,
			costUsd: usage.cost?.usd ?? null,
			rateLimits: usage.rateLimits,
			columns: e.props.columns,
		});

		// Raw SGR text through the engine's own path, as the old command's output took.
		return next({...e, props: {...e.props, text}});
	});
};
