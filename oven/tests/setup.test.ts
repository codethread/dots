import {afterEach, beforeEach, expect, test} from "bun:test";
import {chmod, mkdir, mkdtemp, readdir, rm, stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";

const reviewed = join(import.meta.dir, "../bin/mise-reviewed.ts");
let home: string;
let project: string;

beforeEach(async () => {
	home = await mkdtemp(join(tmpdir(), "oven-setup-"));
	// Any mise project; its name is its directory's.
	project = join(home, "fixture-project");
	await mkdir(project);
	// Record mise's actual arguments, process scope and TTY state, never the review text.
	const mise = join(home, "mise");
	await Bun.write(
		mise,
		`#!/usr/bin/env bun
import {appendFileSync, existsSync} from 'node:fs';
const args = Bun.argv.slice(2);
const label = 'project';
const {HOME, MISE_YES, REVIEWED} = process.env;
if (process.stdin.isTTY || process.stdout.isTTY || process.stderr.isTTY) process.exit(90);
if (process.env.CI !== undefined) process.exit(91);
appendFileSync(HOME + '/calls', [label, MISE_YES, ...args].join(' ') + '\\n');
if (args[1] === 'diff') {
  console.error('mise WARN  preview warning');
  const patch = Bun.file('patch');
  if (await patch.exists()) process.stdout.write(await patch.text());
  if (existsSync('drift')) await Bun.write('patch', 'late change');
  if (existsSync('bad-diff')) process.exit(23);
} else {
  console.log('command detail');
  console.error('stderr detail');
  console.error('mise bootstrap: repos');
  if (existsSync('fail')) process.exit(42);
  if (args[0] === 'bootstrap') appendFileSync(HOME + '/reviews', (process.env.SETUP_REVIEW ?? '') + '\\n');
  if (args[0] === 'bootstrap') {
    // The project's pre-dotfiles hook.
    const code = await Bun.spawn([process.execPath, REVIEWED, 'check'], {stdout:'inherit', stderr:'inherit'}).exited;
    if (code) process.exit(code);
  }
}
`,
	);
	await chmod(mise, 0o755);
});

afterEach(async () => {
	await rm(home, {recursive: true, force: true});
});

interface Invocation {
	script: string;
	cwd: string;
	args: string[];
	answer?: string;
	env?: Record<string, string>;
}

async function invoke({script, cwd, args, answer, env = {}}: Invocation) {
	const options = {
		cwd,
		env: {
			PATH: `${home}:${dirname(process.execPath)}:/usr/bin:/bin`,
			HOME: home,
			REVIEWED: reviewed,
			MISE_YES: "1",
			CI: "1",
			...env,
		},
		timeout: 3000,
	};
	const cmd = [process.execPath, script, ...args];
	let output = "";
	let code: number;
	if (answer) {
		let sent = false;
		await using terminal = new Bun.Terminal({
			data(term, data) {
				output += Buffer.from(data).toString();
				if (!sent && output.includes("Apply")) {
					sent = true;
					term.write(answer);
				}
			},
		});
		code = await Bun.spawn(cmd, {...options, terminal}).exited;
	} else {
		const child = Bun.spawn(cmd, {...options, stdin: "ignore", stdout: "pipe", stderr: "pipe"});
		const [status, out, err] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
		code = status;
		output = out + err;
	}
	const calls = await Bun.file(join(home, "calls")).text();
	return {code, output: Bun.stripANSI(output), calls: calls.trim().split("\n")};
}

// The reviewer, run from any mise project, Dots included.

const sha256 = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");

async function runReviewed(args: string[], answer?: string, env: Record<string, string> = {}) {
	return invoke({script: reviewed, cwd: project, args, answer, env});
}

test("reviewed bootstrap previews the project's diff under its own name and applies the approved digest", async () => {
	await Bun.write(join(project, "patch"), "project patch");
	const {code, output, calls} = await runReviewed(["bootstrap", "--update", "--skip-dirty"], "y");
	expect(code, output).toBe(0);
	expect(output).toMatch(/fixture-project\s+project patch.*Apply/s);
	expect(output).not.toContain("Dots");
	expect(output.match(/project patch/g)).toHaveLength(1);
	expect(calls).toEqual([
		"project 0 dot diff",
		"project 0 bootstrap --yes --update --skip-dirty",
		"project 0 dot diff",
	]);
	expect((await Bun.file(join(home, "reviews")).text()).trim()).toBe(sha256("project patch"));
});

test("reviewed check fails when the diff changes after review", async () => {
	await Bun.write(join(project, "patch"), "project patch");
	await Bun.write(join(project, "drift"), "");
	const {code, output, calls} = await runReviewed(["bootstrap"], "y");
	expect(code, output).toBe(1);
	expect(output).toContain("fixture-project dotfiles changed; rerun");
	expect(output).not.toContain("late change");
	expect(calls).toEqual(["project 0 dot diff", "project 0 bootstrap --yes", "project 0 dot diff"]);
});

test("reviewed check compares the current preview with SETUP_REVIEW", async () => {
	await Bun.write(join(project, "patch"), "project patch");
	const match = await runReviewed(["check"], undefined, {SETUP_REVIEW: sha256("project patch")});
	expect(match.code, match.output).toBe(0);
	const stale: Record<string, string>[] = [{SETUP_REVIEW: sha256("something else")}, {}];
	for (const env of stale) {
		const {code, output} = await runReviewed(["check"], undefined, env);
		expect(code).toBe(1);
		expect(output).toContain("rerun");
		expect(output).not.toContain("project patch");
	}
});

for (const answer of ["n", "\r", "\x03", undefined]) {
	test(`reviewed bootstrap stops before applying on decline, cancel or no TTY (${JSON.stringify(answer)})`, async () => {
		await Bun.write(join(project, "patch"), "private patch");
		const {code, output, calls} = await runReviewed(["bootstrap"], answer);
		expect(code, output).toBe(1);
		expect(calls).toEqual(["project 0 dot diff"]);
		if (answer) expect(output).toContain("private patch");
		else expect(output).not.toContain("private patch");
	});
}

test("reviewed bootstrap with no diff needs no terminal and passes the empty digest", async () => {
	const {code, output, calls} = await runReviewed(["bootstrap"]);
	expect(code, output).toBe(0);
	expect(calls).toEqual(["project 0 dot diff", "project 0 bootstrap --yes", "project 0 dot diff"]);
	expect(output).toContain("Repositories");
	expect((await Bun.file(join(home, "reviews")).text()).trim()).toBe(sha256(""));
});

test("reviewed link checks again and applies only its exact targets", async () => {
	await Bun.write(join(project, "patch"), "project patch");
	const {code, output, calls} = await runReviewed(["link", "a", "b/edit"], "y");
	expect(code, output).toBe(0);
	expect(output).toMatch(/fixture-project\s+project patch/);
	expect(calls).toEqual([
		"project 0 dot diff a b/edit",
		"project 0 dot diff a b/edit",
		"project 0 dot apply --yes a b/edit",
	]);
});

test("reviewed link stops when the diff drifts before writing", async () => {
	await Bun.write(join(project, "drift"), "");
	const {code, output, calls} = await runReviewed(["link", "a"]);
	expect(code, output).toBe(1);
	expect(output).toContain("rerun");
	expect(output).not.toContain("late change");
	expect(calls).toEqual(["project 0 dot diff a", "project 0 dot diff a"]);
});

test("reviewed keeps mise's status on failure and rejects unknown usage", async () => {
	await Bun.write(join(project, "fail"), "");
	const failed = await runReviewed(["bootstrap"]);
	expect(failed.code).toBe(42);
	expect(failed.output).toContain("stderr detail");
	await Bun.write(join(project, "bad-diff"), "");
	expect((await runReviewed(["bootstrap"])).code).toBe(23);
	for (const args of [["link"], ["check", "x"], ["bootstrap", "x"], ["nope"], ["link", "a", "--update"]]) {
		const {code, output} = await runReviewed(args);
		expect(code, output).toBe(1);
		expect(output).toContain("Usage: mise-reviewed");
	}
});

test("a clean project needs no terminal; compact output shows progress and distinct warnings", async () => {
	const {code, output} = await runReviewed(["bootstrap"]);
	expect(code, output).toBe(0);
	expect(output).toContain("preview warning");
	expect(output).toContain("1 warning");
	expect(output).not.toContain("command detail");
});

for (const verbose of [false, true]) {
	test(
		verbose ? "verbose pipes both streams" : "failure includes both streams and preserves status",
		async () => {
			if (!verbose) await Bun.write(join(project, "fail"), "");
			const {code, output} = await runReviewed(["bootstrap"], undefined, {
				DOTS_VERBOSE: verbose ? "1" : "0",
			});
			expect(code).toBe(verbose ? 0 : 42);
			expect(output).toContain("command detail");
			expect(output).toContain("stderr detail");
		},
	);
}

// Unattended mode: an authorised run saves the review it would have shown, then proceeds.

const unattended = {SETUP_REVIEW_UNATTENDED: "1"};
const saved = async (state = join(home, ".local/state")) => {
	const dir = join(state, "setup-review");
	return {dir, files: await readdir(dir).catch(() => [] as string[])};
};

test("unattended bootstrap saves the private diff, names it, and applies the same digest", async () => {
	await Bun.write(join(project, "patch"), "project patch");
	const {code, output, calls} = await runReviewed(["bootstrap", "--update"], undefined, unattended);
	expect(code, output).toBe(0);
	expect(calls).toEqual(["project 0 dot diff", "project 0 bootstrap --yes --update", "project 0 dot diff"]);
	const {dir, files} = await saved();
	expect(files).toHaveLength(1);
	expect(files[0]).toMatch(/^fixture-project-\d{8}T\d{9}Z\.diff$/);
	const file = join(dir, files[0]);
	expect(await Bun.file(file).text()).toBe("fixture-project\nproject patch");
	expect((await stat(file)).mode & 0o777).toBe(0o600);
	expect((await stat(dir)).mode & 0o777).toBe(0o700);
	expect(output).toContain(file);
	expect(output).not.toContain("project patch");
	expect((await Bun.file(join(home, "reviews")).text()).trim()).toBe(sha256("project patch"));
});

test("unattended link saves its diff under XDG_STATE_HOME and applies only its targets", async () => {
	await Bun.write(join(project, "patch"), "project patch");
	const state = join(home, "elsewhere");
	const {code, output, calls} = await runReviewed(["link", "a"], undefined, {
		...unattended,
		XDG_STATE_HOME: state,
	});
	expect(code, output).toBe(0);
	expect(calls).toEqual(["project 0 dot diff a", "project 0 dot diff a", "project 0 dot apply --yes a"]);
	expect((await saved(state)).files).toHaveLength(1);
	expect((await saved()).files).toEqual([]);
});

test("unattended with no diff saves nothing", async () => {
	const {code, output} = await runReviewed(["bootstrap"], undefined, unattended);
	expect(code, output).toBe(0);
	expect(await saved()).toMatchObject({files: []});
});

test("unattended does not weaken the later check", async () => {
	await Bun.write(join(project, "patch"), "project patch");
	await Bun.write(join(project, "drift"), "");
	const {code, output, calls} = await runReviewed(["bootstrap"], undefined, unattended);
	expect(code, output).toBe(1);
	expect(output).toContain("fixture-project dotfiles changed; rerun");
	expect(output).not.toContain("late change");
	expect(calls).toEqual(["project 0 dot diff", "project 0 bootstrap --yes", "project 0 dot diff"]);
});

for (const value of ["0", "", "true", "yes"]) {
	test(`only SETUP_REVIEW_UNATTENDED=1 skips review (${JSON.stringify(value)})`, async () => {
		await Bun.write(join(project, "patch"), "private patch");
		const {code, output, calls} = await runReviewed(["bootstrap"], undefined, {
			SETUP_REVIEW_UNATTENDED: value,
		});
		expect(code, output).toBe(1);
		expect(calls).toEqual(["project 0 dot diff"]);
		expect(output).not.toContain("private patch");
		expect((await saved()).files).toEqual([]);
	});
}
