import {afterAll, beforeAll, expect, test} from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const brewBl = "/opt/homebrew/opt/botlake/bin/bl";
const scratch = join(root, ".wip");
const outside = "/"; // A directory under scratch would inherit the enclosing dots worktree.
let state: string;
let home: string;
let hub: string;
let mapped: string;
let linked: string;
let subdir: string;
let workRepo: string;
let isolated: string;
let env: Record<string, string>;

function run(argv: string[], cwd: string, overrides?: Record<string, string>) {
	return Bun.spawnSync(argv, {cwd, env: {...env, ...overrides}});
}

function stdout(argv: string[], cwd: string, overrides?: Record<string, string>) {
	const result = run(argv, cwd, overrides);
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
	return result.stdout.toString();
}

beforeAll(() => {
	mkdirSync(scratch, {recursive: true});
	state = realpathSync(mkdtempSync(join(scratch, "hub-routing-")));
	home = join(state, "home");
	hub = join(home, "dev/projects/hub");
	mapped = join(state, "mapped project");
	linked = join(state, "linked");
	subdir = join(linked, "sub directory");
	workRepo = join(state, "mapped project-unrelated");
	isolated = join(state, "isolated");
	const bin = join(home, ".local/bin");
	const config = join(home, ".config/botlake");
	env = {
		HOME: home,
		USER: "routing-test",
		MISE_ENV: "dev",
		PATH: `${bin}:/opt/homebrew/bin:${process.env.PATH}`,
		GIT_CONFIG_NOSYSTEM: "1",
	};
	for (const dir of [config, bin, hub, mapped, workRepo, isolated]) {
		mkdirSync(dir, {recursive: true});
	}
	symlinkSync(root, join(home, "dev/dots"));
	for (const repo of [mapped, workRepo, isolated]) stdout(["git", "init", "-q"], repo);
	stdout(
		[
			"git",
			"-c",
			"user.name=Fixture",
			"-c",
			"user.email=fixture@example.org",
			"commit",
			"-qm",
			"Fixture",
			"--allow-empty",
		],
		mapped,
	);
	stdout(["git", "worktree", "add", "-q", "--detach", linked], mapped);
	mkdirSync(subdir);
	mkdirSync(join(isolated, ".botlake"));
	writeFileSync(join(isolated, ".botlake/package.json"), "{}\n");
	writeFileSync(join(config, "hub-projects"), `${mapped}\n${isolated}\n`);
	for (const name of ["claude", "codex", "pi-bolt"]) {
		writeFileSync(
			join(bin, name),
			`#!/bin/sh\nprintf '%s\\0' '${name}' "\${BL_WORKSPACE-<unset>}" "$PWD" "$@"\n`,
			{mode: 0o755},
		);
	}
});

afterAll(() => rmSync(state, {recursive: true, force: true}));

function launch(name: string, cwd: string, args: string[] = [], overrides?: Record<string, string>) {
	return stdout([join(root, "home/.local/bin", name), ...args], cwd, overrides)
		.split("\0")
		.slice(0, -1);
}

test("native launchers route exact and linked roots without changing cwd or vendor arguments", () => {
	for (const cwd of [mapped, linked, subdir]) {
		const claude = launch("cl", cwd, ["--print", "a prompt"]);
		expect(claude.slice(0, 3)).toEqual(["claude", hub, cwd]);
		expect(claude.slice(-2)).toEqual(["--print", "a prompt"]);
		expect(launch("co", cwd, ["--model", "a-model", "a prompt"])).toEqual([
			"codex",
			hub,
			cwd,
			"--model",
			"a-model",
			"a prompt",
		]);
		const pi = launch("piw", cwd, ["--model", "a-model", "a prompt"]);
		expect(pi.slice(0, 3)).toEqual(["pi-bolt", hub, cwd]);
		expect(pi.slice(-3)).toEqual(["--model", "a-model", "a prompt"]);
	}
	expect(launch("cl", mapped, ["auth", "status"])).toEqual(["claude", "<unset>", mapped, "auth", "status"]);
});

test("native launchers leave explicit, isolated, unmapped, non-Git, and non-dev launches alone", () => {
	for (const name of ["cl", "co", "piw"]) {
		for (const cwd of [isolated, workRepo, outside]) {
			expect(launch(name, cwd)[1]).toBe("<unset>");
		}
		expect(launch(name, mapped, [], {BL_WORKSPACE: isolated})[1]).toBe(isolated);
		expect(launch(name, mapped, [], {BL_WORKSPACE: ""})[1]).toBe("");
		expect(launch(name, mapped, [], {MISE_ENV: "work"})[1]).toBe("<unset>");
		expect(launch(name, mapped, [], {MISE_ENV: "personal"})[1]).toBe("<unset>");
		expect(launch(name, mapped, [], {XDG_CONFIG_HOME: join(state, "not configured")})[1]).toBe("<unset>");
	}
});

