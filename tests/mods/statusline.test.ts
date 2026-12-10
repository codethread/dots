import {describe, expect, test} from "bun:test";
import {
	branchMatchesWorktree,
	composeStatusline,
	formatBotlakeIdentity,
	formatContextSize,
	formatRateLimits,
	formatTime,
	type StatuslineInput,
	shortModel,
	visibleWidth,
} from "../../mods/statusline/hooks/format.ts";

const base: StatuslineInput = {
	cwd: "/home/x/dots",
	root: "/home/x/dots",
	branch: "main",
	inContainer: false,
	model: "Claude Sonnet 5.5",
	effort: "high",
	contextPercent: 8.4,
	contextWindow: 1_000_000,
	costUsd: 0.676,
	rateLimits: [
		{kind: "five_hour", percentUsed: 1},
		{kind: "seven_day", percentUsed: 1},
	],
	lastMessageAt: new Date(2026, 0, 1, 11, 28).getTime(),
	identity: "jade-rich-guan",
	columns: 100,
};

// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI escape sequences
const plain = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "");

describe("composeStatusline", () => {
	test("orders dir, branch, model, effort, context, cost, limits, time, identity", () => {
		const line = plain(composeStatusline(base));
		expect(line.startsWith("dots  main sonnet h 8% / 1m $0.68 (1%/1%) [11:28]")).toBe(true);
		expect(line.endsWith(" bl: jade-rich-guan")).toBe(true);
	});

	test("right-aligns the identity to the render budget (columns minus margin)", () => {
		expect(visibleWidth(composeStatusline(base))).toBe(96);
	});

	test("emits raw SGR codes so the terminal palette decides the colours", () => {
		const line = composeStatusline(base);
		expect(line).toContain("\u001b[36mdots\u001b[0m");
		expect(line).toContain("\u001b[35m  main\u001b[0m");
		expect(line).toContain("\u001b[90m$0.68\u001b[0m");
		expect(line).toContain("\u001b[34mbl: jade-rich-guan\u001b[0m");
	});

	test("flags a cwd away from the root in red and wraps a container in green brackets", () => {
		expect(composeStatusline({...base, cwd: "/home/x/dots/oven"})).toContain("\u001b[31m!oven\u001b[0m");
		const boxed = composeStatusline({...base, inContainer: true});
		expect(boxed.startsWith("\u001b[32m[\u001b[0m\u001b[32mdots\u001b[0m")).toBe(true);
		expect(plain(boxed)).toContain("[dots  main]");
	});

	test("hides the branch when the worktree dir already names it", () => {
		const line = plain(
			composeStatusline({...base, cwd: "/w/dots__feat--x", root: "/w/dots__feat--x", branch: "feat--x"}),
		);
		expect(line.startsWith("dots__feat--x sonnet")).toBe(true);
	});

	test("shows context before the first response and omits cost and time when unknown", () => {
		const line = plain(
			composeStatusline({
				...base,
				contextPercent: 0,
				costUsd: null,
				rateLimits: [],
				lastMessageAt: null,
				identity: null,
			}),
		);
		expect(line).toBe("dots  main sonnet h 0% / 1m");
	});

	test("drops trailing segments, not the identity, when the width is short", () => {
		const line = plain(composeStatusline({...base, columns: 52}));
		expect(line).toContain("bl: jade-rich-guan");
		expect(line).not.toContain("[11:28]");
		expect(line).toContain("sonnet");
	});

	test("falls back to one space when nothing fits", () => {
		expect(plain(composeStatusline({...base, columns: 10}))).toBe("dots  main sonnet bl: jade-rich-guan");
	});
});

describe("pieces", () => {
	test("visibleWidth ignores ANSI colour codes", () => {
		expect(visibleWidth("\u001b[34mabc\u001b[0m")).toBe(3);
	});

	test("formats identity like pi and strips control characters", () => {
		expect(formatBotlakeIdentity("jade-rich-guan")).toBe("bl: jade-rich-guan");
		expect(formatBotlakeIdentity("a\u001b[31mb\n")).toBe("bl: a [31mb");
	});

	test("formatRateLimits shows session then weekly, rounded, with a dash for a missing window", () => {
		const r = (kind: string, percentUsed: number) => ({kind, percentUsed});
		expect(formatRateLimits([r("five_hour", 23.4), r("seven_day", 61.6)])).toBe("(23%/62%)");
		expect(formatRateLimits([r("five_hour", 5)])).toBe("(5%/-)");
		expect(formatRateLimits([r("seven_day", 7)])).toBe("(-/7%)");
		expect(formatRateLimits([])).toBeNull();
	});

	test("shortModel maps display names", () => {
		expect(shortModel("Claude Opus 5.5")).toBe("opus");
		expect(shortModel("Haiku 5.5")).toBe("haiku");
		expect(shortModel("Fable 5.2")).toBe("fable");
		expect(shortModel("anything else")).toBe("sonnet");
	});

	test("formatContextSize, formatTime, branchMatchesWorktree", () => {
		expect(formatContextSize(200_000)).toBe("200k");
		expect(formatContextSize(1_000_000)).toBe("1m");
		expect(formatTime(new Date(2026, 0, 1, 9, 5))).toBe("[09:05]");
		expect(branchMatchesWorktree("dots__feat", "feat")).toBe(true);
		expect(branchMatchesWorktree("dots", "feat")).toBe(false);
	});
});
