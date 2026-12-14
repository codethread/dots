import {expect, test} from "bun:test";
import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";

const root = new URL("../../", import.meta.url);
const botlake = "/opt/homebrew/opt/botlake/bin/botlake";

test("Homebrew provisions the CLIs used by the supervisor", async () => {
	const config = Bun.TOML.parse(await Bun.file(new URL("mise.toml", root)).text()) as {
		bootstrap: {hooks: Record<string, string>};
		daemons: Record<string, {run: string; ready_cmd: string}>;
	};
	expect(config.bootstrap.hooks["pre-repos"]).toContain(
		"/opt/homebrew/bin/brew tap codethread/botlake https://github.com/codethread/botlake",
	);
	expect(config.bootstrap.hooks["pre-repos"]).toContain(
		"HOMEBREW_NO_INSTALL_UPGRADE=1 /opt/homebrew/bin/brew install codethread/botlake/botlake",
	);
	expect(config.daemons["botlake-supervisor"]?.run).toContain(`exec ${botlake} start`);
	expect(config.daemons["botlake-supervisor"]?.ready_cmd).toBe(`${botlake} status`);
});

test.each([
	["dev", "hub"],
	["work", "botlake"],
])("%s dashboard starts and selects %s", async (profile, project) => {
	const source = await Bun.file(new URL(`.mise/conf.d/botlake-ui.${profile}.toml`, root)).text();
	const {daemons} = Bun.TOML.parse(source) as {daemons: Record<string, {init: string; run: string}>};
	const workspace = `"$HOME/dev/projects/${project}"`;
	const initEnv = profile === "dev" ? "MISE_ENV=dev " : "";
	expect(daemons["botlake-ui"]?.init).toBe(`${initEnv}${botlake} lake start --workspace ${workspace}`);
	expect(daemons["botlake-ui"]?.run).toContain('PATH="/opt/homebrew/opt/botlake/bin:');
	expect(daemons["botlake-ui"]?.run).toEndWith(
		`bun run start --workspace ${workspace} --host 127.0.0.1 --port 4174`,
	);
});

async function startFixture({
	status,
	profile = "dev",
	bootstrapProfile,
	managedPid = "123",
	startExit = "0",
}: {
	status: string;
	profile?: string;
	bootstrapProfile?: string;
	managedPid?: string;
	startExit?: string;
}) {
	const state = await mkdtemp(join(tmpdir(), "dots-botlake-"));
	try {
		const bin = join(state, ".local/bin");
		await mkdir(bin, {recursive: true});
		const log = join(state, "commands");
		const brewBotlake = join(bin, "brew-botlake");
		const script = (await Bun.file(new URL("boot/start-botlake.sh", root)).text()).replaceAll(
			botlake,
			brewBotlake,
		);
		await writeFile(join(state, "start.sh"), script);
		await writeFile(
			brewBotlake,
			`#!/bin/bash
printf 'brew-botlake %s\\n' "$*" >> "$LOG"
if [ "$1" = status ]; then
  if [ "$STATUS" = stopped ]; then echo 'supervisor unavailable' >&2; exit 1; fi
  printf '%s\\n' "$STATUS"
else
  printf 'lake env MISE_ENV=%s\\n' "$MISE_ENV" >> "$LOG"
fi
`,
			{mode: 0o755},
		);
		await writeFile(
			join(bin, "mise"),
			`#!/bin/bash
printf 'mise %s\\n' "$*" >> "$LOG"
if [ "$2" = status ]; then printf '{"pid":%s}\\n' "$MANAGED_PID"; fi
if [ "$2" = start ]; then exit "$START_EXIT"; fi
`,
			{mode: 0o755},
		);
		const child = Bun.spawn(["/bin/bash", join(state, "start.sh")], {
			env: {
				...process.env,
				HOME: state,
				MISE_ENV: profile,
				BOTLAKE_PROFILE: bootstrapProfile,
				PATH: `${bin}:/opt/homebrew/bin:/usr/bin:/bin`,
				LOG: log,
				STATUS: status,
				MANAGED_PID: managedPid,
				START_EXIT: startExit,
			},
			stdout: "ignore",
			stderr: "pipe",
		});
		const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
		return {
			code,
			stderr,
			hub: join(state, "dev/projects/hub"),
			commands: (await Bun.file(log).text()).trim().split("\n"),
		};
	} finally {
		await rm(state, {recursive: true, force: true});
	}
}

test("dev starts a stopped managed supervisor before Hub", async () => {
	const result = await startFixture({status: "stopped"});
	expect(result.code).toBe(0);
	expect(result.stderr).toContain("supervisor unavailable");
	expect(result.commands).toEqual([
		"brew-botlake status",
		"mise daemons start botlake-supervisor",
		`brew-botlake lake start --workspace ${result.hub}`,
		"lake env MISE_ENV=dev",
	]);
});

test("dev reuses a supervisor already owned by mise", async () => {
	const result = await startFixture({status: '{"pid":123}'});
	expect(result.code).toBe(0);
	expect(result.stderr).toBe("");
	expect(result.commands).toEqual([
		"brew-botlake status",
		"mise daemons status botlake-supervisor --json",
		"mise daemons start botlake-supervisor",
		`brew-botlake lake start --workspace ${result.hub}`,
		"lake env MISE_ENV=dev",
	]);
});

test.each(["dev", "work", "personal", ""])("profile %j preserves an external supervisor", async (profile) => {
	const result = await startFixture({status: '{"pid":456}', profile});
	expect(result.code).toBe(0);
	expect(result.stderr).toContain("running outside mise");
	expect(result.commands).toEqual([
		"brew-botlake status",
		"mise daemons status botlake-supervisor --json",
		...(profile === "dev"
			? [`brew-botlake lake start --workspace ${result.hub}`, "lake env MISE_ENV=dev"]
			: []),
	]);
});

test.each(["work", "personal", ""])("profile %j starts a missing supervisor without Hub", async (profile) => {
	const result = await startFixture({status: "stopped", profile});
	expect(result.code).toBe(0);
	expect(result.commands).toEqual(["brew-botlake status", "mise daemons start botlake-supervisor"]);
});

test("an explicit dev bootstrap starts Hub with the dev lake environment", async () => {
	const result = await startFixture({status: "stopped", profile: "personal", bootstrapProfile: "dev"});
	expect(result.code).toBe(0);
	expect(result.commands.slice(2)).toEqual([
		`brew-botlake lake start --workspace ${result.hub}`,
		"lake env MISE_ENV=dev",
	]);
});

test("an explicit non-dev bootstrap ignores an inherited dev selector", async () => {
	const result = await startFixture({status: "stopped", profile: "dev", bootstrapProfile: ""});
	expect(result.code).toBe(0);
	expect(result.commands).toEqual(["brew-botlake status", "mise daemons start botlake-supervisor"]);
});

test("failed managed startup does not attempt to start a lake", async () => {
	const result = await startFixture({status: "stopped", managedPid: "null", startExit: "17"});
	expect(result.code).toBe(17);
	expect(result.commands).toEqual(["brew-botlake status", "mise daemons start botlake-supervisor"]);
});

test("malformed supervisor status fails visibly instead of taking ownership", async () => {
	const result = await startFixture({status: "{}"});
	expect(result.code).not.toBe(0);
	expect(result.commands).toEqual(["brew-botlake status"]);
});
