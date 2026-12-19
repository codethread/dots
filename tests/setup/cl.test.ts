import {afterAll, beforeAll, expect, test} from "bun:test";
import {chmod, mkdir, mkdtemp, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";

// cl's choice of account by lake and cwd, run in a fake home so the work tree
// is a scratch directory. A stub `claude` on PATH records passthrough calls.
const cl = new URL("../../home/.local/bin/cl", import.meta.url).pathname;
const workTree = "pb";

let home = "";
let tree = "";
let bin = "";
beforeAll(async () => {
	home = await realpath(await mkdtemp(join(tmpdir(), "cl-")));
	tree = join(home, workTree);
	bin = join(home, "bin");
	for (const dir of [
		join(tree, "repo"),
		join(home, "dev/hub"),
		join(tree, "lake"),
		join(home, "dev/dots"),
		bin,
	]) {
		await mkdir(dir, {recursive: true});
	}
	await writeFile(join(bin, "claude"), '#!/bin/sh\necho "claude $*"\n');
	await chmod(join(bin, "claude"), 0o755);
});
afterAll(() => rm(home, {recursive: true, force: true}));

type Env = {lake?: string; nested?: boolean; configDir?: string};

async function run(cwd: string, args: string[], {lake, nested, configDir}: Env = {}) {
	const env: Record<string, string> = {
		HOME: home,
		PWD: cwd,
		PATH: `${bin}:${process.env.PATH ?? ""}`,
	};
	if (lake) env.BL_WORKSPACE = lake;
	if (nested) env.CLAUDECODE = "1";
	if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
	const proc = Bun.spawn(["bash", cl, ...args], {cwd, env, stdout: "pipe", stderr: "pipe", stdin: "ignore"});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return {stdout, stderr, code};
}

const personal = () => join(home, ".config/claude");

test("a personal lake refuses to start a session in the work tree", async () => {
	const {stdout, stderr, code} = await run(join(tree, "repo"), ["--dry-run"], {lake: join(home, "dev/hub")});
	expect(code).toBe(2);
	expect(stdout).toBe("");
	expect(stderr.trim().split("\n")).toHaveLength(1);
	expect(stderr).toContain("--mine");
	expect(stderr).toContain("Workfiles lake");
});

test("a nested personal session refuses to start in the work tree", async () => {
	const {code, stderr} = await run(join(tree, "repo"), ["--dry-run"], {nested: true, configDir: personal()});
	expect(code).toBe(2);
	expect(stderr).toContain("--mine");
});

test("--mine in the work tree starts and allows only the cwd", async () => {
	const cwd = join(tree, "repo");
	const {stdout, code} = await run(cwd, ["--mine", "--dry-run"], {lake: join(home, "dev/hub")});
	expect(code).toBe(0);
	expect(stdout).toStartWith(`CLAUDE_CONFIG_DIR=${personal()} ACCOUNT_GUARD_ALLOW=${cwd} claude `);
});

test("the work account in the work tree is unchanged", async () => {
	for (const env of [{}, {lake: join(tree, "lake")}]) {
		const {stdout, code} = await run(join(tree, "repo"), ["--dry-run"], env);
		expect(code).toBe(0);
		expect(stdout).toStartWith("claude ");
	}
});

test("outside the work tree nothing is refused or allowed", async () => {
	const cwd = join(home, "dev/dots");
	for (const [args, env] of [
		[["--dry-run"], {}],
		[["--dry-run"], {lake: join(home, "dev/hub")}],
		[["--mine", "--dry-run"], {}],
		[["--dry-run"], {lake: join(tree, "lake")}],
	] as const) {
		const {stdout, stderr, code} = await run(cwd, [...args], env);
		expect({stderr, code}).toEqual({stderr: "", code: 0});
		expect(stdout).not.toContain("ACCOUNT_GUARD_ALLOW");
	}
});

test("passthrough subcommands are not refused in the work tree", async () => {
	const {stdout, code} = await run(join(tree, "repo"), ["auth", "status"], {lake: join(home, "dev/hub")});
	expect(code).toBe(0);
	expect(stdout).toBe("claude auth status\n");
});
