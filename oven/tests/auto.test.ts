import {afterEach, beforeEach, expect, test} from "bun:test";
import {chmod, cp, mkdir, mkdtemp, readdir, realpath, rm, stat, symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {basename, dirname, join} from "node:path";

// `mise-reviewed auto` against a stub mise, a stub bl and temporary git repositories.

const reviewed = join(import.meta.dir, "../bin/mise-reviewed.ts");
let home: string;
let entry: string;
let watched: string;

const env = () => ({
	PATH: `${home}/bin:${dirname(process.execPath)}:/usr/bin:/bin`,
	HOME: home,
	CT_HOST: "test-host",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@example.invalid",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@example.invalid",
});

async function sh(cwd: string, script: string) {
	const child = Bun.spawn(["sh", "-c", script], {cwd, env: env(), stdout: "pipe", stderr: "pipe"});
	const [code, err] = await Promise.all([child.exited, child.stderr.text()]);
	if (code) throw new Error(`${script}: ${err}`);
}

const commit = (dir: string, name = "change") =>
	sh(dir, `echo ${name} >> file && git add file && git commit -qm ${name}`);

async function repo(name: string) {
	const dir = join(home, name);
	await mkdir(dir);
	await sh(dir, "git init -q -b main");
	await commit(dir, "initial");
	return dir;
}

async function stub(name: string, body: string) {
	const file = join(home, "bin", name);
	await Bun.write(file, `#!/usr/bin/env bun\n${body}`);
	await chmod(file, 0o755);
}

beforeEach(async () => {
	home = await realpath(await mkdtemp(join(tmpdir(), "oven-auto-")));
	entry = await repo("entry");
	watched = await repo("watched");
	// mise run: record its cwd and the variables it saw, print private output, exit as told.
	// With move-head present it commits to the entry mid-run, once.
	await stub(
		"mise",
		`import {appendFileSync, existsSync, rmSync} from 'node:fs';
const {HOME, SETUP_REVIEW_UNATTENDED, SETUP_REVIEW_LOCK_HELD} = process.env;
appendFileSync(HOME + '/runs', [process.cwd(), Bun.argv.slice(2).join(' '), SETUP_REVIEW_UNATTENDED, SETUP_REVIEW_LOCK_HELD].join(' | ') + '\\n');
console.log('private converge output');
console.error('private converge error');
if (existsSync(HOME + '/move-head')) {
  rmSync(HOME + '/move-head');
  Bun.spawnSync(['sh', '-c', 'echo moved >> file && git add file && git commit -qm moved']);
}
const status = Bun.file(HOME + '/mise-status');
process.exit((await status.exists()) ? Number(await status.text()) : 0);
`,
	);
	// bl: record arguments; fail while bl-fail exists.
	await stub(
		"bl",
		`import {appendFileSync, existsSync} from 'node:fs';
appendFileSync(process.env.HOME + '/bl-calls', JSON.stringify(Bun.argv.slice(2)) + '\\n');
process.exit(existsSync(process.env.HOME + '/bl-fail') ? 1 : 0);
`,
	);
	// Hub's reconcile: count ticks and fail, which must never fail one.
	await Bun.write(
		join(home, "dev/projects/hub/packages/scripts/src/reconcile.ts"),
		`import {appendFileSync} from 'node:fs';\nappendFileSync(process.env.HOME + '/reconciled', 'x');\nprocess.exit(3);\n`,
	);
	await register({entry, watch: [watched], report: "test-lake"});
});

afterEach(async () => {
	await rm(home, {recursive: true, force: true});
});

async function register(registration: object) {
	await Bun.write(join(home, ".config/setup-review/entry.json"), JSON.stringify(registration));
}

const lines = async (name: string) =>
	(
		await Bun.file(join(home, name))
			.text()
			.catch(() => "")
	)
		.split("\n")
		.filter(Boolean);
const runs = () => lines("runs");
const reports = async () => (await lines("bl-calls")).map((line) => JSON.parse(line) as string[]);
const reconciled = async () =>
	(
		await Bun.file(join(home, "reconciled"))
			.text()
			.catch(() => "")
	).length;
const setStatus = (code: number) => Bun.write(join(home, "mise-status"), String(code));
const logs = async () =>
	(await readdir(join(home, ".local/state/setup-review/auto"))).filter((name) => name.endsWith(".log"));

async function tick(script = reviewed) {
	// Run from elsewhere: auto acts on the registered entry, not the cwd.
	const child = Bun.spawn([process.execPath, script, "auto"], {
		cwd: home,
		env: env(),
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		timeout: 10000,
	});
	const [code, out, err] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
	return {code, output: out + err};
}

test("the registration file chooses the entry, its watched checkouts and the report workspace", async () => {
	const first = await tick();
	expect(first.code, first.output).toBe(0);
	expect(await runs()).toEqual([`${entry} | run | 1 | 1`]);
	expect(first.output).not.toContain("private converge");

	// Equal receipt: nothing runs.
	const second = await tick();
	expect(second.code, second.output).toBe(0);
	expect(await runs()).toHaveLength(1);

	// A watched checkout's HEAD moves.
	await commit(watched);
	expect((await tick()).code).toBe(0);
	expect(await runs()).toEqual([`${entry} | run | 1 | 1`, `${entry} | run | 1 | 1`]);

	// Reconcile ran on every tick, and its failure failed none.
	expect(await reconciled()).toBe(3);

	// The report workspace is the registered one.
	await setStatus(9);
	await commit(entry);
	await tick();
	await tick();
	expect((await reports())[0].slice(0, 2)).toEqual(["--workspace", "test-lake"]);
});

test("without a registration file the entry is the checkout holding the deployed script, and reports go to hub", async () => {
	// A Dots stand-in: a clean git checkout holding a copy of oven's script and its modules.
	const oven = join(import.meta.dir, "..");
	const dots = join(home, "dots");
	await mkdir(dots);
	await cp(join(oven, "bin"), join(dots, "oven/bin"), {recursive: true});
	await cp(join(oven, "shared"), join(dots, "oven/shared"), {recursive: true});
	await symlink(join(oven, "node_modules"), join(dots, "oven/node_modules"));
	await Bun.write(join(dots, ".gitignore"), "node_modules\n");
	await sh(dots, "git init -q -b main && git add -A && git commit -qm initial");
	// Reached through a link, as the deployed command is.
	await symlink(join(dots, "oven/bin/mise-reviewed.ts"), join(home, "bin/mise-reviewed"));
	await rm(join(home, ".config/setup-review/entry.json"));

	const first = await tick(join(home, "bin/mise-reviewed"));
	expect(first.code, first.output).toBe(0);
	expect(await runs()).toEqual([`${dots} | run | 1 | 1`]);

	await setStatus(9);
	await commit(dots);
	await tick(join(home, "bin/mise-reviewed"));
	await tick(join(home, "bin/mise-reviewed"));
	const [report] = await reports();
	expect(report.slice(0, 2)).toEqual(["--workspace", "hub"]);
	expect(report.join(" ")).toContain(dots);
});

test("a moved entry HEAD runs again; a HEAD that moved mid-run runs once more, then rests", async () => {
	await tick();
	await commit(entry);
	await tick();
	expect(await runs()).toHaveLength(2);

	await commit(entry);
	await Bun.write(join(home, "move-head"), "");
	await tick(); // Converges, but the receipt holds the HEAD read before the run.
	expect(await runs()).toHaveLength(3);
	await tick(); // Sees the mid-run commit.
	expect(await runs()).toHaveLength(4);
	await tick();
	expect(await runs()).toHaveLength(4);
});

test("a dirty or off-branch main checkout is skipped, and the skip is not a failure", async () => {
	await Bun.write(join(entry, "untracked"), "");
	const dirty = await tick();
	expect(dirty.code, dirty.output).toBe(0);
	expect(dirty.output).toContain("dirty");
	await rm(join(entry, "untracked"));

	await sh(entry, "git checkout -qb topic");
	const offBranch = await tick();
	expect(offBranch.code, offBranch.output).toBe(0);
	expect(offBranch.output).toContain("not on main");
	expect(await runs()).toEqual([]);

	// A linked worktree as entry is judged by its main checkout.
	await sh(entry, "git checkout -q main && git worktree add -q ../linked -b linked");
	await register({entry: join(home, "linked")});
	await Bun.write(join(entry, "untracked"), "");
	expect((await tick()).output).toContain(`${entry} is dirty`);
	await rm(join(entry, "untracked"));
	await tick();
	expect(await runs()).toEqual([`${join(home, "linked")} | run | 1 | 1`]);
});

test("two consecutive failures report once, with only the status and the log path; success clears the count", async () => {
	await setStatus(9);
	const first = await tick();
	expect(first.code).toBe(9);
	expect(await reports()).toEqual([]);

	await tick();
	const [report] = await reports();
	expect(await reports()).toHaveLength(1);
	const [title] = report.slice(4, 5);
	expect(report.slice(0, 4)).toEqual(["--workspace", "test-lake", "work", "create"]);
	expect(title).toContain("test-host");
	expect(title).toContain(entry);
	const flag = (name: string) => report[report.indexOf(name) + 1];
	expect(flag("--purpose")).toBe("implementation");
	expect(flag("--origin")).toBe("unplanned");
	expect(flag("--repo")).toBe(basename(entry));
	const description = flag("--description");
	expect(description).toMatch(/^Exit status: 9\nLog: \/\S+\.log$/);
	expect(report.join(" ")).not.toContain("private converge");
	// The log keeps the output, privately.
	const log = description.split("Log: ")[1];
	expect(await Bun.file(log).text()).toContain("private converge output");
	expect((await stat(log)).mode & 0o777).toBe(0o600);
	expect((await stat(dirname(log))).mode & 0o777).toBe(0o700);

	// Still failing: no second report.
	await tick();
	expect(await reports()).toHaveLength(1);
	expect(await logs()).toHaveLength(3);

	// Success clears the count: one failure after it does not report; two do.
	await setStatus(0);
	expect((await tick()).code).toBe(0);
	await setStatus(9);
	await commit(entry);
	await tick();
	expect(await reports()).toHaveLength(1);
	await tick();
	expect(await reports()).toHaveLength(2);
});

test("a report the workspace refuses stays pending and is retried on later ticks, even skipped ones", async () => {
	await setStatus(9);
	await Bun.write(join(home, "bl-fail"), "");
	await tick();
	await tick();
	expect(await reports()).toHaveLength(1);

	// Skipped (dirty), yet the pending report is retried.
	await Bun.write(join(entry, "untracked"), "");
	await tick();
	expect(await reports()).toHaveLength(2);
	await rm(join(home, "bl-fail"));
	await tick();
	expect(await reports()).toHaveLength(3);
	// Delivered: never again.
	await tick();
	expect(await reports()).toHaveLength(3);
	const [first, , delivered] = await reports();
	expect(delivered).toEqual(first);
	expect(await runs()).toHaveLength(2);
});

test("busy and the supervisor gate are neither failures nor receipts", async () => {
	// The gate's status from the converge.
	await setStatus(76);
	for (let i = 0; i < 3; i++) {
		const refused = await tick();
		expect(refused.code, refused.output).toBe(0);
		expect(refused.output).toContain("supervisor gate");
	}
	expect(await runs()).toHaveLength(3);
	expect(await reports()).toEqual([]);

	// Another converge holds the lock: nothing runs, reconcile still does.
	await setStatus(0);
	const holder = Bun.spawn(
		[
			process.execPath,
			reviewed,
			"lock",
			"--",
			"sh",
			"-c",
			"touch held; while [ ! -e release ]; do sleep 0.02; done",
		],
		{cwd: home, env: env(), stdio: ["ignore", "ignore", "ignore"]},
	);
	while (!(await Bun.file(join(home, "held")).exists())) await Bun.sleep(20);
	const before = await reconciled();
	try {
		const busy = await tick();
		expect(busy.code, busy.output).toBe(0);
		expect(busy.output).toContain(`pid ${holder.pid}`);
	} finally {
		await Bun.write(join(home, "release"), "");
		await holder.exited;
	}
	expect(await runs()).toHaveLength(3);
	expect(await reconciled()).toBe(before + 1);

	// Free again: the refused inputs still converge.
	await tick();
	expect(await runs()).toHaveLength(4);
});

test("the registered repo is the report's repository key; without one, the entry directory's name", async () => {
	await setStatus(9);
	await tick();
	await tick();
	const flag = (report: string[], name: string) => report[report.indexOf(name) + 1];
	expect(flag((await reports())[0], "--repo")).toBe(basename(entry));

	// A success ends the streak; the next one reports under the registered key.
	await setStatus(0);
	await tick();
	await register({entry, watch: [watched], report: "test-lake", repo: "renamed-key"});
	await setStatus(9);
	await commit(entry);
	await tick();
	await tick();
	expect((await reports()).map((report) => flag(report, "--repo"))).toEqual([basename(entry), "renamed-key"]);
});

test("the inhibit file skips the tick with its first line as the reason, without reconciling; removing it resumes", async () => {
	const inhibit = join(home, ".local/state/setup-review/inhibit");
	await Bun.write(inhibit, "renaming the entry\nsecond line\n");
	await setStatus(9);
	for (let i = 0; i < 2; i++) {
		const skipped = await tick();
		expect(skipped.code, skipped.output).toBe(0);
		expect(skipped.output.trim().split("\n")).toEqual([`Inhibited by ${inhibit}: renaming the entry`]);
	}
	expect(await runs()).toEqual([]);
	expect(await reconciled()).toBe(0);
	expect(await reports()).toEqual([]);

	await rm(inhibit);
	await setStatus(0);
	const resumed = await tick();
	expect(resumed.code, resumed.output).toBe(0);
	expect(await runs()).toEqual([`${entry} | run | 1 | 1`]);
	expect(await reconciled()).toBe(1);
});

test("the registration is read only once the lock is taken, not while another process replaces it", async () => {
	// The holder replaces the registration under the lock: half-written while it holds it, whole
	// just before it lets go.
	await Bun.write(
		join(home, "replace.sh"),
		`printf '{"entry":' > .config/setup-review/entry.json; touch held
while [ ! -e release ]; do sleep 0.02; done
printf '{"entry": "%s"}' "$NEXT" > .config/setup-review/entry.json
`,
	);
	const holder = Bun.spawn([process.execPath, reviewed, "lock", "--", "sh", "replace.sh"], {
		cwd: home,
		env: {...env(), NEXT: watched},
		stdio: ["ignore", "ignore", "ignore"],
	});
	while (!(await Bun.file(join(home, "held")).exists())) await Bun.sleep(20);
	try {
		const busy = await tick();
		expect(busy.code, busy.output).toBe(0);
		expect(busy.output).toContain(`pid ${holder.pid}`);
		expect(busy.output).not.toContain("entry.json");
	} finally {
		await Bun.write(join(home, "release"), "");
		await holder.exited;
	}
	expect(await runs()).toEqual([]);

	const next = await tick();
	expect(next.code, next.output).toBe(0);
	expect(await runs()).toEqual([`${watched} | run | 1 | 1`]);
});

test("a malformed registration fails the tick and still reconciles", async () => {
	await register({entry: 3});
	const {code, output} = await tick();
	expect(code).toBe(1);
	expect(output).toContain("entry.json");
	expect(await runs()).toEqual([]);
	expect(await reconciled()).toBe(1);

	await register({entry, repo: 3});
	expect((await tick()).code).toBe(1);
	expect(await runs()).toEqual([]);
});

test("without Hub's reconcile command a tick still succeeds", async () => {
	await rm(join(home, "dev"), {recursive: true});
	const {code, output} = await tick();
	expect(code, output).toBe(0);
	expect(await runs()).toHaveLength(1);
});
