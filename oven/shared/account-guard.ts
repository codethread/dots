// :module: Decide whether one agent tool call may proceed under an account-guard policy

import {lstatSync, readlinkSync, realpathSync} from "node:fs";
import {dirname, isAbsolute, join, resolve, sep} from "node:path";

/** A directory tree named by a policy, with each spelling of it that a path may resolve to. */
interface Root {
	readonly shown: string;
	readonly forms: readonly string[];
}

export interface Policy {
	readonly denyTouch: readonly Root[];
	readonly denyEdit: readonly Root[];
	readonly allow: readonly Root[];
	readonly message: string | undefined;
}

export interface GuardEvent {
	readonly cwd: string;
	readonly toolName: string | undefined;
	readonly toolInput: unknown;
}

export type Parsed<T> = {readonly ok: true; readonly value: T} | {readonly ok: false; readonly error: string};

const POLICY_LISTS = ["denyTouch", "denyEdit", "allow"] as const;
const POLICY_KEYS = new Set<string>([...POLICY_LISTS, "message"]);

// Values under these keys name a location or run a command. File contents
// (content, old_string, edits) are not scanned, so editing text that mentions a denied root stays allowed.
const LOCATION_KEYS = new Set([
	"command",
	"cwd",
	"file_path",
	"glob",
	"notebook_path",
	"path",
	"pattern",
	"workdir",
]);
// The tools that write a file named in their input: Claude's names and Pi's lower-case ones.
const EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit", "edit", "write"]);
const EDIT_TARGET_KEYS = ["file_path", "notebook_path", "path"] as const;
const TOKEN_SEPARATOR = /[\s"'`;|&()<>,:=]+/u;
const HOME_PREFIX = /^@?(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u;
const PATCH_START = "*** Begin Patch";
const PATCH_HEADER = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/u;
const SYMLINK_HOPS = 32;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const parseJsonObject = (text: string, what: string): Parsed<Record<string, unknown>> => {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return {ok: false, error: `${what} is not valid JSON`};
	}
	return isRecord(value) ? {ok: true, value} : {ok: false, error: `${what} is not one JSON object`};
};

// Pi accepts `@path`; Hub's matcher strips it before a home prefix, and here before an absolute path too.
const expandHome = (path: string, home: string): string =>
	path.replace(HOME_PREFIX, home).replace(/^@(?=\/)/u, "");

/** Where a path actually lands: symlinks resolved, or those of its nearest existing parent for a new file. */
export const physicalPath = (path: string, hops = 0): string => {
	try {
		return realpathSync(path);
	} catch {
		// Missing, or a dangling link: a write through a dangling link creates its target.
	}
	try {
		if (hops < SYMLINK_HOPS && lstatSync(path).isSymbolicLink())
			return physicalPath(resolve(dirname(path), readlinkSync(path)), hops + 1);
	} catch {
		// Missing: fall through to the parent.
	}
	const parent = dirname(path);
	return parent === path ? path : join(physicalPath(parent, hops), path.slice(parent.length));
};

const toRoot = (shown: string, home: string): Parsed<Root> => {
	const expanded = expandHome(shown, home);
	if (!isAbsolute(expanded)) return {ok: false, error: `"${shown}" is not an absolute path`};
	const logical = resolve(expanded);
	return {ok: true, value: {shown, forms: [...new Set([logical, physicalPath(logical)])]}};
};

const toRoots = (value: unknown, key: string, home: string): Parsed<Root[]> => {
	if (value === undefined) return {ok: true, value: []};
	if (!Array.isArray(value) || !value.every((item) => typeof item === "string"))
		return {ok: false, error: `"${key}" must be a list of paths`};
	const roots: Root[] = [];
	for (const item of value) {
		const root = toRoot(item, home);
		if (!root.ok) return {ok: false, error: `"${key}": ${root.error}`};
		roots.push(root.value);
	}
	return {ok: true, value: roots};
};

/**
 * Parses a policy file's text. `extraAllow` is one more allowed subtree (ACCOUNT_GUARD_ALLOW).
 * Anything other than one JSON object with the known keys is an error, so a typo cannot disable a rule.
 */
export const parsePolicy = (
	text: string,
	env: {readonly home: string; readonly extraAllow?: string | undefined},
): Parsed<Policy> => {
	const object = parseJsonObject(text, "the policy");
	if (!object.ok) return object;
	const unknown = Object.keys(object.value).filter((key) => !POLICY_KEYS.has(key));
	if (unknown.length) return {ok: false, error: `the policy has unknown keys: ${unknown.join(", ")}`};
	const {message} = object.value;
	if (message !== undefined && typeof message !== "string")
		return {ok: false, error: `"message" must be a string`};
	const lists: Record<(typeof POLICY_LISTS)[number], Root[]> = {denyTouch: [], denyEdit: [], allow: []};
	for (const key of POLICY_LISTS) {
		const roots = toRoots(object.value[key], key, env.home);
		if (!roots.ok) return {ok: false, error: `the policy's ${roots.error}`};
		lists[key] = roots.value;
	}
	if (env.extraAllow) {
		const root = toRoot(env.extraAllow, env.home);
		if (!root.ok) return {ok: false, error: `ACCOUNT_GUARD_ALLOW: ${root.error}`};
		lists.allow.push(root.value);
	}
	return {ok: true, value: {...lists, message: message || undefined}};
};

/** Parses a PreToolUse event `{cwd, tool_name, tool_input}`; a missing cwd falls back to `fallbackCwd`. */
export const parseEvent = (text: string, fallbackCwd: string): Parsed<GuardEvent> => {
	const object = parseJsonObject(text, "the event");
	if (!object.ok) return object;
	const {cwd, tool_name: toolName, tool_input: toolInput} = object.value;
	if (cwd !== undefined && typeof cwd !== "string")
		return {ok: false, error: `the event's "cwd" is not a string`};
	if (toolName !== undefined && typeof toolName !== "string")
		return {ok: false, error: `the event's "tool_name" is not a string`};
	return {ok: true, value: {cwd: resolve(fallbackCwd, cwd ?? fallbackCwd), toolName, toolInput}};
};

const within = (path: string, root: Root): boolean =>
	root.forms.some((form) => path === form || path.startsWith(form.endsWith(sep) ? form : form + sep));

/** The denied root a path falls under, unless an allowed subtree also contains it. */
const deniedRoot = (
	paths: readonly string[],
	deny: readonly Root[],
	allow: readonly Root[],
): Root | undefined => {
	for (const path of paths) {
		if (allow.some((root) => within(path, root))) continue;
		const root = deny.find((candidate) => within(path, candidate));
		if (root) return root;
	}
	return undefined;
};

const locationStrings = (value: unknown, key?: string): string[] => {
	if (typeof value === "string") return key !== undefined && LOCATION_KEYS.has(key) ? [value] : [];
	if (Array.isArray(value)) return value.flatMap((item) => locationStrings(item, key));
	if (isRecord(value))
		return Object.entries(value).flatMap(([childKey, child]) => locationStrings(child, childKey));
	return [];
};

// Codex sends apply_patch bodies as `command`; only the file headers name locations.
const patchTargets = (text: string): string[] =>
	text.startsWith(PATCH_START)
		? text.split("\n").flatMap((line) => {
				const target = PATCH_HEADER.exec(line)?.[1];
				return target === undefined ? [] : [target];
			})
		: [];

const editTargets = (event: GuardEvent): string[] => {
	const input = isRecord(event.toolInput) ? event.toolInput : {};
	const named =
		event.toolName !== undefined && EDIT_TOOLS.has(event.toolName)
			? EDIT_TARGET_KEYS.flatMap((key) => {
					const value = input[key];
					return typeof value === "string" ? [value] : [];
				})
			: [];
	return [...named, ...locationStrings(event.toolInput).flatMap(patchTargets)];
};

const message = (reason: string, policy: Policy): string =>
	policy.message ? `${reason}\n${policy.message}` : reason;

/** Returns why the call must be denied, or undefined when the policy allows it. */
export const evaluate = (policy: Policy, event: GuardEvent, home: string): string | undefined => {
	const tool = event.toolName ?? "the tool call";
	const locate = (token: string): string => resolve(event.cwd, expandHome(token, home));

	const cwdRoot = deniedRoot([event.cwd], policy.denyTouch, policy.allow);
	if (cwdRoot) return message(`Blocked: the session's directory is under ${cwdRoot.shown}.`, policy);

	for (const text of locationStrings(event.toolInput)) {
		const scanned = text.startsWith(PATCH_START) ? patchTargets(text) : [text];
		for (const token of scanned.flatMap((line) => line.split(TOKEN_SEPARATOR))) {
			if (!token) continue;
			const root = deniedRoot([locate(token)], policy.denyTouch, policy.allow);
			if (root) return message(`Blocked: ${tool} names a location under ${root.shown}.`, policy);
		}
	}

	for (const target of editTargets(event)) {
		const logical = locate(target);
		const root = deniedRoot([logical, physicalPath(logical)], policy.denyEdit, policy.allow);
		if (root) return message(`Blocked: ${tool} edits a file under ${root.shown}.`, policy);
	}
	return undefined;
};
