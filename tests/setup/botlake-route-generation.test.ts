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
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
let home: string;
let hub: string;
let xdg: string;
let config: string;
let routes: string;
let extras: string;
let env: Record<string, string>;

beforeEach(() => {
	const scratch = join(root, ".wip");
	mkdirSync(scratch, {recursive: true});
	home = realpathSync(mkdtempSync(join(scratch, "route-generation-")));
	hub = join(home, "dev/projects/hub");
	xdg = join(home, "xdg config");
	config = join(xdg, "botlake");
	routes = join(config, "hub-projects");
	extras = join(config, "hub-projects.extra");
	const path = process.env.PATH;
	if (!path) throw new Error("PATH is required to locate Git and jq");
	env = {
		HOME: home,
		XDG_CONFIG_HOME: xdg,
		MISE_ENV: "dev",
		PATH: path,
		GIT_CONFIG_NOSYSTEM: "1",
	};
	mkdirSync(hub, {recursive: true});
	maps([], []);
});

afterEach(() => rmSync(home, {recursive: true, force: true}));

function maps(shared: unknown, nonwork: unknown) {
	writeFileSync(join(hub, "projects.json"), JSON.stringify(shared));
	writeFileSync(join(hub, "projects.nonwork.json"), JSON.stringify(nonwork));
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

function success(args: string[] = []) {
	const result = generate(args);
	if (result.exitCode !== 0) throw new Error(result.stderr.toString());
	return result.stderr.toString();
}

function content(file: string) {
	return readFileSync(file, "utf8");
}

function lines(...paths: string[]) {
	return `${paths.sort().join("\n")}\n`;
}

test("both maps and explicit extras produce only sorted physical roots; replacements persist", () => {
	const shared = checkout("shared");
	const nonwork = checkout("not work");
	const local = checkout("local $(not-a-command)");
	const excluded = checkout("dev excluded");
	const alias = join(home, "shared alias");
	checkout("unmapped sibling");
	symlinkSync(shared, alias);
	maps(
		[{path: "~/shared alias"}, {path: excluded, excludeHosts: ["dev"]}, {path: "~/absent optional"}],
		[{path: nonwork, excludeHosts: ["work"]}, {path: shared}],
	);

	expect(success()).toContain("absent optional");
	expect(content(routes)).toBe(lines(shared, nonwork));
	expect(existsSync(extras)).toBe(false);

	success(["~/local $(not-a-command)", local]);
	expect(content(routes)).toBe(lines(shared, nonwork, local));
	expect(content(extras)).toBe(lines(local));
	for (const file of [routes, extras]) expect(statSync(file).mode & 0o777).toBe(0o600);

	maps([{path: shared}], []);
	success();
	expect(content(routes)).toBe(lines(shared, local));
	expect(content(extras)).toBe(lines(local));

	const previousRoutes = openSync(routes, "r");
	const previousExtras = openSync(extras, "r");
	try {
		success([nonwork]);
		expect(content(routes)).toBe(lines(shared, nonwork));
		expect(content(extras)).toBe(lines(nonwork));
		expect(readFileSync(previousRoutes, "utf8")).toBe(lines(shared, local));
		expect(readFileSync(previousExtras, "utf8")).toBe(lines(local));
	} finally {
		closeSync(previousRoutes);
		closeSync(previousExtras);
	}
	expect(readdirSync(config).sort()).toEqual(["hub-projects", "hub-projects.extra"]);
});

test("invalid explicit roots and malformed maps leave both published files intact", () => {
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
	maps([{path: main}], []);
	success([local]);
	const unchanged = () => {
		expect(content(routes)).toBe(lines(main, local));
		expect(content(extras)).toBe(lines(local));
		expect(readdirSync(config).sort()).toEqual(["hub-projects", "hub-projects.extra"]);
	};

	for (const invalid of [join(home, "missing"), linked, subdir, "relative", "/bad\nline"]) {
		expect(generate([main, invalid]).exitCode).not.toBe(0);
		unchanged();
	}
	for (const invalid of [
		null,
		[{path: 1}],
		[{path: "/bad\u0000path"}],
		[{path: main, excludeHosts: "dev"}],
		[{path: "relative", excludeHosts: ["dev"]}],
	]) {
		maps([{path: main}], invalid);
		expect(generate([main]).exitCode).not.toBe(0);
		unchanged();
	}
	const nonworkMap = join(hub, "projects.nonwork.json");
	writeFileSync(nonworkMap, "[] []");
	expect(generate([main]).exitCode).not.toBe(0);
	unchanged();
	rmSync(nonworkMap);
	expect(generate([main]).exitCode).not.toBe(0);
	unchanged();

	maps([], []);
	writeFileSync(extras, `${local}\u0000\n`);
	expect(generate().exitCode).not.toBe(0);
	expect(content(routes)).toBe(lines(main, local));
	expect(content(extras)).toBe(`${local}\u0000\n`);
});

test("the dev guard leaves other profiles alone; empty dev inputs produce an empty allowlist", () => {
	for (const profile of ["personal", "work", ""]) {
		expect(generate([], profile).exitCode).not.toBe(0);
		expect(existsSync(xdg)).toBe(false);
	}
	delete env.XDG_CONFIG_HOME;
	success();
	expect(content(join(home, ".config/botlake/hub-projects"))).toBe("");
	expect(existsSync(join(home, ".config/botlake/hub-projects.extra"))).toBe(false);
});

test("does not replace symlink destinations or publish extras beside an unsafe route destination", () => {
	const local = checkout("extra");
	const target = join(home, "other config");
	mkdirSync(config, {recursive: true});
	writeFileSync(target, "unrelated\n");
	symlinkSync(target, routes);
	expect(generate([local]).exitCode).not.toBe(0);
	expect(readdirSync(config)).toEqual(["hub-projects"]);
	expect(content(routes)).toBe("unrelated\n");

	rmSync(routes);
	symlinkSync(target, extras);
	expect(generate([local]).exitCode).not.toBe(0);
	expect(readdirSync(config)).toEqual(["hub-projects.extra"]);
	expect(content(extras)).toBe("unrelated\n");
});