test.skipIf(process.getuid?.() === 0)("a route file read failure stops the launch", () => {
	const xdg = join(state, "unreadable");
	const routes = join(xdg, "botlake/hub-projects");
	mkdirSync(join(xdg, "botlake"), {recursive: true});
	writeFileSync(routes, `${mapped}\n`);
	chmodSync(routes, 0o000);
	const args = [join(root, "home/.local/bin/co")];
	const result = run(args, mapped, {XDG_CONFIG_HOME: xdg});
	expect(result.exitCode).not.toBe(0);
	expect(result.stdout.toString()).toBe("");
	expect(result.stderr.toString()).toContain("hub-projects");
});

test("co routes using Codex's directory, not the launcher's cwd", () => {
	for (const args of [
		["-C", linked],
		["exec", "--cd", subdir],
		[`--cd=${subdir}`],
		[`-C${linked}`],
		[`-C=${linked}`],
	]) {
		expect(launch("co", outside, args)).toEqual(["codex", hub, outside, ...args]);
	}
	expect(launch("co", mapped, ["--cd", workRepo])[1]).toBe("<unset>");
	expect(launch("co", outside, ["--", "--cd", linked])[1]).toBe("<unset>");
});

test("the login baseline adds the shim only on the dev Mac and never exports a lake", () => {
	for (const shell of ["/bin/sh", "/bin/bash", "/bin/zsh"]) {
		for (const profile of ["dev", "personal", "work"]) {
			const out = stdout(
				[
					shell,
					"-c",
					`. "$1/config/env/base.sh"; printf "%s\\n" "\${BL_WORKSPACE-<unset>}" "\${PATH%%:*}"`,
					"env-probe",
					root,
				],
				outside,
				{MISE_ENV: profile},
			);
			const first =
				profile === "dev" && process.platform === "darwin" ? "dev/dots/config/botlake/bin" : ".local/bin";
			expect(out).toBe(`<unset>\n${join(home, first)}\n`);
		}
	}
});

test.skipIf(!existsSync(brewBl))(
	"the bl shim selects the real request workspace and preserves caller coordinates",
	() => {
		const shim = join(root, "config/botlake/bin/bl");
		function request(cwd: string, args: string[], overrides?: Record<string, string>) {
			return JSON.parse(stdout([shim, "--dry-run", ...args], cwd, overrides));
		}
		const plain = JSON.parse(
			stdout(
				["/bin/sh", "-c", '. "$1/config/env/base.sh"; exec bl --dry-run fixture', "bl-probe", root],
				subdir,
			),
		);
		expect(plain).toMatchObject({
			workspace: hub,
			cwd: subdir,
			payload: {cwd: subdir, worktree_root: linked, git_common_dir: join(mapped, ".git")},
		});
		expect(request(outside, ["--cwd", subdir, "fixture"])).toMatchObject({workspace: hub, cwd: subdir});
		expect(request(state, ["--json", "--input", "{}", "--cwd=linked", "fixture"])).toMatchObject({
			workspace: hub,
			cwd: linked,
		});
		expect(request(mapped, ["--cwd", workRepo, "fixture"]).workspace).toBe(workRepo);
		expect(request(isolated, ["fixture"]).workspace).toBe(isolated);
		expect(request(mapped, ["--workspace", isolated, "fixture"], {BL_WORKSPACE: workRepo}).workspace).toBe(
			isolated,
		);
		expect(request(mapped, ["--workspace=", "fixture"]).workspace).toBe(mapped);
		const common = join(isolated, ".git");
		expect(request(mapped, ["--git-common-dir", common, "fixture"])).toMatchObject({
			workspace: mapped,
			payload: {git_common_dir: common},
		});
		expect(request(workRepo, [`--git-common-dir=${join(mapped, ".git")}`, "fixture"]).workspace).toBe(
			workRepo,
		);
		expect(request(mapped, ["fixture"], {BL_WORKSPACE: isolated}).workspace).toBe(isolated);
		expect(request(mapped, ["fixture"], {MISE_ENV: "work"}).workspace).toBe(mapped);
		expect(request(mapped, ["--", "fixture", "--workspace", isolated, "--cwd", workRepo])).toMatchObject({
			workspace: hub,
			cwd: mapped,
			payload: {argv: ["--workspace", isolated, "--cwd", workRepo]},
		});
		const unmappedArgv = ["--dry-run", "fixture"];
		const untouched = run([shim, ...unmappedArgv], outside);
		const direct = run([brewBl, ...unmappedArgv], outside);
		expect(direct.exitCode).not.toBe(0);
		expect(untouched.exitCode).toBe(direct.exitCode);
		expect(untouched.stderr.toString()).toBe(direct.stderr.toString());
	},
);
