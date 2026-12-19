#!/usr/bin/env bun
// :module: Deny an agent tool call that a policy file forbids for the current account

import {readFileSync} from "node:fs";
import {homedir} from "node:os";
import {parseArgs} from "node:util";
import {evaluate, parseEvent, parsePolicy} from "../shared/account-guard";

const HELP = `account-guard - Deny an agent tool call that a policy file forbids for the current account

Usage:
  account-guard --policy FILE < EVENT

Reads one PreToolUse event {cwd, tool_name, tool_input} as JSON on stdin. Exits 0 to allow;
exits 2 to deny, with the reason and the policy's message on stderr.

Policy file, one JSON object, every key optional ("~" and "$HOME" are expanded):
  denyTouch  Roots no location in the tool input may name, and the session's cwd may not be in.
  denyEdit   Roots that Edit, Write, NotebookEdit, edit, write and patch headers may not change,
             judged by the target's physical path (or its nearest existing parent's).
  allow      Subtrees exempt from both rules, per target.
  message    Text printed after the reason on a denial.

ACCOUNT_GUARD_ALLOW, when set, is one more allowed subtree. A missing or malformed policy, or an
event that is not one JSON object, denies. Writes made through a shell command are not seen.

Options:
  --policy FILE  Policy file to enforce
  -h, --help     Show help
`;

const deny = (reason: string): number => {
	process.stderr.write(`${reason}\n`);
	return 2;
};

const main = async (argv: string[], readStdin: () => Promise<string>): Promise<number> => {
	let values: {policy?: string; help?: boolean};
	try {
		({values} = parseArgs({
			args: argv,
			options: {policy: {type: "string"}, help: {type: "boolean", short: "h"}},
		}));
	} catch (error) {
		return deny(`account-guard: ${error instanceof Error ? error.message : String(error)}`);
	}
	if (values.help) {
		console.log(HELP);
		return 0;
	}
	if (!values.policy) return deny("account-guard: no --policy given, so every call is denied.");

	let policyText: string;
	try {
		policyText = readFileSync(values.policy, "utf8");
	} catch {
		return deny(`account-guard: cannot read the policy ${values.policy}, so every call is denied.`);
	}
	const home = homedir();
	const policy = parsePolicy(policyText, {home, extraAllow: process.env.ACCOUNT_GUARD_ALLOW});
	if (!policy.ok) return deny(`account-guard: ${policy.error} (${values.policy}), so every call is denied.`);
	const event = parseEvent(await readStdin(), process.cwd());
	if (!event.ok) return deny(`account-guard: ${event.error}, so the call is denied.`);

	const reason = evaluate(policy.value, event.value, home);
	return reason === undefined ? 0 : deny(reason);
};

if (import.meta.main) process.exit(await main(Bun.argv.slice(2), () => Bun.stdin.text()));
