import {expect, test} from "bun:test";
import {mkdir, mkdtemp, rm, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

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

test("a one-shot login daemon starts the Hub lake after the supervisor on every profile", async () => {
	const config = Bun.TOML.parse(await Bun.file(new URL("mise.toml", root)).text()) as {
		daemons: Record<string, Record<string, unknown>>;
	};
	expect(config.daemons["botlake-hub"]).toEqual({
		run: "exec boot/start-botlake.sh --lake-only",
		depends: ["botlake-supervisor"],
		oneshot: true,
		boot_start: true,
		retry: false,
	});
});

test("the dev dashboard starts and selects Hub; no other profile declares one", async () => {
	const workspace = '"$HOME/dev/projects/hub"';
	const source = await Bun.file(new URL(".mise/conf.d/botlake-ui.dev.toml", root)).text();
	const {daemons} = Bun.TOML.parse(source) as {daemons: Record<string, {init: string; run: string}>};
	expect(daemons["botlake-ui"]?.init).toBe(`MISE_ENV=dev ${botlake} lake start --workspace ${workspace}`);
	expect(daemons["botlake-ui"]?.run).toContain('PATH="/opt/homebrew/opt/botlake/bin:');
	expect(daemons["botlake-ui"]?.run).toEndWith(
		`bun run start --workspace ${workspace} --host 127.0.0.1 --port 4174`,
	);
	const fragments = await Array.fromAsync(
		new Bun.Glob("botlake-ui.*.toml").scan(new URL(".mise/conf.d", root).pathname),
	);
	expect(fragments).toEqual(["botlake-ui.dev.toml"]);
});

const profiles = [
	["dev", "dev", "full"],
	["personal", "laptop", "thin"],
	["work", "work-mac", "thin"],
] as const;

async function startFixture({
	status,
	profile = "dev",
	bootstrapProfile,
	managedPid = "123",
	startExit = "0",
	args = [],
	hubCheckout = true,
	user = "fixture",
}: {
	status: string;
	profile?: string;
	bootstrapProfile?: string;
	managedPid?: string;
	startExit?: string;
	args?: string[];
	hubCheckout?: boolean;
	user?: string;
}) {
	const state = await mkdtemp(join(tmpdir(), "dots-botlake-"));
	try {
		const bin = join(state, ".local/bin");
		const dots = join(state, "dots");
		await mkdir(bin, {recursive: true});
		await mkdir(join(dots, "boot"), {recursive: true});
		// The script sources the real login baseline from its own checkout.
		await symlink(fileURLToPath(new URL("config", root)), join(dots, "config"));
		if (hubCheckout) await mkdir(join(state, "dev/projects/hub"), {recursive: true});
		const log = join(state, "commands");
		await writeFile(log, "");
		const brewBotlake = join(bin, "brew-botlake");
		const script = (await Bun.file(new URL("boot/start-botlake.sh", root)).text()).replaceAll(
			botlake,
			brewBotlake,
		);
		await writeFile(join(dots, "boot/start-botlake.sh"), script);
		await writeFile(
			brewBotlake,
			`#!/bin/bash
printf 'brew-botlake %s\\n' "$*" >> "$LOG"
if [ "$1" = status ]; then
  if [ "$STATUS" = stopped ]; then echo 'supervisor unavailable' >&2; exit 1; fi
  printf '%s\\n' "$STATUS"
else
  printf 'lake env MISE_ENV=%s CT_HOST=%s CT_SLICE=%s BL_WORKSPACE=%s\\n' "$MISE_ENV" "$CT_HOST" "$CT_SLICE" "\${BL_WORKSPACE-<unset>}" >> "$LOG"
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
		const env: Record<string, string> = {
			HOME: state,
			USER: user,
			SHELL: "/bin/bash",
			PATH: `${bin}:/opt/homebrew/bin:/usr/bin:/bin`,
			LOG: log,
			STATUS: status,
			MANAGED_PID: managedPid,
			START_EXIT: startExit,
		};
		if (profile) env.MISE_ENV = profile;
		if (bootstrapProfile !== undefined) env.BOTLAKE_PROFILE = bootstrapProfile;
		const child = Bun.spawn(["/bin/bash", join(dots, "boot/start-botlake.sh"), ...args], {
			env,
			stdout: "ignore",
			stderr: "pipe",
		});
		const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
		return {
			code,
			stderr,
			hub: join(state, "dev/projects/hub"),
			commands: (await Bun.file(log).text()).trim().split("\n").filter(Boolean),
		};
	} finally {
		await rm(state, {recursive: true, force: true});
	}
}

const lakeStart = (hub: string, [selector, host, slice]: readonly string[]) => [
	`brew-botlake lake start --workspace ${hub}`,
	`lake env MISE_ENV=${selector} CT_HOST=${host} CT_SLICE=${slice} BL_WORKSPACE=<unset>`,
];

test.each(profiles)("%s starts a stopped managed supervisor before Hub", async (selector, host, slice) => {
	const identity = [selector, host, slice];
	const result = await startFixture({status: "stopped", profile: identity[0]});
	expect(result.code).toBe(0);
	expect(result.stderr).toContain("supervisor unavailable");
	expect(result.commands).toEqual([
		"brew-botlake status",
		"mise daemons start botlake-supervisor",
		...lakeStart(result.hub, identity),
	]);
});

test.each(profiles)("%s reuses a supervisor already owned by mise", async (selector, host, slice) => {
	const identity = [selector, host, slice];
	const result = await startFixture({status: '{"pid":123}', profile: identity[0]});
	expect(result.code).toBe(0);
	expect(result.stderr).toBe("");
	expect(result.commands).toEqual([
		"brew-botlake status",
		"mise daemons status botlake-supervisor --json",
		"mise daemons start botlake-supervisor",
		...lakeStart(result.hub, identity),
	]);
});

test.each(
	profiles,
)("%s preserves an external supervisor and still starts Hub", async (selector, host, slice) => {
	const identity = [selector, host, slice];
	const result = await startFixture({status: '{"pid":456}', profile: identity[0]});
	expect(result.code).toBe(0);
	expect(result.stderr).toContain("running outside mise");
	expect(result.commands).toEqual([
		"brew-botlake status",
		"mise daemons status botlake-supervisor --json",
		...lakeStart(result.hub, identity),
	]);
});

test.each(
	profiles,
)("the %s bootstrap profile selects the lake environment over an inherited one", async (selector, host, slice) => {
	const identity = [selector, host, slice];
	const inherited = identity[0] === "dev" ? "work" : "dev";
	const result = await startFixture({status: "stopped", profile: inherited, bootstrapProfile: identity[0]});
	expect(result.code).toBe(0);
	expect(result.commands.slice(2)).toEqual(lakeStart(result.hub, identity));
});

test.each(
	profiles,
)("the %s login daemon starts only the lake, with its registered selector", async (selector, host, slice) => {
	const identity = [selector, host, slice];
	const result = await startFixture({status: "stopped", profile: identity[0], args: ["--lake-only"]});
	expect(result.code).toBe(0);
	expect(result.commands).toEqual(lakeStart(result.hub, identity));
});

test("an empty bootstrap profile keeps the inherited selector; without one the account decides", async () => {
	const inherited = await startFixture({status: "stopped", profile: "personal", bootstrapProfile: ""});
	expect(inherited.commands.slice(2)).toEqual(lakeStart(inherited.hub, profiles[1]));
	const account = await startFixture({
		status: "stopped",
		profile: "",
		bootstrapProfile: "",
		user: "codethread",
	});
	expect(account.commands.slice(2)).toEqual(lakeStart(account.hub, profiles[1]));
});

test("no Hub checkout: the supervisor starts and no lake does", async () => {
	const result = await startFixture({status: "stopped", hubCheckout: false});
	expect(result.code).toBe(0);
	expect(result.stderr).toContain("No Hub checkout");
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
