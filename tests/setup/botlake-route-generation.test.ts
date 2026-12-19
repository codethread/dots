import {afterEach, beforeEach, expect, test} from "bun:test";
import {
	closeSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const profiles = ["dev", "personal", "work"];
let home: string;
let hub: string;
let xdg: string;
let state: string;
let config: string;
let routes: string;
let extras: string;
let env: Record<string, string>;

// Hub's mise-free PATH: drop mise shims, which outside a trusted checkout fail on untrusted config.
function isolatedPath() {
	const path = process.env.PATH;
	if (!path) throw new Error("PATH is required to locate Git and jq");
	const kept = path.split(":").filter((dir) => !dir.endsWith("/mise/shims"));
	return [dirname(process.execPath), ...kept].join(":");
}

beforeEach(() => {
	const scratch = join(root, ".wip");
	mkdirSync(scratch, {recursive: true});
	home = realpathSync(mkdtempSync(join(scratch, "route-generation-")));
	hub = join(home, "dev/projects/hub");
	xdg = join(home, "xdg config");
	state = join(home, ".local/state/botlake");
	config = join(xdg, "botlake");
	routes = join(state, "hub-projects");
	extras = join(config, "hub-projects.extra");
	env = {
		HOME: home,
		XDG_CONFIG_HOME: xdg,
		XDG_STATE_HOME: join(home, "ignored state"),
		MISE_ENV: "dev",
		PATH: isolatedPath(),
		GIT_CONFIG_NOSYSTEM: "1",
	};
	const cli = join(hub, "packages/recipes/src");
	mkdirSync(cli, {recursive: true});
	// Stands in for Hub's published list: one list per MISE_ENV, exit 2 for an unresolved host.
	writeFileSync(
		join(cli, "projects-cli.ts"),
		`const lists = await Bun.file(new URL("lists.json", import.meta.url)).json();
const host = process.env.MISE_ENV ?? "";
if (!Object.hasOwn(lists, host)) {
	console.error(\`Cannot resolve this host: \${host || "MISE_ENV is unset"}\`);
	process.exit(2);
}
const list = lists[host];
process.stdout.write(typeof list === "string" ? list : JSON.stringify(list));
`,
	);
	published([]);
});

afterEach(() => rmSync(home, {recursive: true, force: true}));

// Publish a list for each profile, or a raw string to stand in for malformed output.
function published(list: unknown, lists: Record<string, unknown> = {}) {
	const all = Object.fromEntries(profiles.map((profile) => [profile, list]));
	writeFileSync(join(hub, "packages/recipes/src/lists.json"), JSON.stringify({...all, ...lists}));
}

function git(cwd: string, ...args: string[]) {
	const result = Bun.spawnSync(["git", ...args], {cwd, env});
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

function checkout(name: string) {
	const path = join(home, name);
	mkdirSync(path, {recursive: true});
	git(path, "init", "-q");
	return path;
}

function generate(args: string[] = [], profile = "dev") {
	return Bun.spawnSync([join(root, "boot/update-botlake-routes.sh"), ...args], {
		cwd: root,
		env: {...env, MISE_ENV: profile},
	});
}

function success(args: string[] = [], profile = "dev") {
	const result = generate(args, profile);
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
	return result.stderr.toString();
}

function content(file: string) {
	return readFileSync(file, "utf8");
}

function lines(...paths: string[]) {
	return `${paths.sort().join("\n")}\n`;
}

test.each(profiles)("%s routes come from Hub's published list for that profile", (profile) => {
	const mine = checkout(`${profile} project`);
	const other = checkout("other host's project");
	published([{name: "other", path: other, remotes: {}}], {
		[profile]: [{name: "mine", path: mine, remotes: {}}],
	});
	success([], profile);
	expect(content(routes)).toBe(lines(mine));
});

test("the list and explicit extras produce only sorted physical roots; replacements persist", () => {
	const shared = checkout("shared");
	const second = checkout("second");
	const local = checkout("local $(not-a-command)");
	const alias = join(home, "shared alias");
	checkout("unmapped sibling");
	symlinkSync(shared, alias);
	published([{path: alias}, {path: join(home, "absent optional")}, {path: second}, {path: shared}]);

	expect(success()).toContain("absent optional");
	expect(content(routes)).toBe(lines(shared, second));
	expect(existsSync(extras)).toBe(false);

	success(["~/local $(not-a-command)", local]);
	expect(content(routes)).toBe(lines(shared, second, local));
	expect(content(extras)).toBe(lines(local));
	for (const file of [routes, extras]) expect(statSync(file).mode & 0o777).toBe(0o600);

	published([{path: shared}]);
	success();
	expect(content(routes)).toBe(lines(shared, local));
	expect(content(extras)).toBe(lines(local));

	const previousRoutes = openSync(routes, "r");
	const previousExtras = openSync(extras, "r");
	try {
		success([second]);
		expect(content(routes)).toBe(lines(shared, second));
		expect(content(extras)).toBe(lines(second));
		expect(readFileSync(previousRoutes, "utf8")).toBe(lines(shared, local));
		expect(readFileSync(previousExtras, "utf8")).toBe(lines(local));
	} finally {
		closeSync(previousRoutes);
		closeSync(previousExtras);
	}
	expect(readdirSync(state)).toEqual(["hub-projects"]);
	expect(readdirSync(config)).toEqual(["hub-projects.extra"]);
	expect(existsSync(env.XDG_STATE_HOME as string)).toBe(false);
});

test("a failed list, invalid explicit roots and malformed lists leave both published files intact", () => {
	const main = checkout("main");
	const local = checkout("original extra");
	const linked = join(home, "linked");
	const subdir = join(main, "subdir");
	mkdirSync(subdir);
	git(
		main,
		"-c",
		"user.name=Fixture",
		"-c",
		"user.email=fixture@example.org",
		"commit",
		"-qm",
		"Fixture",
		"--allow-empty",
	);
	git(main, "worktree", "add", "-q", "--detach", linked);
	published([{path: main}]);
	success([local]);
	const unchanged = () => {
		expect(content(routes)).toBe(lines(main, local));
		expect(content(extras)).toBe(lines(local));
		expect(readdirSync(state)).toEqual(["hub-projects"]);
		expect(readdirSync(config)).toEqual(["hub-projects.extra"]);
	};

	const unresolved = generate([main], "");
	expect(unresolved.exitCode).not.toBe(0);
	expect(unresolved.stderr.toString()).toContain("Cannot resolve this host");
	expect(unresolved.stderr.toString()).toContain("routes unchanged");
	unchanged();

	for (const invalid of [join(home, "missing"), linked, subdir, "relative", "/bad\nline"]) {
		expect(generate([main, invalid]).exitCode).not.toBe(0);
		unchanged();
	}
	for (const invalid of [
		null,
		{path: main},
		[main],
		[{path: 1}],
		[{path: "/bad\u0000path"}],
		[{path: "/bad\nline"}],
		[{path: "relative"}],
		[{path: "~/home relative"}],
		"[] []",
		"not json",
	]) {
		published(invalid);
		expect(generate([main]).exitCode).not.toBe(0);
		unchanged();
	}

	published([]);
	writeFileSync(extras, `${local}\u0000\n`);
	expect(generate().exitCode).not.toBe(0);
	expect(content(routes)).toBe(lines(main, local));
	expect(content(extras)).toBe(`${local}\u0000\n`);
});

test("an empty list produces an empty allowlist under HOME, whatever the XDG variables", () => {
	delete env.XDG_CONFIG_HOME;
	success();
	expect(content(join(home, ".local/state/botlake/hub-projects"))).toBe("");
	expect(existsSync(join(home, ".config/botlake/hub-projects.extra"))).toBe(false);
	expect(existsSync(join(home, ".config/botlake/hub-projects"))).toBe(false);
});

test("does not replace symlink destinations or publish extras beside an unsafe route destination", () => {
	const local = checkout("extra");
	const target = join(home, "other config");
	mkdirSync(state, {recursive: true});
	mkdirSync(config, {recursive: true});
	writeFileSync(target, "unrelated\n");
	symlinkSync(target, routes);
	expect(generate([local]).exitCode).not.toBe(0);
	expect(readdirSync(state)).toEqual(["hub-projects"]);
	expect(readdirSync(config)).toEqual([]);
	expect(content(routes)).toBe("unrelated\n");

	rmSync(routes);
	symlinkSync(target, extras);
	expect(generate([local]).exitCode).not.toBe(0);
	expect(readdirSync(state)).toEqual([]);
	expect(readdirSync(config)).toEqual(["hub-projects.extra"]);
	expect(content(extras)).toBe("unrelated\n");
});
