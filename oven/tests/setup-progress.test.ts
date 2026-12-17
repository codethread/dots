import {expect, test} from "bun:test";
import {createSetupProgress} from "../shared/setup-progress";

test("summarizes a dots update and the nested Workfiles bootstrap", () => {
	const lines: string[] = [];
	const progress = createSetupProgress((line) => lines.push(line));
	const transcript = `mise bootstrap: package plugins
mise WARN  Plugin vscode already installed
mise WARN  Use --force to install anyway
mise bootstrap: pre-packages hooks
mise bootstrap: system packages
mise brew: 63 package(s) already installed
mise brew-cask: installed font-fira-code
mise bootstrap: system files
mise bootstrap: pre-repos hooks
Warning: codethread/botlake/botlake 0.4.0 is already installed and up-to-date.
mise bootstrap: repos
mise WARN  repos: ~/dev/projects/agents has local changes, skipping
From github.com:gitwatch/gitwatch
   04735cf..09f5f61  main       -> origin/main
From github.com:gitwatch/gitwatch
 * branch            main       -> FETCH_HEAD
Updating 04735cf..09f5f61
Fast-forward
 gitwatch.sh | 62 ++++++++++++++++++++++--------------------
 9 files changed, 32 insertions(+), 30 deletions(-)
Already up to date.
mise repos: updated ~/dev/vendor/gitwatch, ~/sync/images, ~/dev/projects/botlake
mise bootstrap: post-repos hooks
mise $ bun install --frozen-lockfile
bun install v1.4.4
+ commander@14.0.3
42 packages installed [98.00ms]
vite v7.3.0 building for production...
✓ 237 modules transformed.
WARN: Todoist build failed; that tool may be unavailable. Fix the error above and rerun bootstrap.
Bootstrap setup warnings:
  WARN: Todoist build failed; that tool may be unavailable. Fix the error above and rerun bootstrap.
mise bootstrap: dotfiles
mise files: applied ~/.agents/skills, ~
mise bootstrap: dotfile edits
mise edits: applied ~/.config/codex/config.toml (merge:shared)
mise bootstrap: system defaults
mise bootstrap: post-defaults hooks
mise bootstrap: launchd agents
mise launchd: 6 agent(s) already loaded
mise bootstrap: login shell
mise bootstrap: tools
mise bootstrap: post-tools hooks
mise bootstrap: plugin packages
mise bootstrap: post-packages hooks
mise bootstrap: final hooks
Workfiles
mise bootstrap: system packages
mise brew: 10 package(s) already installed
mise bootstrap: post-packages hooks
mise bootstrap: system files
mise bootstrap: repos
mise repos: 1 repo(s) already current
mise bootstrap: post-repos hooks
[install] $ bun install --frozen-lockfile
mise files: applied ~/.config/mise
mise bootstrap: dotfiles
mise files: applied ~/.work.nu, ~/.config/git, ~/.config/nushell, ~/.config/zsh, ~/.local/bin, ~/pb
mise bootstrap: dotfile edits
mise bootstrap: post-dotfiles hooks
mise bootstrap: launchd agents
mise bootstrap: tools
mise bootstrap: running \`bootstrap\` task`;
	for (const line of transcript.split("\n")) progress.line(line);

	expect(lines).toEqual([
		"› Packages",
		"mise brew-cask: installed font-fira-code",
		"› Repositories",
		"mise WARN  repos: ~/dev/projects/agents has local changes, skipping",
		"Updating 04735cf..09f5f61 (github.com:gitwatch/gitwatch)",
		"9 files changed, 32 insertions(+), 30 deletions(-)",
		"› Builds & setup",
		"WARN: Todoist build failed; that tool may be unavailable. Fix the error above and rerun bootstrap.",
		"› Dotfiles",
		"mise files: applied ~/.agents/skills, ~",
		"mise edits: applied ~/.config/codex/config.toml (merge:shared)",
		"› System & services",
		"› Tools",
		"Workfiles",
		"  › Packages",
		"  › Repositories",
		"  › Builds & setup",
		"  mise files: applied ~/.config/mise",
		"  › Dotfiles",
		"  mise files: applied ~/.work.nu, ~/.config/git, ~/.config/nushell, ~/.config/zsh, ~/.local/bin, ~/pb",
		"  › System & services",
		"  › Tools",
	]);
	expect(progress.warningCount).toBe(2);
});

test("reports stage starts live without implying a change or success", () => {
	const lines: string[] = [];
	const progress = createSetupProgress((line) => lines.push(line));
	progress.line("mise bootstrap: repos");
	expect(lines).toEqual(["› Repositories"]);

	progress.line("mise repos: updated ~/dev/projects/agents");
	progress.line("mise bootstrap: dotfiles");
	progress.line("files: apply ~/.local/bin? [y/N]");
	progress.line("mise files: 17 file(s) already applied");
	progress.line("Already up to date.");
	expect(lines).toEqual(["› Repositories", "› Dotfiles"]);
	expect(progress.warningCount).toBe(0);
});

test("preserves diagnostics, but counts only distinct actionable warnings", () => {
	const lines: string[] = [];
	const progress = createSetupProgress((line) => lines.push(line));
	progress.line("Warning: Homebrew could not resolve an optional cask.");
	progress.line("  WARN: Homebrew could not resolve an optional cask.");
	progress.line("mise repos: skipped");
	progress.line("  - brew-cask: 4 package(s) skipped (Homebrew Cask not available)");
	progress.line("mise ERROR failed to apply ~/.config/mise");
	progress.line("fatal: unable to access remote");

	expect(lines).toEqual([
		"Warning: Homebrew could not resolve an optional cask.",
		"mise repos: skipped",
		"- brew-cask: 4 package(s) skipped (Homebrew Cask not available)",
		"mise ERROR failed to apply ~/.config/mise",
		"fatal: unable to access remote",
	]);
	expect(progress.warningCount).toBe(1);
});

test("does not attach a Git source after ambiguity, unrelated output, or a phase change", () => {
	const lines: string[] = [];
	const progress = createSetupProgress((line) => lines.push(line));
	const transcript = `mise bootstrap: repos
From github.com:owner/first
From github.com:owner/second
Updating abc123..def456
From github.com:owner/second
Already up to date.
Updating def456..fed321
From github.com:owner/third
mise bootstrap: post-repos hooks
Updating fed321..fed322`;
	for (const line of transcript.split("\n")) progress.line(line);

	expect(lines).toEqual([
		"› Repositories",
		"Updating abc123..def456",
		"Updating def456..fed321",
		"› Builds & setup",
		"Updating fed321..fed322",
	]);
});
