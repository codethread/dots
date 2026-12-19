import {expect, test} from "bun:test";
import {chmod, copyFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

// The post-repos hook (boot/setup.sh) against stub commands: Hub's provision runs first, with the
// host's identity, and the project checkouts later steps enter exist only once it has run.

const root = new URL("../../", import.meta.url);
const provision = "dev/projects/hub/packages/scripts/src/provision.ts";

async function stub(file: string, body: string) {
	await writeFile(file, `#!/bin/bash\n${body}\n`);
	await chmod(file, 0o755);
}

// Each stub logs its name, its directory relative to HOME, and its arguments with HOME spelled out.
const logLine = (name: string) =>
	`args="$*"; printf '%s %s %s\\n' ${name} "\${PWD#"$HOME"/}" "\${args//"$HOME"/HOME}" >> "$HOME/log"`;

async function runSetup({
	bootstrapProfile,
	inherited,
	user = "fixture",
	provisionFails = false,
}: {
	bootstrapProfile: string;
	inherited?: string;
	user?: string;
	provisionFails?: boolean;
}) {
	const home = await realpath(await mkdtemp(join(tmpdir(), "dots-setup-")));
	try {
		const bin = join(home, "bin");
		const dots = join(home, "dots");
		for (const dir of [bin, join(dots, "boot"), join(dots, "home/.local/bin")])
			await mkdir(dir, {recursive: true});
		await copyFile(fileURLToPath(new URL("boot/setup.sh", root)), join(dots, "boot/setup.sh"));
		// The real login baseline resolves the host.
		await symlink(fileURLToPath(new URL("config", root)), join(dots, "config"));
		// What Dots' own repos phase cloned before the hook.
		await mkdir(join(home, "dev/projects/hub"), {recursive: true});
		await mkdir(join(home, "dev/vendor/todoist"), {recursive: true});
		await mkdir(join(home, "dev/vendor/gitwatch"), {recursive: true});
		await writeFile(join(home, "dev/vendor/gitwatch/gitwatch.sh"), "");

		for (const name of ["mise", "go", "git", "fswatch", "greadlink"])
			await stub(join(bin, name), logLine(name));
		await stub(join(dots, "home/.local/bin/mise-llm"), logLine("mise-llm"));
		await stub(join(dots, "boot/shell.sh"), logLine("shell.sh"));
		await stub(
			join(dots, "boot/update-botlake-routes.sh"),
			`${logLine("routes")}\nprintf 'routes env %s %s %s\\n' "$MISE_ENV" "$CT_HOST" "$CT_SLICE" >> "$HOME/log"`,
		);
		// Provision "clones" the projects the later steps enter, or fails with a message.
		await stub(
			join(bin, "bun"),
			`${logLine("bun")}
case "$*" in
  *provision.ts*)
    printf 'provision env %s %s %s\\n' "$MISE_ENV" "$CT_HOST" "$CT_SLICE" >> "$HOME/log"
    if [ -n "\${PROVISION_FAILS:-}" ]; then
      echo '{"name":"agents","status":"clone-failed","detail":"fixture clone failure"}'
      exit 1
    fi
    mkdir -p "$HOME/dev/projects/botlake" "$HOME/dev/projects/agents" ;;
esac`,
		);

		const env: Record<string, string> = {
			HOME: home,
			USER: user,
			SHELL: "/bin/bash",
			PATH: `${bin}:/usr/bin:/bin`,
			DOTFILES: dots,
			BOTLAKE_PROFILE: bootstrapProfile,
			GIT_MAINTENANCE_REPOSITORIES: "",
			SYNCENGINE_PATH: `${bin}:/usr/bin:/bin`,
			BOTLAKE_UI_ENABLED: "false",
		};
		if (inherited !== undefined) env.MISE_ENV = inherited;
		if (provisionFails) env.PROVISION_FAILS = "1";
		const child = Bun.spawn(["/bin/bash", join(dots, "boot/setup.sh")], {
			cwd: dots,
			env,
			stdout: "pipe",
			stderr: "pipe",
		});
		const [code, stdout, stderr] = await Promise.all([
			child.exited,
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		const log = (await Bun.file(join(home, "log")).text()).trim().split("\n").filter(Boolean);
		return {code, output: stdout + stderr, log};
	} finally {
		await rm(home, {recursive: true, force: true});
	}
}

test.each([
	["dev", "dev", "work", "dev dev full"],
	["personal", "", "personal", "personal laptop thin"],
	["work", "", "work", "work work-mac thin"],
] as const)("%s: provision runs first, with the host identity, before anything enters a project checkout", async (_, bootstrapProfile, inherited, identity) => {
	const {code, output, log} = await runSetup({bootstrapProfile, inherited});
	expect(code, output).toBe(0);
	expect(log.slice(0, 2)).toEqual([`bun dots --no-install HOME/${provision}`, `provision env ${identity}`]);
	expect(log.findIndex((line) => / dev\/projects\//.test(line))).toBeGreaterThan(1);
	// The steps that enter provisioned checkouts all ran, routes with the same host.
	expect(log).toContain("bun dev/projects/botlake install --frozen-lockfile");
	expect(log).toContain("mise dev/projects/agents run");
	expect(log).toContain(`routes env ${identity}`);
});

test("without a bootstrap profile or an inherited one, the account decides the host", async () => {
	const {code, output, log} = await runSetup({bootstrapProfile: "", user: "codethread"});
	expect(code, output).toBe(0);
	expect(log[1]).toBe("provision env personal laptop thin");
});

test("a failing provision stops setup with its message", async () => {
	const {code, output, log} = await runSetup({bootstrapProfile: "dev", provisionFails: true});
	expect(code).toBe(1);
	expect(output).toContain("fixture clone failure");
	expect(log).toEqual([`bun dots --no-install HOME/${provision}`, "provision env dev dev full"]);
});
