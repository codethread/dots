import {afterAll, beforeAll, expect, test} from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

// Every shell sources config/env/base.sh; it resolves the host once and publishes the identity.
const root = fileURLToPath(new URL("../../", import.meta.url));
const shells = ["/bin/sh", "/bin/bash", "/bin/zsh"];
const probed = ["CT_USER", "CT_HOST", "CT_SLICE", "MISE_ENV", "IS_WORK", "CLAUDE_CONFIG_DIR"] as const;
let home: string;

beforeAll(() => {
	const scratch = join(root, ".wip");
	mkdirSync(scratch, {recursive: true});
	home = realpathSync(mkdtempSync(join(scratch, "shell-identity-")));
});

afterAll(() => rmSync(home, {recursive: true, force: true}));

type Identity = {
	CT_USER: string;
	CT_HOST: string;
	CT_SLICE: string;
	MISE_ENV: string;
	IS_WORK: string;
	CLAUDE_CONFIG_DIR: string;
	stderr: string[];
};

function pair([name, value]: [string, string]) {
	return `${name}=${value}`;
}

function identity(shell: string, given: Record<string, string>): Identity {
	const print = probed.map((name) => `"\${${name}-<unset>}"`).join(" ");
	const script = `. "$1/config/env/base.sh" || exit 9; exec /bin/sh -c 'printf "%s\\n" ${print}'`;
	const result = Bun.spawnSync(
		[
			"/usr/bin/env",
			"-i",
			...Object.entries({HOME: home, PATH: "/usr/bin:/bin", ...given}).map(pair),
			shell,
			"-c",
			script,
			"identity-probe",
			root,
		],
		{cwd: home},
	);
	if (result.exitCode !== 0) throw new Error(`${shell}: ${result.stderr.toString()}`);
	const values = result.stdout.toString().trimEnd().split("\n");
	return {
		...(Object.fromEntries(probed.map((name, index) => [name, values[index]])) as Omit<Identity, "stderr">),
		CLAUDE_CONFIG_DIR: values[5] === "<unset>" ? "<unset>" : values[5].replace(home, "~"),
		stderr: result.stderr.toString().trimEnd().split("\n").filter(Boolean),
	};
}

const personalClaude = "~/.config/claude";
const dev = {CT_USER: "home", CT_HOST: "dev", CT_SLICE: "full", MISE_ENV: "dev", IS_WORK: "false"};
const laptop = {CT_USER: "home", CT_HOST: "laptop", CT_SLICE: "thin", MISE_ENV: "personal", IS_WORK: "false"};
const workMac = {CT_USER: "work", CT_HOST: "work-mac", CT_SLICE: "thin", MISE_ENV: "work", IS_WORK: "true"};

