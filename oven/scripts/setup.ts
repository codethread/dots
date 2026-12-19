// :module: Review rendered dotfiles before delegating to native mise setup.
import {existsSync} from "node:fs";
import {join} from "node:path";
import {
	approve,
	createMise,
	createPreview,
	digest,
	exitWith,
	miseEnv,
	type Preview,
	verify,
	withProgress,
} from "../shared/review";

type Setup = {mode: "link"; targets: string[]} | {mode: "default" | "update"; workfiles: string};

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

function createApply(line: (text: string) => void): SetupRuntime["apply"] {
	const mise = createMise(line);
	return (request, digests) =>
		mise(
			request.mode === "link"
				? ["dot", "apply", "--yes", ...request.targets]
				: ["bootstrap", "--yes", ...(request.mode === "update" ? ["--update"] : [])],
			digests,
		);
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

	return withProgress((line) =>
		setup(request, {preview: createPreview(line), approve, apply: createApply(line)}),
	);
}

if (import.meta.main) exitWith(main(Bun.argv.slice(2)));
