#!/usr/bin/env bun
// :module: Review a mise project's dotfile diff once, then converge it with the approved digest

import {basename, resolve} from "node:path";
import {parseArgs} from "node:util";
import {auto} from "../shared/auto";
import {
	approve,
	createMise,
	createPreview,
	digest,
	exitWith,
	type Line,
	runLocked,
	supervisorGate,
	verify,
	withLock,
	withProgress,
} from "../shared/review";

const HELP = `mise-reviewed - Review a mise project's dotfile diff once, then converge it

Usage:
  mise-reviewed bootstrap [--update] [--skip-dirty]
  mise-reviewed link TARGET...
  mise-reviewed check
  mise-reviewed lock -- CMD...
  mise-reviewed auto

Acts on the mise project in the current directory, named after that directory.

bootstrap  Under the setup lock, preview \`mise dot diff\`. If it differs, print it under the
           project's name and ask once. Then run \`mise bootstrap --yes\` with the same flags
           and SETUP_REVIEW set to the sha256 of the preview.
link       Preview the diff of TARGET..., ask once, check it again, then run
           \`mise dot apply --yes TARGET...\`.
check      Fail unless the current preview still matches SETUP_REVIEW. Use it in the
           project's \`pre-dotfiles\` hook: \`mise-reviewed check\`.
lock       Take the host-wide setup lock without waiting, run CMD with
           SETUP_REVIEW_LOCK_HELD=1 and return its status. Busy exits 75 with one line naming
           the holder. With SETUP_REVIEW_LOCK_HELD=1 already set, CMD runs without locking.
auto       One unattended tick for the registered entry point (default: this checkout;
           register another in ~/.config/setup-review/entry.json as
           {"entry": DIR, "watch": [DIR...], "report": WORKSPACE, "repo": KEY}, read under
           the lock). When the HEAD of the
           entry or a watched checkout moved since the last successful run, and the entry's
           main checkout is clean and on its default branch, run
           \`SETUP_REVIEW_UNATTENDED=1 mise run\` there under the lock, logging privately.
           After two consecutive failures, report once to the Botlake workspace (default
           hub) under repository KEY (default: the entry's directory name). Then run Hub's
           reconcile command if that checkout has it. While
           \${XDG_STATE_HOME:-~/.local/state}/setup-review/inhibit exists, do nothing but
           print its first line.

Without a terminal, a non-empty diff stops the run without printing the patch.
Neither --yes nor CI bypasses review. With SETUP_REVIEW_UNATTENDED=1 a non-empty diff is
instead saved, privately, to \${XDG_STATE_HOME:-~/.local/state}/setup-review/<project>-<UTC time>.diff,
its path is printed and the run continues exactly as an approved one. The variable carries
into nested converges. An empty diff saves nothing. Unattended, bootstrap also exits 76
without applying when mise would rewrite the LaunchAgent that runs Pitchfork (that stops
every agent on the host); rerun attended or with SETUP_REVIEW_ALLOW_SUPERVISOR=1.
-h, --help  Show help.
`;

const usage =
	"Usage: mise-reviewed bootstrap [--update] [--skip-dirty] | link TARGET... | check | lock -- CMD... | auto";

// This checkout, through the deployed link.
const checkout = resolve(import.meta.dir, "../..");

async function review(name: string, targets: string[], line: Line) {
	const diff = await createPreview(line)(".", targets);
	if (diff) await approve(name, `${name}\n${diff}`);
	return diff;
}

async function main(argv: string[]) {
	if (argv[0] === "lock") {
		const [, separator, ...cmd] = argv;
		if (separator !== "--" || !cmd.length) throw new Error(usage);
		return runLocked(cmd);
	}
	const {values, positionals} = parseArgs({
		args: argv,
		allowPositionals: true,
		options: {
			update: {type: "boolean"},
			"skip-dirty": {type: "boolean"},
			help: {type: "boolean", short: "h"},
		},
	});
	const [command, ...targets] = positionals;
	if (values.help || command === undefined) {
		console.log(HELP);
		return values.help ? 0 : 1;
	}
	const name = basename(process.cwd());
	const flags = [values.update && "--update", values["skip-dirty"] && "--skip-dirty"].filter(
		Boolean,
	) as string[];

	if (command === "check") {
		if (targets.length || flags.length) throw new Error(usage);
		verify(process.env.SETUP_REVIEW, await createPreview(console.error)(".", []), name);
		return 0;
	}
	if (command === "auto" && !targets.length && !flags.length) return auto(checkout);
	if (command === "bootstrap" && !targets.length) {
		return withLock(`mise-reviewed bootstrap in ${process.cwd()}`, () =>
			withProgress(async (line) => {
				const refused = await supervisorGate(line);
				if (refused) return refused;
				const diff = await review(name, [], line);
				return createMise(line)(["bootstrap", "--yes", ...flags], {SETUP_REVIEW: digest(diff)});
			}),
		);
	}
	if (command === "link" && targets.length && !flags.length) {
		return withProgress(async (line) => {
			const diff = await review(name, targets, line);
			verify(digest(diff), await createPreview(line)(".", targets), name);
			return createMise(line)(["dot", "apply", "--yes", ...targets], {});
		});
	}
	throw new Error(usage);
}

if (import.meta.main) exitWith(main(Bun.argv.slice(2)));