// [case, given, expected]. Expected values other than CT_HOST and CT_SLICE are what main exported,
// except where a comment names the intended change.
const cases: [string, Record<string, string>, Identity][] = [
	["the dev account", {USER: "adam"}, {...dev, CLAUDE_CONFIG_DIR: personalClaude, stderr: []}],
	["the laptop account", {USER: "codethread"}, {...laptop, CLAUDE_CONFIG_DIR: personalClaude, stderr: []}],
	["the work account", {USER: "adamhall"}, {...workMac, CLAUDE_CONFIG_DIR: "<unset>", stderr: []}],
	["the dotted work account", {USER: "adam.hall"}, {...workMac, CLAUDE_CONFIG_DIR: "<unset>", stderr: []}],
	// An explicit MISE_ENV selects the host; the work realm stays the account's.
	[
		"MISE_ENV=personal on the dev account",
		{USER: "adam", MISE_ENV: "personal"},
		{...laptop, CLAUDE_CONFIG_DIR: personalClaude, stderr: []},
	],
	[
		"MISE_ENV=dev on the laptop account",
		{USER: "codethread", MISE_ENV: "dev"},
		{...dev, CLAUDE_CONFIG_DIR: personalClaude, stderr: []},
	],
	[
		// Intended change: the Claude config dir follows the realm (main left it unset for MISE_ENV=work).
		"MISE_ENV=work on the dev account",
		{USER: "adam", MISE_ENV: "work"},
		{...workMac, CT_USER: "home", IS_WORK: "false", CLAUDE_CONFIG_DIR: personalClaude, stderr: []},
	],
	[
		// Intended change: the Claude config dir follows the realm (main set it for MISE_ENV=dev).
		"MISE_ENV=dev on the work account",
		{USER: "adamhall", MISE_ENV: "dev"},
		{...dev, CT_USER: "work", IS_WORK: "true", CLAUDE_CONFIG_DIR: "<unset>", stderr: []},
	],
	[
		"an unknown MISE_ENV falls back to the account's host and stays the selector",
		{USER: "codethread", MISE_ENV: "dev,local"},
		{...laptop, MISE_ENV: "dev,local", CLAUDE_CONFIG_DIR: personalClaude, stderr: []},
	],
	[
		"an explicit CT_USER chooses the realm and so the host",
		{USER: "adam", CT_USER: "work"},
		{...workMac, CLAUDE_CONFIG_DIR: "<unset>", stderr: []},
	],
	// An explicit CT_HOST outranks everything and derives MISE_ENV.
	[
		"CT_HOST=dev on the dev account",
		{USER: "adam", CT_HOST: "dev"},
		{...dev, CLAUDE_CONFIG_DIR: personalClaude, stderr: []},
	],
	[
		// Changes main's MISE_ENV (personal): main ignored CT_HOST.
		"CT_HOST=dev on the laptop account",
		{USER: "codethread", CT_HOST: "dev"},
		{...dev, CLAUDE_CONFIG_DIR: personalClaude, stderr: []},
	],
	[
		// Changes main's MISE_ENV (work): main ignored CT_HOST.
		"CT_HOST=laptop on the work account",
		{USER: "adamhall", CT_HOST: "laptop"},
		{...laptop, CT_USER: "work", IS_WORK: "true", CLAUDE_CONFIG_DIR: "<unset>", stderr: []},
	],
	[
		"CT_HOST with an agreeing MISE_ENV and CT_SLICE",
		{USER: "adamhall", CT_HOST: "work-mac", MISE_ENV: "work", CT_SLICE: "thin"},
		{...workMac, CLAUDE_CONFIG_DIR: "<unset>", stderr: []},
	],
	// A CT_HOST and MISE_ENV naming different hosts is not a contradiction: MISE_ENV only selects
	// fragments, and every child inherits CT_HOST (mise -E other), so it stays silent.
	[
		"CT_HOST and MISE_ENV that name different hosts",
		{USER: "adam", CT_HOST: "laptop", MISE_ENV: "dev"},
		{...laptop, MISE_ENV: "dev", CLAUDE_CONFIG_DIR: personalClaude, stderr: []},
	],
	// Contradictions print one line each; the derived host and slice win, MISE_ENV stays the selector.
	[
		"an unknown CT_HOST",
		{USER: "codethread", CT_HOST: "desktop"},
		{
			...laptop,
			CLAUDE_CONFIG_DIR: personalClaude,
			stderr: ["base.sh: unknown CT_HOST=desktop; using CT_HOST=laptop"],
		},
	],
	[
		"an unknown CT_HOST with an explicit MISE_ENV",
		{USER: "adam", CT_HOST: "desktop", MISE_ENV: "work"},
		{
			...workMac,
			CT_USER: "home",
			IS_WORK: "false",
			CLAUDE_CONFIG_DIR: personalClaude,
			stderr: ["base.sh: unknown CT_HOST=desktop; using CT_HOST=work-mac"],
		},
	],
	[
		"CT_SLICE=full off dev",
		{USER: "adamhall", CT_SLICE: "full"},
		{
			...workMac,
			CLAUDE_CONFIG_DIR: "<unset>",
			stderr: ["base.sh: CT_SLICE=full contradicts CT_HOST=work-mac; using CT_SLICE=thin"],
		},
	],
	[
		"CT_SLICE=thin on dev",
		{USER: "adam", CT_SLICE: "thin"},
		{
			...dev,
			CLAUDE_CONFIG_DIR: personalClaude,
			stderr: ["base.sh: CT_SLICE=thin contradicts CT_HOST=dev; using CT_SLICE=full"],
		},
	],
	[
		"CT_HOST=work-mac with CT_SLICE=full",
		{USER: "adamhall", CT_HOST: "work-mac", CT_SLICE: "full"},
		{
			...workMac,
			CLAUDE_CONFIG_DIR: "<unset>",
			stderr: ["base.sh: CT_SLICE=full contradicts CT_HOST=work-mac; using CT_SLICE=thin"],
		},
	],
];

