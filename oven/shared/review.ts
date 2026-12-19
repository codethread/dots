// :module: Review native `mise dot diff` output and run mise with the approved digest.
import {dlopen, FFIType} from "bun:ffi";
import {closeSync, ftruncateSync, openSync, readFileSync, writeSync} from "node:fs";
import {chmod, mkdir, writeFile} from "node:fs/promises";
import {homedir} from "node:os";
import {join} from "node:path";
import {createInterface} from "node:readline";
import {Readable} from "node:stream";
import {confirm, isCancel} from "@clack/prompts";
import {reportError} from "./report";
import {createSetupProgress} from "./setup-progress";

export type Preview = (cwd: string, targets: string[]) => Promise<string>;
export type Line = (text: string) => void;

export function digest(text: string) {
	return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

export function verify(expected: string | undefined, actual: string, scope: string) {
	if (digest(actual) !== expected)
		throw new Error(`${scope} dotfiles changed; rerun to review before applying.`);
}

// Native mise adapters. Only the parent sees a terminal or prints a patch.

export class MiseFailure extends Error {
	constructor(readonly status: number) {
		super(`mise dot diff failed (${status})`);
	}
}

// Templates see these values, so grant approval via --yes, never by changing the render environment.
export function miseEnv() {
	return {...process.env, NO_COLOR: "1", MISE_YES: "0", CI: undefined};
}

export async function readLines(stream: ReadableStream<Uint8Array>, line: Line) {
	const input = createInterface({input: Readable.from(stream), crlfDelay: Infinity});
	for await (const text of input) line(Bun.stripANSI(text));
}

/** Native rendered text, separate from diagnostic output. */
export function createPreview(line: Line): Preview {
	return async (cwd, targets) => {
		const child = Bun.spawn(["mise", "dot", "diff", ...targets], {
			cwd,
			env: miseEnv(),
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
		});
		const [status, patch] = await Promise.all([
			child.exited,
			child.stdout.text(),
			readLines(child.stderr, line),
		]);
		if (status) throw new MiseFailure(status);
		return patch;
	};
}

/** Run mise in the cwd with approval scoped to this process tree. */
export function createMise(line: Line) {
	return async (args: string[], env: Record<string, string>) => {
		const child = Bun.spawn(["mise", ...args], {
			env: {...miseEnv(), ...env},
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
		});
		const [status] = await Promise.all([
			child.exited,
			readLines(child.stdout, line),
			readLines(child.stderr, line),
		]);
		return status;
	};
}

/** `SETUP_REVIEW_UNATTENDED=1` lets an authorised run save the review instead of asking for it. */
export function unattended() {
	return process.env.SETUP_REVIEW_UNATTENDED === "1";
}

/** The private state directory for reviews, the setup lock and `auto`; created `0700`. */
export async function stateDir(...parts: string[]) {
	const state = process.env.XDG_STATE_HOME || join(process.env.HOME || homedir(), ".local/state");
	const root = join(state, "setup-review");
	const dir = join(root, ...parts);
	await mkdir(dir, {recursive: true, mode: 0o700});
	await chmod(root, 0o700);
	return dir;
}

/** Save the review that would have been shown; returns the file. Both are private. */
async function saveReview(project: string, review: string) {
	const dir = await stateDir();
	const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(".", "");
	const file = join(dir, `${project}-${stamp}.diff`);
	await writeFile(file, review, {mode: 0o600, flag: "wx"});
	return file;
}

/** Reject unless the operator approves the entire review; unattended runs save it and continue. */
export async function approve(project: string, review: string) {
	if (unattended()) {
		console.log(`Unattended: dotfile diff saved to ${await saveReview(project, review)}`);
		return;
	}
	if (!process.stdin.isTTY || !process.stdout.isTTY) {
		throw new Error("Dotfiles differ; rerun in a terminal to review changes.");
	}
	console.log(review);
	const answer = await confirm({message: "Apply these dotfile changes and continue?", initialValue: false});
	if (isCancel(answer) || !answer) throw new Error("Setup cancelled.");
}

// The host-wide setup lock. Exit statuses a caller can tell apart from mise's own failures.

/** Another converge holds the setup lock. */
export const BUSY = 75;
/** Unattended, applying would rewrite the launchd agent that runs Pitchfork. */
export const SUPERVISOR = 76;
const LOCK_HELD = "SETUP_REVIEW_LOCK_HELD";

let libc: ReturnType<typeof openLibc> | undefined;
function openLibc() {
	const path = process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6";
	return dlopen(path, {flock: {args: [FFIType.i32, FFIType.i32], returns: FFIType.i32}}).symbols;
}

/**
 * Run `body` holding the host-wide, non-blocking setup lock, with `SETUP_REVIEW_LOCK_HELD=1`
 * marking it held for every child. A holder's descendants run `body` without locking again.
 * Busy prints one line naming the holder and returns BUSY. The kernel releases the lock when
 * this process exits, however it exits.
 */
export async function withLock(label: string, body: () => Promise<number>) {
	if (process.env[LOCK_HELD] === "1") return body();
	const path = join(await stateDir(), "lock");
	const fd = openSync(path, "a", 0o600);
	try {
		libc ??= openLibc();
		const LOCK_EX = 2;
		const LOCK_NB = 4;
		if (libc.flock(fd, LOCK_EX | LOCK_NB) !== 0) {
			const holder = readFileSync(path, "utf8").trim();
			console.error(`Setup lock busy${holder ? `: held by ${holder}` : ""}.`);
			return BUSY;
		}
		ftruncateSync(fd, 0);
		writeSync(fd, `pid ${process.pid} (${label}) since ${new Date().toISOString()}\n`);
		process.env[LOCK_HELD] = "1";
		return await body();
	} finally {
		closeSync(fd);
	}
}

/** Run CMD under the setup lock with the terminal and environment of this process. */
export function runLocked(cmd: string[]) {
	return withLock(cmd.join(" "), async () => {
		const child = Bun.spawn(cmd, {stdio: ["inherit", "inherit", "inherit"], env: process.env});
		return (await child.exited) ?? 1;
	});
}

// Never the supervisor: mise boots out and reloads any LaunchAgent whose installed plist is not
// the one it would write, or is not loaded. For Pitchfork's agent that stops every daemon.
export const PITCHFORK_LABEL = "dev.mise.pitchfork";

/** Native agent states from `mise bootstrap macos launchd-agents status --json`. */
interface LaunchdStatus {
	launchd?: {available?: boolean; agents?: {label?: unknown; state?: unknown}[]};
}

/**
 * Why applying here would rewrite the Pitchfork LaunchAgent, or undefined when mise would leave it
 * alone: it is loaded from exactly the plist mise would write, not declared, or launchd is not
 * available. Anything mise does not say plainly is a reason.
 */
export async function supervisorRisk(line: Line) {
	const child = Bun.spawn(["mise", "bootstrap", "macos", "launchd-agents", "status", "--json"], {
		env: miseEnv(),
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	const [status, out] = await Promise.all([child.exited, child.stdout.text(), readLines(child.stderr, line)]);
	if (status) return `mise could not report LaunchAgent status (${status})`;
	let parsed: LaunchdStatus;
	try {
		parsed = JSON.parse(out);
	} catch {
		return "mise reported LaunchAgent status that is not JSON";
	}
	const launchd = parsed?.launchd;
	if (launchd === undefined) return; // No LaunchAgents declared.
	if (launchd?.available === false) return; // Mise writes no LaunchAgents here.
	if (!Array.isArray(launchd?.agents)) return "mise reported no LaunchAgent list";
	const agent = launchd.agents.find((a) => a?.label === PITCHFORK_LABEL);
	if (!agent || agent.state === "loaded") return;
	return `${PITCHFORK_LABEL} is ${typeof agent.state === "string" ? agent.state : "unknown"}`;
}

/** Unattended runs stop with SUPERVISOR before touching the supervisor unless explicitly allowed. */
export async function supervisorGate(line: Line) {
	if (!unattended() || process.env.SETUP_REVIEW_ALLOW_SUPERVISOR === "1") return 0;
	const risk = await supervisorRisk(line);
	if (!risk) return 0;
	console.error(
		`Refusing an unattended apply that would rewrite the Pitchfork LaunchAgent and stop every agent on this host (${risk}); rerun attended or with SETUP_REVIEW_ALLOW_SUPERVISOR=1.`,
	);
	return SUPERVISOR;
}

/**
 * Run `body` with compact progress output (or everything with DOTS_VERBOSE=1).
 * Native failures replay their output and keep mise's exit status.
 */
export async function withProgress(body: (line: Line) => Promise<number>) {
	const verbose = process.env.DOTS_VERBOSE === "1";
	const diagnostics: string[] = [];
	const progress = createSetupProgress((line) => {
		if (!verbose) console.log(line);
	});
	const line = (text: string) => {
		if (verbose) console.log(text);
		else diagnostics.push(text);
		progress.line(text);
	};
	let status: number;
	try {
		status = await body(line);
	} catch (error) {
		if (!(error instanceof MiseFailure)) throw error;
		reportError(error);
		status = error.status;
	}
	if (status && diagnostics.length) console.error(diagnostics.join("\n"));
	const warnings = progress.warningCount;
	if (!status && warnings) console.log(`Completed with ${warnings} warning${warnings === 1 ? "" : "s"}.`);
	return status;
}

/** Exit the process with `run`'s status; errors print and exit with mise's status or 1. */
export function exitWith(run: Promise<number>) {
	run.then(
		(code) => {
			process.exitCode = code;
		},
		(error) => {
			reportError(error);
			process.exitCode = error instanceof MiseFailure ? error.status : 1;
		},
	);
}
