import {afterAll, beforeAll, expect, test} from "bun:test";
import {mkdtemp, rm, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";

const root = new URL("../../", import.meta.url).pathname;
const command = join(root, "home/.local/bin/claude-settings");
const home = process.env.HOME ?? "";

type Settings = {
	env: Record<string, string>;
	permissions: {allow: string[]; additionalDirectories: string[]};
	cleanupPeriodDays: number;
	attribution: {commit: string};
};

let scratch = "";
beforeAll(async () => {
	scratch = await mkdtemp(join(tmpdir(), "claude-settings-"));
});
afterAll(() => rm(scratch, {recursive: true, force: true}));

async function run(...args: string[]) {
	return runWith(undefined, ...args);
}

async function runWith(stdin: string | undefined, ...args: string[]) {
	const proc = Bun.spawn([command, ...args], {
		stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return {stdout, stderr, code};
}

async function overlay(name: string, text: string) {
	const path = join(scratch, name);
	await writeFile(path, text);
	return path;
}

const base = await Bun.file(join(root, "templates/claude-settings.base.json")).json();

test("renders the base alone for the given config dir", async () => {
	const {stdout, stderr, code} = await run("--config-dir", "~/.config/claude");
	expect({stderr, code}).toEqual({stderr: "", code: 0});
	const settings = JSON.parse(stdout) as Settings;
	expect(settings.permissions.additionalDirectories).toContain("~/.config/claude");
	expect(settings.env.SHELL).toEndWith("/bash");
	expect(settings.cleanupPeriodDays).toBe(base.cleanupPeriodDays);
	expect(stdout).not.toContain("@HOME@");
	expect(stdout).not.toContain("@CONFIG_DIR@");
	expect(stdout).toContain(`${home}/dev/dots/mods`);
	expect(stdout.endsWith("\n")).toBe(true);
	expect(stdout).toBe(`${JSON.stringify(JSON.parse(stdout), null, 2)}\n`);
});

test("an overlay overrides keys and only adds permissions", async () => {
	const file = await overlay(
		"ok.json",
		JSON.stringify({
			cleanupPeriodDays: 1,
			env: {EXTRA: "yes"},
			permissions: {allow: ["Read(/fixture/**)"]},
		}),
	);
	const {stdout, code} = await run("--config-dir", "~/.claude", "--overlay", file);
	expect(code).toBe(0);
	const settings = JSON.parse(stdout) as Settings;
	expect(settings.cleanupPeriodDays).toBe(1);
	expect(settings.env.EXTRA).toBe("yes");
	expect(settings.env.TMPDIR).toBe(base.env.TMPDIR);
	expect(settings.permissions.allow).toContain("Read(/fixture/**)");
	expect(settings.permissions.allow).toContain("Bash");
	expect(settings.permissions.additionalDirectories).toContain("~/.claude");
});

const notOneObject = [
	["empty", ""],
	["null", "null"],
	["false", "false"],
	["a string", '"x"'],
	["malformed JSON", "{not json"],
	["an array", "[1]"],
	["two documents", "{} {}"],
] as const;

test.each(
	notOneObject,
)("a %s overlay file exits non-zero with a message and no settings", async (name, text) => {
	const file = await overlay(`bad-${name.replaceAll(" ", "-")}.json`, text);
	const {stdout, stderr, code} = await run("--config-dir", "~/.claude", "--overlay", file);
	expect(code).not.toBe(0);
	expect(stdout).toBe("");
	expect(stderr).toContain("claude-settings:");
});

test.each(
	notOneObject,
)("a %s overlay on stdin exits non-zero with a message and no settings", async (_name, text) => {
	const {stdout, stderr, code} = await runWith(text, "--config-dir", "~/.claude", "--overlay", "/dev/stdin");
	expect(code).not.toBe(0);
	expect(stdout).toBe("");
	expect(stderr).toContain("claude-settings:");
});

test("an object overlay on stdin renders like the same file", async () => {
	const text = JSON.stringify({cleanupPeriodDays: 1});
	const file = await overlay("stdin-twin.json", text);
	const fromFile = await run("--config-dir", "~/.claude", "--overlay", file);
	const fromStdin = await runWith(text, "--config-dir", "~/.claude", "--overlay", "/dev/stdin");
	expect(fromStdin.code).toBe(0);
	expect(fromStdin.stdout).toBe(fromFile.stdout);
	expect(JSON.parse(fromStdin.stdout).cleanupPeriodDays).toBe(1);
});

test("an empty object overlay renders the base", async () => {
	const alone = await run("--config-dir", "~/.claude");
	const {stdout, code} = await runWith("{}", "--config-dir", "~/.claude", "--overlay", "/dev/stdin");
	expect(code).toBe(0);
	expect(stdout).toBe(alone.stdout);
});

test("an unreadable overlay and a missing config dir fail", async () => {
	const missing = await run("--config-dir", "~/.claude", "--overlay", join(scratch, "absent.json"));
	expect(missing.code).not.toBe(0);
	expect(missing.stderr).toContain("unreadable overlay");
	const noDir = await run();
	expect(noDir.code).not.toBe(0);
	expect(noDir.stderr).toContain("--config-dir is required");
});

test("--help prints usage", async () => {
	const {stdout, code} = await run("--help");
	expect(code).toBe(0);
	expect(stdout).toContain("Usage: claude-settings --config-dir DIR [--overlay FILE]");
});

test("works through a link elsewhere, as ~/.local/bin does", async () => {
	const link = join(scratch, "linked-claude-settings");
	await symlink(command, link);
	const direct = await run("--config-dir", "~/.claude");
	const proc = Bun.spawn([link, "--config-dir", "~/.claude"], {stdout: "pipe"});
	expect(await new Response(proc.stdout).text()).toBe(direct.stdout);
});

test("the personal overlay adds only the account guard's PreToolUse hook", async () => {
	const alone = await run("--config-dir", "~/.config/claude");
	const personal = await run(
		"--config-dir",
		"~/.config/claude",
		"--overlay",
		join(root, "templates/claude-settings-personal-overlay.json"),
	);
	expect(personal.code).toBe(0);
	const settings = JSON.parse(personal.stdout);
	expect(settings.hooks.PreToolUse).toEqual([
		{
			matcher: "Read|Edit|Write|NotebookEdit|Grep|Glob|Bash",
			hooks: [
				{
					type: "command",
					command: '"$HOME/.local/bin/account-guard" --policy "$HOME/.config/account-guard/personal.json"',
					timeout: 10,
				},
			],
		},
	]);
	delete settings.hooks.PreToolUse;
	expect(settings).toEqual(JSON.parse(alone.stdout));
});