for (const shell of shells) {
	test.each(cases)(`${shell}: %s`, (_name, given, expected) => {
		expect(identity(shell, given)).toEqual(expected);
	});
}

test("re-sourcing keeps the published identity without warnings", () => {
	for (const shell of shells) {
		for (const user of ["adam", "codethread", "adamhall"]) {
			const first = identity(shell, {USER: user});
			const {CT_USER: _realm, CLAUDE_CONFIG_DIR: claude, stderr: _none, ...published} = first;
			const again = identity(shell, {
				USER: user,
				...published,
				...(claude === "<unset>" ? {} : {CLAUDE_CONFIG_DIR: claude.replace("~", home)}),
			});
			expect(again).toEqual(first);
		}
	}
});

// codex-usage-refresh notifies only on the dev host. Fake codex, tmux and cc-notify stand in for the probe.
async function refresh(given: Record<string, string>) {
	const fake = mkdtempSync(join(home, "codex-usage-"));
	const bin = join(fake, "bin");
	const notified = join(fake, "notified");
	mkdirSync(bin);
	const tools: Record<string, string> = {
		codex: "exit 0",
		tmux: 'case " $* " in *" capture-pane "*) echo "weekly 50% left" ;; esac',
		"cc-notify": `cat >> "${notified}"`,
	};
	for (const [name, body] of Object.entries(tools)) {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	}
	const child = Bun.spawn([join(root, "home/.local/bin/codex-usage-refresh")], {
		env: {HOME: fake, XDG_STATE_HOME: join(fake, "state"), PATH: `${bin}:/usr/bin:/bin`, ...given},
		stderr: "pipe",
	});
	if ((await child.exited) !== 0) throw new Error(await new Response(child.stderr).text());
	try {
		return readFileSync(notified, "utf8").length > 0;
	} catch {
		return false;
	} finally {
		rmSync(fake, {recursive: true, force: true});
	}
}

// Each probe polls once a second, so run them together. The script's cache path is fixed by UID,
// so restore the live tmux cache afterwards.
test("codex-usage-refresh notifies on the dev host only", async () => {
	const cache = `/tmp/tmux-codex-usage.${process.getuid?.()}.cache`;
	const live = existsSync(cache) ? readFileSync(cache) : undefined;
	const cases: [Record<string, string>, boolean][] = [
		[{CT_HOST: "dev"}, true],
		[{CT_HOST: "dev", MISE_ENV: "work"}, true],
		// A daemon registered before CT_HOST existed carries only MISE_ENV.
		[{MISE_ENV: "dev"}, true],
		[{CT_HOST: "laptop", MISE_ENV: "dev"}, false],
		[{CT_HOST: "work-mac"}, false],
		[{MISE_ENV: "personal"}, false],
		[{MISE_ENV: "work"}, false],
		[{}, false],
	];
	const notified = await Promise.all(cases.map(([given]) => refresh(given))).finally(() =>
		live ? writeFileSync(cache, live) : rmSync(cache, {force: true}),
	);
	expect(notified).toEqual(cases.map(([, expected]) => expected));
});
