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
const dots = root.replace(/\/$/, "");
const brewBl = "/opt/homebrew/opt/botlake/bin/bl";
const scratch = join(root, ".wip");
const outside = "/"; // A directory under scratch would inherit the enclosing dots worktree.
const profiles = ["dev", "personal", "work"];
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

test.each(
	profiles,
)("%s: native launchers route exact and linked roots without changing cwd or vendor arguments", (profile) => {
	for (const cwd of [mapped, linked, subdir]) {
		const claude = launch("cl", cwd, ["--print", "a prompt"], {MISE_ENV: profile});
		expect(claude.slice(0, 3)).toEqual(["claude", hub, cwd]);
		expect(claude.slice(-2)).toEqual(["--print", "a prompt"]);
		expect(launch("co", cwd, ["--model", "a-model", "a prompt"], {MISE_ENV: profile})).toEqual([
			"codex",
			hub,
			cwd,
			"--model",
			"a-model",
			"a prompt",
		]);
		const pi = launch("piw", cwd, ["--model", "a-model", "a prompt"], {MISE_ENV: profile});
		expect(pi.slice(0, 3)).toEqual(["pi-bolt", hub, cwd]);
		expect(pi.slice(-3)).toEqual(["--model", "a-model", "a prompt"]);
	}
	expect(launch("cl", mapped, ["auth", "status"])).toEqual(["claude", "<unset>", mapped, "auth", "status"]);
});

test.each(
	profiles,
)("%s: native launchers leave explicit, isolated, unmapped, non-Git and unrouted launches alone", (profile) => {
	const as = (overrides: Record<string, string> = {}) => ({MISE_ENV: profile, ...overrides});
	for (const name of ["cl", "co", "piw"]) {
		for (const cwd of [isolated, workRepo, outside]) {
			expect(launch(name, cwd, [], as())[1]).toBe("<unset>");
		}
		expect(launch(name, mapped, [], as({BL_WORKSPACE: isolated}))[1]).toBe(isolated);
		expect(launch(name, mapped, [], as({BL_WORKSPACE: ""}))[1]).toBe("");
		expect(launch(name, mapped, [], as({XDG_CONFIG_HOME: join(state, "not configured")}))[1]).toBe("<unset>");
	}
});

test("the state route file wins over the pre-converge config file, which is the fallback", () => {
	const stateHome = join(state, "state home");
	const stateRoutes = join(stateHome, ".local/state/botlake/hub-projects");
	const configRoutes = join(stateHome, ".config/botlake/hub-projects");
	mkdirSync(join(stateHome, ".local/state/botlake"), {recursive: true});
	mkdirSync(join(stateHome, ".config/botlake"), {recursive: true});
	const as = {HOME: stateHome, PATH: env.PATH as string, DOTFILES: dots};
	const routed = (cwd: string) => launch("co", cwd, [], as)[1];

	expect(routed(mapped)).toBe("<unset>"); // Neither file: no routing.
	writeFileSync(configRoutes, `${mapped}\n`);
	expect(routed(mapped)).toBe(join(stateHome, "dev/projects/hub"));
	writeFileSync(stateRoutes, `${workRepo}\n`);
	expect(routed(mapped)).toBe("<unset>");
	expect(routed(workRepo)).toBe(join(stateHome, "dev/projects/hub"));
	rmSync(configRoutes);
	expect(routed(workRepo)).toBe(join(stateHome, "dev/projects/hub"));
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

test("the login baseline adds the shim on a Mac with a route file and never exports a lake", () => {
	const unrouted = join(state, "unrouted home");
	const stateOnly = join(state, "state-only home");
	mkdirSync(unrouted, {recursive: true});
	mkdirSync(join(stateOnly, ".local/state/botlake"), {recursive: true});
	writeFileSync(join(stateOnly, ".local/state/botlake/hub-projects"), `${mapped}\n`);
	for (const shell of ["/bin/sh", "/bin/bash", "/bin/zsh"]) {
		for (const profile of profiles) {
			const probe = (overrides: Record<string, string>) =>
				stdout(
					[
						shell,
						"-c",
						`. "$1/config/env/base.sh"; printf "%s\\n" "\${BL_WORKSPACE-<unset>}" "\${PATH%%:*}"`,
						"env-probe",
						root,
					],
					outside,
					{MISE_ENV: profile, ...overrides},
				);
			const shim = process.platform === "darwin" ? join(root, "config/botlake/bin") : null;
			expect(probe({HOME: unrouted, DOTFILES: dots})).toBe(`<unset>\n${join(unrouted, ".local/bin")}\n`);
			expect(probe({HOME: stateOnly, DOTFILES: dots})).toBe(
				`<unset>\n${shim ?? join(stateOnly, ".local/bin")}\n`,
			);
			// The fixture home has only the pre-converge config route file, as dev has before converging.
			const first = process.platform === "darwin" ? "dev/dots/config/botlake/bin" : ".local/bin";
			expect(probe({})).toBe(`<unset>\n${join(home, first)}\n`);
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
		for (const profile of profiles) {
			expect(request(mapped, ["fixture"], {MISE_ENV: profile}).workspace).toBe(hub);
		}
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
