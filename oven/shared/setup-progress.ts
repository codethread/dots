const bootstrapPrefix = "mise bootstrap: ";
const warningPrefix = /^(?:mise WARN\s+|WARN:\s*|Warning:\s*)/i;
const errorPrefix = /^(?:mise ERROR\s+|(?:error|fatal):)/i;
// Unavailable package managers and services can appear only as mise follow-up bullets.
const skipNotice =
	/^(?:mise [^:]+: (?:removal )?(?:skipped|skipping)\b|(?:skipped|skipping)\b|- .+: .+ skipped \()/i;

// "mise repos: updated …" lists attempted updates, including already-current repos.
const miseChange =
	/^mise (?:[\w-]+|system files): (?:applied|installed(?:\/loaded)?|upgraded|removed|wrote|set to) /;
const gitFrom = /^From (\S+)$/;
const gitFetchRef = /^(?:\* +|[0-9a-f]+\.{2,3}[0-9a-f]+ +).+ -> /;
const gitUpdating = /^Updating [0-9a-f]+\.\.[0-9a-f]+$/;
const gitDiffstat = /^\d+ files? changed(?:, |$)/;

export interface SetupProgress {
	/** Accept one complete, uncolored stdout or stderr line. */
	line(text: string): void;
	/** Number of distinct, non-routine warning messages. */
	readonly warningCount: number;
}

/** Write a compact live summary; the caller owns prompts, failure replay, and completion. */
export function createSetupProgress(write: (line: string) => void): SetupProgress {
	const stages = new Set<string>();
	const warnings = new Set<string>();
	const gitSources = new Set<string>();
	let workfiles = false;
	let inRepositories = false;
	const show = (line: string) => write(workfiles ? `  ${line}` : line);

	return {
		get warningCount() {
			return warnings.size;
		},
		line(text) {
			if (text === "Workfiles") {
				write(text);
				workfiles = true;
				inRepositories = false;
				stages.clear();
				gitSources.clear();
				return;
			}

			const line = text.trim();
			// Attribute an update only to a single source in its adjacent fetch output.
			if (inRepositories) {
				const from = line.match(gitFrom);
				if (from) {
					gitSources.add(from[1]);
					return;
				}
				if (gitFetchRef.test(line)) return;
			}
			if (gitUpdating.test(line)) {
				const [source] = gitSources;
				show(gitSources.size === 1 ? `${line} (${source})` : line);
				gitSources.clear();
				return;
			}
			gitSources.clear();

			if (line.startsWith(bootstrapPrefix)) {
				const phase = line.slice(bootstrapPrefix.length);
				inRepositories = phase === "repos";
				const heading = stageHeading(phase);
				if (heading && !stages.has(heading)) {
					stages.add(heading);
					show(`› ${heading}`);
				}
				return;
			}

			const warning = line.match(warningPrefix);
			if (warning) {
				const message = line.slice(warning[0].length);
				if (isRoutineWarning(message) || warnings.has(message)) return;
				warnings.add(message);
				show(line);
				return;
			}

			if (
				errorPrefix.test(line) ||
				skipNotice.test(line) ||
				miseChange.test(line) ||
				gitDiffstat.test(line)
			) {
				show(line);
			}
		},
	};
}

function isRoutineWarning(message: string): boolean {
	return (
		message === "Plugin vscode already installed" ||
		message === "Use --force to install anyway" ||
		message.endsWith(" is already installed and up-to-date.")
	);
}

function stageHeading(phase: string): string | undefined {
	switch (phase) {
		case "package plugins":
		case "pre-packages hooks":
		case "system packages":
		case "upgrading packages":
		case "plugin packages":
		case "post-packages hooks":
			return "Packages";
		case "repos":
			return "Repositories";
		case "post-repos hooks":
		case "running `bootstrap` task":
			return "Builds & setup";
		case "pre-dotfiles hooks":
		case "dotfiles":
		case "dotfile edits":
		case "pruning dotfiles":
			return "Dotfiles";
		case "system services":
		case "system defaults":
		case "login items":
		case "launchd agents":
		case "launchd daemons":
		case "user services":
		case "systemd user services":
		case "login shell":
			return "System & services";
		case "pre-tools hooks":
		case "tools":
		case "upgrading tools":
		case "post-tools hooks":
			return "Tools";
	}
}
