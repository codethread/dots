import {afterEach, beforeEach, expect, test} from "bun:test";
import {chmod, mkdir, mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";

const runner = join(import.meta.dir, "../scripts/setup.ts");
let home: string;
let workfiles: string;

beforeEach(async () => {
	home = await mkdtemp(join(tmpdir(), "oven-setup-"));
	workfiles = join(home, "work files");
	await mkdir(join(workfiles, ".git"), {recursive: true});
	// Record mise's actual arguments, process scope and TTY state, never the review text.
	const mise = join(home, "mise");
	await Bun.write(
		mise,
		`#!/usr/bin/env bun
import {appendFileSync, existsSync} from 'node:fs';
const args = Bun.argv.slice(2);
const nested = process.cwd().endsWith('work files');
const {HOME, MISE_YES, RUNNER} = process.env;
if (process.stdin.isTTY || process.stdout.isTTY || process.stderr.isTTY) process.exit(90);
if (process.env.CI !== undefined) process.exit(91);
appendFileSync(HOME + '/calls', [nested ? 'work' : 'dots', MISE_YES, ...args].join(' ') + '\\n');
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
  if (args[0] === 'bootstrap' && !nested) {
    for (const mode of ['check', 'workfiles']) {
      const cwd = mode === 'check' ? HOME : process.env.DOTS_WORKFILES;
      if (!cwd) continue;
      const code = await Bun.spawn([process.execPath, RUNNER, mode], {cwd, stdout:'inherit', stderr:'inherit'}).exited;
      if (code) process.exit(code);
    }
  }
}
`,
	);
	await chmod(mise, 0o755);
});

afterEach(async () => {
	await rm(home, {recursive: true, force: true});
});

async function run(args: string[], answer?: string, env: Record<string, string> = {}) {
	const options = {
		cwd: home,
		env: {
			PATH: `${home}:${dirname(process.execPath)}:/usr/bin:/bin`,
			HOME: home,
			RUNNER: runner,
			MISE_YES: "1",
			CI: "1",
			DOTS_WORKFILES: "",
			...env,
		},
		timeout: 3000,
	};
	const cmd = [process.execPath, runner, ...args];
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

test("one review covers both checkouts, update belongs only to dots", async () => {
	await Bun.write(join(home, "patch"), "dots patch");
	await Bun.write(join(workfiles, "patch"), "nested patch");
	const {code, output, calls} = await run(["update"], "y", {DOTS_WORKFILES: workfiles});
	expect(code, output).toBe(0);
	expect(output).toMatch(/Dots.*dots patch.*Workfiles.*nested patch.*Apply/s);
	expect(output.match(/dots patch/g)).toHaveLength(1);
	expect(calls).toEqual([
		"dots 0 dot diff",
		"work 0 dot diff",
		"dots 0 bootstrap --yes --update",
		"dots 0 dot diff",
		"work 0 dot diff",
		"work 0 bootstrap --skip-dirty --yes",
	]);
});

for (const answer of ["n", "\r", "\x03", undefined]) {
	test(`decline, cancel or no TTY stops before setup (${JSON.stringify(answer)})`, async () => {
		await Bun.write(join(home, "patch"), "private patch");
		const {code, output, calls} = await run(["default"], answer);
		expect(code, output).toBe(1);
		expect(calls).toEqual(["dots 0 dot diff"]);
		if (answer) expect(output).toContain("private patch");
		else expect(output).not.toContain("private patch");
	});
}

test("clean setup needs no terminal; compact output shows progress and distinct warnings", async () => {
	const {code, output, calls} = await run(["default"]);
	expect(code, output).toBe(0);
	expect(calls).toEqual(["dots 0 dot diff", "dots 0 bootstrap --yes", "dots 0 dot diff"]);
	expect(output).toContain("Repositories");
	expect(output).toContain("preview warning");
	expect(output).toContain("1 warning");
	expect(output).not.toContain("command detail");
});

test("a failed diff never applies or prints partial review text", async () => {
	await Bun.write(join(home, "patch"), "private patch");
	await Bun.write(join(home, "bad-diff"), "");
	const {code, output, calls} = await run(["default"]);
	expect(code).toBe(23);
	expect(output).not.toContain("private patch");
	expect(calls).toEqual(["dots 0 dot diff"]);
});

test("link rechecks and applies only its exact targets, even on Work", async () => {
	const {code, calls} = await run(["link", "a", "b/edit"], undefined, {DOTS_WORKFILES: workfiles});
	expect(code).toBe(0);
	expect(calls).toEqual([
		"dots 0 dot diff a b/edit",
		"dots 0 dot diff a b/edit",
		"dots 0 dot apply --yes a b/edit",
	]);
});

for (const scope of ["link", "dots", "work"]) {
	test(`drift stops before ${scope} writes`, async () => {
		await Bun.write(join(scope === "work" ? workfiles : home, "drift"), "");
		const {code, output, calls} = await run(scope === "link" ? ["link", "a"] : ["default"], undefined, {
			DOTS_WORKFILES: workfiles,
		});
		expect(code, output).toBe(1);
		expect(output).toContain("rerun");
		expect(output).not.toContain("late change");
		expect(calls.at(-1)).toContain(`${scope === "work" ? "work" : "dots"} 0 dot diff`);
	});
}

for (const verbose of [false, true]) {
	test(
		verbose ? "verbose pipes both streams" : "failure includes both streams and preserves status",
		async () => {
			if (!verbose) await Bun.write(join(home, "fail"), "");
			const {code, output} = await run(["default"], undefined, {DOTS_VERBOSE: verbose ? "1" : "0"});
			expect(code).toBe(verbose ? 0 : 42);
			expect(output).toContain("command detail");
			expect(output).toContain("stderr detail");
		},
	);
}

test("new Workfiles changes discovered only at handoff need a fresh review", async () => {
	await rm(join(workfiles, ".git"), {recursive: true});
	await Bun.write(join(workfiles, "patch"), "unreviewed");
	const {code, output, calls} = await run(["default"], undefined, {DOTS_WORKFILES: workfiles});
	expect(code).toBe(1);
	expect(output).toContain("rerun");
	expect(output).not.toContain("unreviewed");
	expect(calls).toEqual(["dots 0 dot diff", "dots 0 bootstrap --yes", "dots 0 dot diff", "work 0 dot diff"]);
});
