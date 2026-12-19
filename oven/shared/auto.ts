// :module: One unattended converge tick for the host's registered entry point, under the setup lock.
// Runs from a timer before anything is installed for a new commit: import only what review.ts does.
import {closeSync, existsSync, openSync} from "node:fs";
import {readdir, readFile, rename, rm, writeFile} from "node:fs/promises";
import {homedir, hostname} from "node:os";
import {basename, dirname, join, resolve} from "node:path";
import {BUSY, digest, SUPERVISOR, stateDir, withLock} from "./review";

/** `~/.config/setup-review/entry.json`; every field is optional. */
export interface Registration {
	/** The checkout to converge from. Default: the Dots checkout. */
	entry: string;
	/** Checkouts whose HEAD also triggers a converge. */
	watch: string[];
	/** The Botlake workspace that receives failure reports. */
	report: string;
	/** The repository key of failure reports. Default: the entry directory's name. */
	repo: string;
}

/** HEAD of the entry, then of each watched checkout, in registration order; null when unreadable. */
type Revisions = [dir: string, head: string | null][];

interface Report {
	workspace: string;
	repo: string;
	title: string;
	description: string;
}

/** Per entry. Written whole, by rename, so a crash leaves the previous state. */
interface State {
	/** The revisions read before the last successful run. */
	receipt: Revisions | null;
	/** Consecutive failed runs. */
	failures: number;
	/** This failure streak has been reported (or is pending). */
	reported: boolean;
	/** A report the workspace has not accepted yet. */
	pending: Report | null;
}

const home = () => process.env.HOME || homedir();
const expand = (path: string) => resolve(path.replace(/^~(?=$|\/)/, home()));

export async function readRegistration(defaultEntry: string): Promise<Registration> {
	const config = process.env.XDG_CONFIG_HOME || join(home(), ".config");
	const file = join(config, "setup-review", "entry.json");
	const text = await readFile(file, "utf8").catch((error) => {
		if (error.code === "ENOENT") return "{}";
		throw error;
	});
	const raw = JSON.parse(text) as Record<string, unknown>;
	const {entry = defaultEntry, watch = [], report = "hub", repo} = raw ?? {};
	if (
		typeof entry !== "string" ||
		typeof report !== "string" ||
		(repo !== undefined && typeof repo !== "string") ||
		!Array.isArray(watch) ||
		!watch.every((dir) => typeof dir === "string")
	)
		throw new Error(`${file}: expected {"entry": DIR, "watch": [DIR...], "report": WORKSPACE, "repo": KEY}`);
	return {entry: expand(entry), watch: watch.map(expand), report, repo: repo ?? basename(expand(entry))};
}

/**
 * The first line of the maintenance inhibit file, when it exists. While it does, `auto` neither
 * converges nor reconciles; an operator holds it across work a tick must not see half done.
 */
async function inhibition() {
	const state = process.env.XDG_STATE_HOME || join(home(), ".local/state");
	const file = join(state, "setup-review", "inhibit");
	const text = await readFile(file, "utf8").catch((error) => {
		if (error.code === "ENOENT") return undefined;
		throw error;
	});
	if (text === undefined) return undefined;
	return {file, reason: text.split("\n", 1)[0].trim() || "no reason given"};
}

async function git(dir: string, args: string[]) {
	const child = Bun.spawn(["git", "-C", dir, ...args], {stdin: "ignore", stdout: "pipe", stderr: "pipe"});
	const [status, out] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
	return {status, out: out.trim()};
}

async function gitOut(dir: string, args: string[]) {
	const {status, out} = await git(dir, args);
	if (status) throw new Error(`git -C ${dir} ${args.join(" ")} failed (${status})`);
	return out;
}

