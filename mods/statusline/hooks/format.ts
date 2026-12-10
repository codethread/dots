// Pure statusline formatting. Imported by register.ts and unit-tested from tests/mods.

/** Claude pads the footer 2 columns each side, so content gets `columns - 4`. */
export const RENDER_MARGIN = 4;

export interface RateLimit {
	kind: string;
	percentUsed: number;
}

export interface StatuslineInput {
	cwd: string;
	/** The session's project root; a cwd other than this is flagged with `!`. */
	root: string;
	branch: string | null;
	inContainer: boolean;
	/** Display name of the main loop's model. */
	model: string;
	effort: string | null;
	contextPercent: number;
	contextWindow: number;
	costUsd: number | null;
	rateLimits: readonly RateLimit[];
	/** Epoch ms of the last model response. */
	lastMessageAt: number | null;
	identity: string | null;
	columns: number;
}

type Color = "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "gray";

interface Segment {
	text: string;
	color: Color;
}

const SGR: Record<Color, number> = {
	red: 31,
	green: 32,
	yellow: 33,
	blue: 34,
	magenta: 35,
	cyan: 36,
	gray: 90,
};

const EFFORT: Record<string, [string, Color]> = {
	low: ["l", "blue"],
	medium: ["m", "cyan"],
	high: ["h", "green"],
	xhigh: ["xh", "magenta"],
	max: ["mx", "red"],
};

/** One coloured run, reset after: raw SGR so the terminal's own palette decides the shade. */
export const sgr = (color: Color, text: string): string => `\u001b[${SGR[color]}m${text}\u001b[0m`;

export function visibleWidth(text: string): number {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI escape sequences
	return [...text.replace(/\u001b\[[0-9;]*m/g, "")].length;
}

export function shortModel(displayName: string): string {
	const lower = displayName.toLowerCase();
	if (lower.includes("opus")) return "opus";
	if (lower.includes("haiku")) return "haiku";
	if (lower.includes("fable")) return "fable";
	return "sonnet";
}

/** Worktree dirs are `<base>__<branch>`; the branch is already visible then. */
export function branchMatchesWorktree(dirName: string, branch: string): boolean {
	const idx = dirName.indexOf("__");
	return idx !== -1 && dirName.slice(idx + 2) === branch;
}

export function formatContextSize(tokens: number): string {
	return tokens >= 500_000 ? `${Math.round(tokens / 1_000_000)}m` : `${Math.round(tokens / 1_000)}k`;
}

/** `(session%/weekly%)`; a missing window shows `-`, none at all shows nothing. */
export function formatRateLimits(limits: readonly RateLimit[]): string | null {
	const session = limits.find((l) => l.kind === "five_hour")?.percentUsed;
	const weekly = limits.find((l) => l.kind === "seven_day")?.percentUsed;
	if (session === undefined && weekly === undefined) return null;
	const pct = (v: number | undefined) => (v === undefined ? "-" : `${Math.round(v)}%`);
	return `(${pct(session)}/${pct(weekly)})`;
}

export function formatTime(date: Date): string {
	const hh = String(date.getHours()).padStart(2, "0");
	const mm = String(date.getMinutes()).padStart(2, "0");
	return `[${hh}:${mm}]`;
}

export function formatBotlakeIdentity(actor: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: strip terminal control characters
	return `bl: ${actor.replace(/[\u0000-\u001f\u007f]+/g, " ").trim()}`;
}

/**
 * The whole line: `dir  branch model effort ctx cost limits [time]`, with the Botlake identity
 * right-aligned. When the identity does not fit, trailing segments are dropped, never clipped.
 */
export function composeStatusline(input: StatuslineInput): string {
	const dirName = input.cwd.split("/").pop() || input.cwd;
	const isRoot = input.cwd === input.root;
	const showBranch = input.branch !== null && !branchMatchesWorktree(dirName, input.branch);
	const dirText = `${isRoot ? "" : "!"}${dirName}`;
	const branchText = showBranch ? `  ${input.branch}` : "";
	const dirColor: Color = input.inContainer ? "green" : isRoot ? "cyan" : "red";

	const head =
		(input.inContainer ? sgr("green", "[") : "") +
		sgr(dirColor, dirText) +
		(showBranch ? sgr("magenta", branchText) : "") +
		(input.inContainer ? sgr("green", "]") : "");
	const headWidth = dirText.length + branchText.length + (input.inContainer ? 2 : 0);

	const percent = Math.round(input.contextPercent);
	const segments: Segment[] = [{text: shortModel(input.model), color: "yellow"}];
	if (input.effort) {
		const [text, color] = EFFORT[input.effort] ?? [input.effort[0] ?? "?", "red"];
		segments.push({text, color});
	}
	segments.push({
		text: `${percent}% / ${formatContextSize(input.contextWindow)}`,
		color: percent >= 80 ? "red" : percent >= 60 ? "yellow" : "gray",
	});
	if (input.costUsd !== null) segments.push({text: `$${input.costUsd.toFixed(2)}`, color: "gray"});
	const limits = formatRateLimits(input.rateLimits);
	if (limits) segments.push({text: limits, color: "gray"});
	// Time of the last response, not the wall clock: the prompt cache expires from there.
	if (input.lastMessageAt !== null) {
		segments.push({text: formatTime(new Date(input.lastMessageAt)), color: "gray"});
	}

	const identity = input.identity ? formatBotlakeIdentity(input.identity) : null;
	const budget = input.columns - RENDER_MARGIN;
	const widthOf = (segs: Segment[]) => segs.reduce((n, s) => n + 1 + [...s.text].length, headWidth);
	const kept = [...segments];
	if (identity) {
		while (kept.length > 1 && widthOf(kept) + 1 + [...identity].length > budget) kept.pop();
	}

	const left = head + kept.map((s) => ` ${sgr(s.color, s.text)}`).join("");
	if (!identity) return left;
	const pad = Math.max(budget - widthOf(kept) - [...identity].length, 1);
	return left + " ".repeat(pad) + sgr("blue", identity);
}
