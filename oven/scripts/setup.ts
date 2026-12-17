// :module: Review rendered dotfiles before delegating to native mise setup.
import {existsSync} from "node:fs";
import {join} from "node:path";
import {createInterface} from "node:readline";
import {Readable} from "node:stream";
import {confirm, isCancel} from "@clack/prompts";
import {reportError} from "../shared/report";
import {createSetupProgress} from "../shared/setup-progress";

type Setup = {mode: "link"; targets: string[]} | {mode: "default" | "update"; workfiles: string};

type Preview = (cwd: string, targets: string[]) => Promise<string>;

interface SetupRuntime {
	/** Native rendered text, separate from diagnostic output. */
	preview: Preview;
	/** Reject unless the operator approves the entire review. */
	approve(review: string): Promise<void>;
	/** Run native setup with approval scoped to this process tree. */
	apply(setup: Setup, digests: Record<string, string>): Promise<number>;
}

async function setup(request: Setup, io: SetupRuntime) {
	const targets = request.mode === "link" ? request.targets : [];
	const checkout = request.mode === "link" ? "" : request.workfiles;
	const dots = await io.preview(".", targets);
	// A checkout cloned by the final hook may proceed only if its diff is empty.
	const work = checkout ? await io.preview(checkout, []) : "";
	if (dots || work) {
		await io.approve([dots && `Dots\n${dots}`, work && `Workfiles\n${work}`].filter(Boolean).join("\n"));
	}
	if (request.mode === "link") {
		verify(digest(dots), await io.preview(".", targets), "Dots");
		return io.apply(request, {});
	}
	return io.apply(request, {DOTS_REVIEW: digest(dots), DOTS_WORKFILES_REVIEW: digest(work)});
}

function digest(text: string) {
	return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

function verify(expected: string | undefined, actual: string, scope: string) {
	if (digest(actual) !== expected)
		throw new Error(`${scope} dotfiles changed; rerun to review before applying.`);
}

// Native mise adapters. Only the parent sees a terminal or prints a patch.

class MiseFailure extends Error {
	constructor(readonly status: number) {
		super(`mise dot diff failed (${status})`);
	}
}

// Templates see these values, so grant approval via --yes, never by changing the render environment.
function miseEnv() {
	return {...process.env, NO_COLOR: "1", MISE_YES: "0", CI: undefined};
}

function createPreview(line: (text: string) => void): Preview {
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

async function approve(review: string) {
	if (!process.stdin.isTTY || !process.stdout.isTTY) {
		throw new Error("Dotfiles differ; rerun in a terminal to review changes.");
	}
	console.log(review);
	const answer = await confirm({message: "Apply these dotfile changes and continue?", initialValue: false});
	if (isCancel(answer) || !answer) throw new Error("Setup cancelled.");
}

async function readLines(stream: ReadableStream<Uint8Array>, line: (text: string) => void) {
	const input = createInterface({input: Readable.from(stream), crlfDelay: Infinity});
	for await (const text of input) line(Bun.stripANSI(text));
}

function createApply(line: (text: string) => void): SetupRuntime["apply"] {
	return async (request, digests) => {
		const args =
			request.mode === "link"
				? ["dot", "apply", "--yes", ...request.targets]
				: ["bootstrap", "--yes", ...(request.mode === "update" ? ["--update"] : [])];
		const child = Bun.spawn(["mise", ...args], {
			env: {...miseEnv(), ...digests},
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

async function main([mode, ...targets]: string[]) {
	if (mode === "check" || mode === "workfiles") {
		const preview = createPreview(console.error);
		if (mode === "check") {
			verify(process.env.DOTS_REVIEW, await preview(".", []), "Dots");
			return 0;
		}
		console.error("Workfiles");
		verify(process.env.DOTS_WORKFILES_REVIEW, await preview(".", []), "Workfiles");
		return Bun.spawn(["mise", "bootstrap", "--skip-dirty", "--yes"], {
			env: miseEnv(),
			stdin: "ignore",
			stdout: "inherit",
			stderr: "inherit",
		}).exited;
	}

	let request: Setup;
	if (mode === "link" && targets.length) request = {mode, targets};
	else if (
		(mode === "default" || mode === "update") &&
		!targets.length &&
		process.env.DOTS_WORKFILES !== undefined
	) {
		const checkout = process.env.DOTS_WORKFILES;
		request = {mode, workfiles: checkout && existsSync(join(checkout, ".git")) ? checkout : ""};
	} else throw new Error("Run setup through mise run, mise run update or mise run link.");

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
		status = await setup(request, {preview: createPreview(line), approve, apply: createApply(line)});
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

if (import.meta.main) {
	main(Bun.argv.slice(2)).then(
		(code) => {
			process.exitCode = code;
		},
		(error) => {
			reportError(error);
			process.exitCode = error instanceof MiseFailure ? error.status : 1;
		},
	);
}