/** The main checkout of the repository holding `entry`. */
async function mainCheckout(entry: string) {
	const common = await gitOut(entry, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	return basename(common) === ".git" ? dirname(common) : common;
}

/** Why the main checkout must not be converged from now, if it must not. */
async function skipReason(main: string) {
	const remote = await git(main, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
	const branch = remote.status ? "main" : remote.out.replace(/^origin\//, "");
	const current = await git(main, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	if (current.status || current.out !== branch) return `not on ${branch}`;
	if (await gitOut(main, ["status", "--porcelain"])) return "dirty";
}

async function readRevisions(dirs: string[]): Promise<Revisions> {
	return Promise.all(
		dirs.map(async (dir) => {
			const {status, out} = await git(dir, ["rev-parse", "--verify", "HEAD"]);
			return [dir, status ? null : out] as [string, string | null];
		}),
	);
}

const fresh = (): State => ({receipt: null, failures: 0, reported: false, pending: null});

async function loadState(file: string): Promise<State> {
	const text = await readFile(file, "utf8").catch(() => undefined);
	if (!text) return fresh();
	try {
		return {...fresh(), ...JSON.parse(text)};
	} catch {
		return fresh();
	}
}

async function saveState(file: string, state: State) {
	const temp = `${file}.${process.pid}.tmp`;
	await writeFile(temp, `${JSON.stringify(state, null, "\t")}\n`, {mode: 0o600});
	await rename(temp, file);
}

const KEPT_LOGS = 50;

/** Keep the newest logs of this entry. */
async function pruneLogs(dir: string, key: string) {
	const logs = (await readdir(dir))
		.filter((name) => name.startsWith(`${key}-`) && name.endsWith(".log"))
		.sort();
	await Promise.all(logs.slice(0, -KEPT_LOGS).map((name) => rm(join(dir, name), {force: true})));
}

/** `SETUP_REVIEW_UNATTENDED=1 mise run` in the entry, both streams to a private log. */
async function converge(entry: string, log: string) {
	const fd = openSync(log, "wx", 0o600);
	try {
		const child = Bun.spawn(["mise", "run"], {
			cwd: entry,
			env: {...process.env, SETUP_REVIEW_UNATTENDED: "1"},
			stdin: "ignore",
			stdout: fd,
			stderr: fd,
		});
		return (await child.exited) ?? 1;
	} finally {
		closeSync(fd);
	}
}

/** Create the report task; true once the workspace has it. */
async function deliver({workspace, repo, title, description}: Report) {
	const cmd = ["bl", "--workspace", workspace, "work", "create", title];
	const flags = ["--purpose", "implementation", "--origin", "unplanned", "--repo", repo];
	try {
		const child = Bun.spawn([...cmd, ...flags, "--description", description], {
			stdin: "ignore",
			stdout: "ignore",
			stderr: "inherit",
		});
		return (await child.exited) === 0;
	} catch {
		return false;
	}
}

/** Hub's reload step, if this host's Hub checkout has it. Its failure never fails the tick. */
async function reconcile() {
	const script = join(home(), "dev/projects/hub/packages/scripts/src/reconcile.ts");
	if (!existsSync(script)) return;
	try {
		const status = await Bun.spawn([process.execPath, "--no-install", script], {
			stdin: "ignore",
			stdout: "inherit",
			stderr: "inherit",
		}).exited;
		if (status) console.error(`Hub reconcile exited ${status}; ignored.`);
	} catch (error) {
		console.error(`Hub reconcile could not start: ${error}; ignored.`);
	}
}

/** The tick, holding the lock: converge if the inputs moved, then deliver any pending report. */
async function tick({entry, watch, report, repo}: Registration) {
	const dir = await stateDir("auto");
	const key = `${basename(entry)}-${digest(entry).slice(0, 8)}`;
	const file = join(dir, `${key}.json`);
	const state = await loadState(file);
	let status = 0;
	let log: string | undefined;
	try {
		const main = await mainCheckout(entry);
		const skip = await skipReason(main);
		if (skip) {
			console.log(`Skipped ${entry}: ${main} is ${skip}.`);
		} else {
			const revisions = await readRevisions([entry, ...watch]);
			if (JSON.stringify(revisions) !== JSON.stringify(state.receipt)) {
				const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(".", "");
				log = join(dir, `${key}-${stamp}.log`);
				status = await converge(entry, log);
				await pruneLogs(dir, key);
				if (status === 0) {
					Object.assign(state, {receipt: revisions, failures: 0, reported: false});
					console.log(`Converged ${entry}; log: ${log}`);
				}
			}
		}
	} catch (error) {
		status = 1;
		console.error(`Cannot converge ${entry}: ${error instanceof Error ? error.message : error}`);
	}
	if (status === BUSY || status === SUPERVISOR) {
		console.log(`Not converged (${status === BUSY ? "setup lock busy" : "supervisor gate"}); log: ${log}`);
		status = 0;
	} else if (status) {
		state.failures += 1;
		console.error(`Converging ${entry} failed (${status}); log: ${log ?? "none"}`);
		if (state.failures >= 2 && !state.reported) {
			const host = process.env.CT_HOST || hostname();
			state.reported = true;
			state.pending = {
				workspace: report,
				repo,
				title: `setup-auto on ${host}: converging ${entry} failed ${state.failures} times in a row`,
				description: `Exit status: ${status}\nLog: ${log ?? "none (failed before mise ran)"}`,
			};
		}
	}
	await saveState(file, state);
	if (state.pending && (await deliver(state.pending))) {
		state.pending = null;
		await saveState(file, state);
	}
	return status;
}

/**
 * `mise-reviewed auto`. Busy and the supervisor gate are not failures. Hub's reconcile runs on
 * every tick, whether or not a converge ran or the lock was free, unless the tick is inhibited.
 * The registration is read only once the lock is held, so a tick never acts on one being replaced.
 */
export async function auto(defaultEntry: string) {
	// Checked before the lock, so an inhibited tick does not reconcile even when busy, and again
	// under it, so an inhibit written between the two checks still holds.
	let inhibited = await inhibition();
	let status = 0;
	try {
		if (!inhibited) {
			status = await withLock("mise-reviewed auto", async () => {
				inhibited = await inhibition();
				return inhibited ? 0 : tick(await readRegistration(defaultEntry));
			});
			if (status === BUSY) status = 0;
		}
	} finally {
		if (inhibited) console.log(`Inhibited by ${inhibited.file}: ${inhibited.reason}`);
		else await reconcile();
	}
	return status;
}
