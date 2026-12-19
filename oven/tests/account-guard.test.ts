import {afterAll, describe, expect, test} from "bun:test";
import {mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {evaluate, parseEvent, parsePolicy} from "../shared/account-guard";

// A disposable home with a denied work tree, personal checkouts and links into them.
const home = realpathSync(mkdtempSync(join(tmpdir(), "account-guard-")));
const work = join(home, "work");
const dev = join(home, "dev");
mkdirSync(join(work, "repo"), {recursive: true});
mkdirSync(join(work, "mine"), {recursive: true});
mkdirSync(join(dev, "dots", "config"), {recursive: true});
mkdirSync(join(dev, "owned"), {recursive: true});
mkdirSync(join(home, "project"), {recursive: true});
writeFileSync(join(dev, "dots", "config", "settings.json"), "{}");
symlinkSync(join(dev, "dots", "config", "settings.json"), join(home, "settings.json"));
symlinkSync(join(dev, "dots", "config"), join(home, ".config-link"));
symlinkSync(join(dev, "dots", "missing.txt"), join(home, "dangling.txt"));

afterAll(() => rmSync(home, {recursive: true, force: true}));

const MESSAGE = "Hand this to the Hub lake.";
const touchPolicy = {denyTouch: ["~/work"], allow: ["~/work/mine"], message: MESSAGE};
const editPolicy = {denyEdit: ["$HOME/dev"], allow: ["~/dev/owned"], message: MESSAGE};

const verdict = (
	policy: object,
	event: {tool_name?: string; tool_input?: unknown; cwd?: string},
	extraAllow?: string,
): string | undefined => {
	const parsed = parsePolicy(JSON.stringify(policy), {home, extraAllow});
	if (!parsed.ok) throw new Error(parsed.error);
	const parsedEvent = parseEvent(JSON.stringify({cwd: join(home, "project"), ...event}), "/");
	if (!parsedEvent.ok) throw new Error(parsedEvent.error);
	return evaluate(parsed.value, parsedEvent.value, home);
};

describe("denyTouch", () => {
	const touch = (toolInput: unknown, toolName = "Read") =>
		verdict(touchPolicy, {tool_name: toolName, tool_input: toolInput});

	// Hub's pb-guard cases, with the policy's root in place of its fixed one.
	test.each([
		["Read tilde path", {file_path: "~/work/.probe"}],
		["Read absolute path", {file_path: `${work}/.probe`}],
		["Pi read with @ prefix", {path: "@~/work/.probe"}],
		["Write to the root itself", {file_path: "~/work", content: "x"}],
		["NotebookEdit", {notebook_path: `${work}/n.ipynb`, new_source: ""}],
		["Grep path", {pattern: "foo", path: "~/work"}],
		["Glob pattern", {pattern: "~/work/**/*.ts"}],
		["relative path", {file_path: "../work/x"}],
		["Bash $HOME", {command: 'cat "$HOME/work/.probe"'}],
		// biome-ignore lint/suspicious/noTemplateCurlyInString: a shell command spelling ${HOME} literally
		["Bash ${HOME}", {command: "ls ${HOME}/work"}],
		["Bash substitution", {command: "echo $(cat ~/work/x)"}],
		["Bash relative", {command: "ls ../work/x"}],
		["Bash flag value", {command: `rg foo --path=${work}`}],
		["bl dispatch", {command: "bl dispatch --cwd ~/work/repo 'do it'"}],
		["Bash workdir", {command: "ls", workdir: `${work}/repo`}],
		["command array", {command: ["bash", "-lc", "cat ~/work/x"]}],
		[
			"Codex apply_patch header",
			{command: `*** Begin Patch\n*** Update File: ${work}/x\n@@\n-a\n+b\n*** End Patch`},
		],
		[
			"Codex apply_patch move",
			{command: "*** Begin Patch\n*** Update File: a.ts\n*** Move to: ~/work/a.ts\n*** End Patch"},
		],
		["a sibling of the allowed subtree", {file_path: "~/work/repo/x"}],
	])("denies %s", (_name, toolInput) => {
		expect(touch(toolInput)).toBe(`Blocked: Read names a location under ~/work.\n${MESSAGE}`);
	});

	test.each([
		["unrelated Read", {file_path: `${home}/project/README.md`}],
		["sibling with the root as prefix", {file_path: "~/workx/file"}],
		["same name inside the project", {file_path: "work/notes.md"}],
		[
			"Edit text mentioning the root",
			{file_path: "AGENTS.md", old_string: "Never touch ~/work", new_string: ""},
		],
		["Write content mentioning the root", {file_path: "notes.md", content: `see ${work}/x`}],
		["Bash unrelated", {command: "git status --short"}],
		[
			"apply_patch body mentioning the root",
			{command: "*** Begin Patch\n*** Update File: AGENTS.md\n@@\n-Never touch ~/work\n*** End Patch"},
		],
		["no input", undefined],
		["a location inside the allowed subtree", {file_path: "~/work/mine/notes.md"}],
		["a command inside the allowed subtree", {command: "ls ~/work/mine", workdir: `${work}/mine`}],
	])("allows %s", (_name, toolInput) => {
		expect(touch(toolInput)).toBeUndefined();
	});

	test("denies any call whose session directory is under a root, but not under an allowed one", () => {
		const call = {tool_name: "Bash", tool_input: {command: "git status"}};
		expect(verdict(touchPolicy, {...call, cwd: join(work, "repo")})).toBe(
			`Blocked: the session's directory is under ~/work.\n${MESSAGE}`,
		);
		expect(verdict(touchPolicy, {...call, cwd: join(work, "mine")})).toBeUndefined();
	});

	test("names a location through a link into the root only by its spelled path", () => {
		symlinkSync(work, join(home, "project", "work-link"));
		expect(touch({file_path: `${home}/project/work-link/x`})).toBeUndefined();
	});
});

describe("denyEdit", () => {
	const edit = (toolName: string, toolInput: unknown) =>
		verdict(editPolicy, {tool_name: toolName, tool_input: toolInput});
	const denied = (toolName: string) => `Blocked: ${toolName} edits a file under $HOME/dev.\n${MESSAGE}`;

	test.each([
		["Edit", {file_path: `${dev}/dots/README.md`, old_string: "a", new_string: "b"}],
		["Write", {file_path: "~/dev/dots/new.md", content: "x"}],
		["NotebookEdit", {notebook_path: `${dev}/dots/n.ipynb`, new_source: ""}],
		["edit", {path: "@~/dev/dots/README.md", edits: []}],
		["write", {path: `${dev}/dots/new.md`, content: "x"}],
	])("denies %s under the root", (toolName, toolInput) => {
		expect(edit(toolName, toolInput)).toBe(denied(toolName));
	});

	test("denies an edit through a home-directory link into the root", () => {
		expect(edit("Edit", {file_path: "~/settings.json", old_string: "{", new_string: "["})).toBe(
			denied("Edit"),
		);
		expect(edit("write", {path: `${home}/settings.json`, content: "{}"})).toBe(denied("write"));
	});

	test("denies a new file under a linked parent that resolves into the root", () => {
		expect(edit("Write", {file_path: "~/.config-link/new/deeper.json", content: "{}"})).toBe(denied("Write"));
	});

	test("denies a write through a dangling link into the root", () => {
		expect(edit("Write", {file_path: "~/dangling.txt", content: "x"})).toBe(denied("Write"));
	});

	test("denies patch adds, updates, deletes and both ends of a move", () => {
		const patch = (...headers: string[]) =>
			edit("apply_patch", {command: ["*** Begin Patch", ...headers, "*** End Patch"].join("\n")});
		expect(patch(`*** Add File: ${dev}/dots/a.ts`, "+x")).toBe(denied("apply_patch"));
		expect(patch("*** Update File: ~/dev/dots/a.ts", "@@", "-a", "+b")).toBe(denied("apply_patch"));
		expect(patch("*** Delete File: ~/settings.json")).toBe(denied("apply_patch"));
		expect(patch("*** Update File: notes.md", `*** Move to: ${dev}/dots/notes.md`)).toBe(
			denied("apply_patch"),
		);
		expect(patch(`*** Update File: ${dev}/dots/notes.md`, `*** Move to: ${home}/project/notes.md`)).toBe(
			denied("apply_patch"),
		);
		expect(patch("*** Update File: notes.md", "@@", `-see ${dev}/dots`, "+x")).toBeUndefined();
	});

	test.each([
		["Read", {file_path: `${dev}/dots/README.md`}],
		["read", {path: "~/settings.json"}],
		["Bash", {command: "git -C ~/dev/dots status"}],
		["Grep", {pattern: "x", path: `${dev}/dots`}],
	])("allows %s under the root", (toolName, toolInput) => {
		expect(edit(toolName, toolInput)).toBeUndefined();
	});

	test("allows an edit inside the allowed subtree and denies its sibling", () => {
		expect(edit("Write", {file_path: "~/dev/owned/notes.md", content: "x"})).toBeUndefined();
		expect(edit("Write", {file_path: "~/dev/dots/notes.md", content: "x"})).toBe(denied("Write"));
	});

	test("allows an edit outside every root", () => {
		expect(edit("Edit", {file_path: "notes.md", old_string: "~/dev/dots", new_string: ""})).toBeUndefined();
	});

	test("does not treat an edit tool's session directory as an edit", () => {
		expect(
			verdict(editPolicy, {tool_name: "Read", tool_input: {file_path: "x"}, cwd: join(dev, "dots")}),
		).toBeUndefined();
	});

	test("an extra allowed subtree exempts only itself", () => {
		const write = (file: string) =>
			verdict(editPolicy, {tool_name: "Write", tool_input: {file_path: file}}, `${dev}/dots/config`);
		expect(write("~/dev/dots/config/new.json")).toBeUndefined();
		expect(write("~/dev/dots/README.md")).toBe(denied("Write"));
	});
});

describe("policy and event parsing", () => {
	test.each([
		["not JSON", "{", "the policy is not valid JSON"],
		["an array", "[]", "the policy is not one JSON object"],
		["null", "null", "the policy is not one JSON object"],
		["an unknown key", '{"denyTouches": ["~/work"]}', "the policy has unknown keys: denyTouches"],
		["a root that is not a list", '{"denyEdit": "~/dev"}', `the policy's "denyEdit" must be a list of paths`],
		["a relative root", '{"allow": ["dev"]}', `the policy's "allow": "dev" is not an absolute path`],
		["a message that is not text", '{"message": 1}', `"message" must be a string`],
	])("rejects a policy that is %s", (_name, text, error) => {
		expect(parsePolicy(text, {home})).toEqual({ok: false, error});
	});

	test("accepts an empty policy, which allows everything", () => {
		const policy = parsePolicy("{}", {home});
		expect(policy.ok).toBe(true);
	});

	test.each([
		["not JSON", "not json"],
		["an array", "[]"],
		["a string", '"Read"'],
		["two documents", "{} {}"],
		["a cwd that is not text", '{"cwd": 1}'],
		["a tool name that is not text", '{"tool_name": ["Edit"]}'],
	])("rejects an event that is %s", (_name, text) => {
		expect(parseEvent(text, "/").ok).toBe(false);
	});

	test("falls back to the process directory for an event without a cwd", () => {
		expect(parseEvent('{"tool_name": "Read"}', "/tmp")).toEqual({
			ok: true,
			value: {cwd: "/tmp", toolName: "Read", toolInput: undefined},
		});
	});
});

describe("account-guard command", () => {
	const bin = join(import.meta.dir, "..", "bin", "account-guard.ts");
	const policyFile = join(home, "policy.json");
	writeFileSync(
		policyFile,
		JSON.stringify({...touchPolicy, ...editPolicy, allow: [...touchPolicy.allow, ...editPolicy.allow]}),
	);

	const run = (args: string[], stdin: string, env: Record<string, string> = {}) => {
		const proc = Bun.spawnSync(["bun", bin, ...args], {
			cwd: join(home, "project"),
			env: {PATH: process.env.PATH, HOME: home, ...env},
			stdin: Buffer.from(stdin),
		});
		return {exitCode: proc.exitCode, stderr: proc.stderr.toString()};
	};
	const event = (toolName: string, toolInput: unknown) =>
		JSON.stringify({
			hook_event_name: "PreToolUse",
			cwd: join(home, "project"),
			tool_name: toolName,
			tool_input: toolInput,
		});

	test("denies with exit 2, the reason and the policy's message on stderr", () => {
		expect(run(["--policy", policyFile], event("Bash", {command: "cat ~/work/.probe"}))).toEqual({
			exitCode: 2,
			stderr: `Blocked: Bash names a location under ~/work.\n${MESSAGE}\n`,
		});
		expect(run(["--policy", policyFile], event("Edit", {file_path: "~/settings.json"}))).toEqual({
			exitCode: 2,
			stderr: `Blocked: Edit edits a file under $HOME/dev.\n${MESSAGE}\n`,
		});
	});

	test("allows unrelated calls silently", () => {
		expect(run(["--policy", policyFile], event("Bash", {command: "ls ~/dev/dots"}))).toEqual({
			exitCode: 0,
			stderr: "",
		});
	});

	test("ACCOUNT_GUARD_ALLOW adds one allowed subtree and leaves its sibling denied", () => {
		const env = {ACCOUNT_GUARD_ALLOW: "~/work/repo"};
		expect(run(["--policy", policyFile], event("Read", {file_path: `${work}/repo/a`}), env).exitCode).toBe(0);
		expect(run(["--policy", policyFile], event("Read", {file_path: `${work}/other/a`}), env).exitCode).toBe(
			2,
		);
		expect(
			run(["--policy", policyFile], event("Read", {file_path: "x"}), {ACCOUNT_GUARD_ALLOW: "relative"}),
		).toEqual({
			exitCode: 2,
			stderr: `account-guard: ACCOUNT_GUARD_ALLOW: "relative" is not an absolute path (${policyFile}), so every call is denied.\n`,
		});
	});

	test("denies everything when the policy is missing, unreadable or malformed", () => {
		const harmless = event("Read", {file_path: "x"});
		expect(run([], harmless)).toEqual({
			exitCode: 2,
			stderr: "account-guard: no --policy given, so every call is denied.\n",
		});
		const missing = join(home, "absent.json");
		expect(run(["--policy", missing], harmless)).toEqual({
			exitCode: 2,
			stderr: `account-guard: cannot read the policy ${missing}, so every call is denied.\n`,
		});
		expect(run(["--policy", home], harmless).exitCode).toBe(2);
		const malformed = join(home, "malformed.json");
		writeFileSync(malformed, "[]");
		expect(run(["--policy", malformed], harmless).exitCode).toBe(2);
	});

	test("denies a malformed event", () => {
		expect(run(["--policy", policyFile], "not json")).toEqual({
			exitCode: 2,
			stderr: "account-guard: the event is not valid JSON, so the call is denied.\n",
		});
		expect(run(["--policy", policyFile], "").exitCode).toBe(2);
		expect(run(["--policy", policyFile], "[]").exitCode).toBe(2);
	});

	test("prints help without reading stdin", () => {
		const help = Bun.spawnSync(["bun", bin, "--help"], {stdout: "pipe"});
		expect(help.exitCode).toBe(0);
		expect(help.stdout.toString()).toContain("account-guard - ");
	});
});
