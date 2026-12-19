// :module: Review native `mise dot diff` output and run mise with the approved digest.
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

/** Save the review that would have been shown; returns the file. Both are private. */
async function saveReview(project: string, review: string) {
	const state = process.env.XDG_STATE_HOME || join(process.env.HOME || homedir(), ".local/state");
	const dir = join(state, "setup-review");
	await mkdir(dir, {recursive: true});
	await chmod(dir, 0o700);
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
