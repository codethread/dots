import {afterAll, beforeAll, expect, test} from "bun:test";
import {chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";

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
		join(tree, "repo/sub"),
		join(tree, "repo2"),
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

type Env = {lake?: string; nested?: boolean; configDir?: string; allow?: string};

async function run(cwd: string, args: string[], {lake, nested, configDir, allow}: Env = {}) {
	const env: Record<string, string> = {
		HOME: home,
		PWD: cwd,
		PATH: `${bin}:${process.env.PATH ?? ""}`,
	};
	if (lake) env.BL_WORKSPACE = lake;
	if (nested) env.CLAUDECODE = "1";
	if (configDir) env.CLAUDE_CONFIG_DIR = configDir;
	if (allow) env.ACCOUNT_GUARD_ALLOW = allow;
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
	expect(stderr).toContain("lake of the work layer");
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

test("a nested session inside an inherited --mine subtree starts and keeps it", async () => {
	const allow = join(tree, "repo");
	for (const cwd of [allow, join(allow, "sub")]) {
		const {stdout, stderr, code} = await run(cwd, ["--dry-run"], {
			nested: true,
			configDir: personal(),
			allow,
		});
		expect({stderr, code}).toEqual({stderr: "", code: 0});
		expect(stdout).toStartWith(`CLAUDE_CONFIG_DIR=${personal()} ACCOUNT_GUARD_ALLOW=${allow} claude `);
	}
});

test("a nested session outside the inherited subtree is still refused", async () => {
	const allow = join(tree, "repo");
	for (const cwd of [join(tree, "repo2"), join(tree, "lake")]) {
		const {stdout, stderr, code} = await run(cwd, ["--dry-run"], {
			nested: true,
			configDir: personal(),
			allow,
		});
		expect(code).toBe(2);
		expect(stdout).toBe("");
		expect(stderr).toContain("--mine");
	}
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

// The Pi guard config is a template: rendered by mise into an isolated home, as
// the Oven native-links fixture does, for each machine realm.
const repositoryRoot = join(dirname(cl), "../../..");
const piGuardConfig = ".pi/agent/extensions/account-guard/settings.json";

async function renderPiGuardConfig(realm: string | undefined) {
	const scratch = await mkdtemp(join(tmpdir(), "pi-guard-"));
	try {
		const env: Record<string, string> = {
			PATH: process.env.PATH ?? "",
			HOME: scratch,
			XDG_CACHE_HOME: join(scratch, ".cache"),
			XDG_CONFIG_HOME: join(scratch, ".config"),
			XDG_DATA_HOME: join(scratch, ".local/share"),
			XDG_STATE_HOME: join(scratch, ".local/state"),
			MISE_CACHE_DIR: join(scratch, ".cache/mise"),
			MISE_CEILING_PATHS: dirname(repositoryRoot),
			MISE_CONFIG_DIR: join(scratch, ".config/mise"),
			MISE_DATA_DIR: join(scratch, ".local/share/mise"),
			MISE_STATE_DIR: join(scratch, ".local/state/mise"),
			MISE_TRUSTED_CONFIG_PATHS: repositoryRoot,
		};
		if (realm !== undefined) env.CT_USER = realm;
		const target = join(scratch, piGuardConfig);
		const apply = Bun.spawnSync(["mise", "dot", "apply", target], {
			cwd: repositoryRoot,
			env,
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(apply.exitCode, apply.stderr.toString()).toBe(0);
		return JSON.parse(await readFile(target, "utf8"));
	} finally {
		await rm(scratch, {recursive: true, force: true});
	}
}

const personalPolicy = "~/.config/account-guard/personal.json";
const workPolicy = "~/.config/account-guard/work.json";

test("the Pi guard config names the work policy on a work host", async () => {
	expect(await renderPiGuardConfig("work")).toEqual({
		command: "~/.local/bin/account-guard",
		providers: {openai: workPolicy, "openai-codex": personalPolicy},
		cwd: [{path: `~/${workTree}`, policy: workPolicy}],
		default: personalPolicy,
	});
});

test("the Pi guard config names no work policy elsewhere", async () => {
	for (const realm of ["home", undefined]) {
		expect(await renderPiGuardConfig(realm)).toEqual({
			command: "~/.local/bin/account-guard",
			providers: {"openai-codex": personalPolicy},
			cwd: [],
			default: personalPolicy,
		});
	}
});
