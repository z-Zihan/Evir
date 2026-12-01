/**
 * Per-call risk for `run_command` / `background_task_start` (§07 risk levels, P0-1).
 *
 * Both tools are declared L3 because ordinary project commands (`npm test`,
 * `git status`, `tsc`) are L3 work. But L3 is auto-approved under the
 * "workspace" profile, and that gate only looks at `cwd` — it cannot tell
 * `npm run build` from `npm publish`. Everything that publishes, escalates,
 * touches credentials, reaches a remote host, or runs code we cannot read is
 * resolved to L4 here, so it always stops for an explicit approval.
 *
 * Parsing rules (each one closes a bypass found in review):
 * - options that take a value (`git -C . push`, `npm --prefix . publish`) consume it;
 * - wrappers resolve recursively: `env X=1 npm publish`, `npm exec -- npm publish`,
 *   `yarn npm publish`, `npm exec -- sh -c …`;
 * - inline code is L4 wherever it appears: `node --no-warnings -e`, `bash -lc`;
 * - a script file we cannot inspect (`node scripts/x.js`, `bash deploy.sh`) is L4 —
 *   the risk is in the file, not in the name. The *project's own* package-manager
 *   script (`npm run build`) stays L3: the user chose to trust that project.
 */
const L3 = "L3";
const L4 = "L4";
const ESCALATION_PROGRAMS = new Set(["sudo", "doas", "su", "runas", "pkexec"]);
const REMOTE_PROGRAMS = new Set([
    "ssh",
    "scp",
    "sftp",
    "rsync",
    "curl",
    "wget",
    "nc",
    "ncat",
    "netcat",
    "telnet",
    "ftp",
]);
const REMOTE_RUNNERS = new Set(["npx", "bunx", "pnpm-dlx", "pipx", "uvx"]);
const PACKAGE_MANAGERS = new Set([
    "npm",
    "pnpm",
    "yarn",
    "bun",
    "deno",
    "pip",
    "pip3",
    "uv",
    "poetry",
    "cargo",
    "go",
    "gem",
    "composer",
    "nuget",
]);
const INTERPRETERS = new Set([
    "sh",
    "bash",
    "zsh",
    "dash",
    "fish",
    "ksh",
    "cmd",
    "powershell",
    "pwsh",
    "python",
    "python3",
    "node",
    "ruby",
    "perl",
    "php",
    "lua",
]);
const ENV_WRAPPERS = new Set(["env", "nohup", "time", "nice", "xargs"]);
const INFRA_PROGRAMS = new Set(["docker", "kubectl", "helm", "terraform"]);
const DELETE_PROGRAMS = new Set(["rm", "rmdir", "del", "erase"]);
const PUBLISH_VERBS = new Set(["publish", "release", "deploy", "ship"]);
const INLINE_CODE_FLAGS = new Set(["-c", "-e", "--eval", "--print", "--command", "/c", "-Command"]);
const GIT_REMOTE_VERBS = new Set(["push", "fetch", "pull", "clone", "remote", "submodule"]);
const GIT_REWRITE_VERBS = new Set(["clean", "reset", "rebase", "filter-branch", "filter-repo"]);
const INFRA_MUTATING_VERBS = new Set([
    "apply",
    "create",
    "replace",
    "delete",
    "rm",
    "destroy",
    "prune",
    "exec",
]);
/** Long options whose value is the next argv entry. */
const LONG_VALUE_OPTIONS = new Set([
    "--cwd",
    "--prefix",
    "--directory",
    "--project",
    "--config",
    "--cache-dir",
    "--manifest-path",
    "--registry",
    "--target",
    "--filter",
    "--workspace",
    "--npm",
    "--tool",
    "--plugin",
    "--message",
    "--file",
    "--user",
    "--host",
    "--identity",
    "--key-file",
    "--build-arg",
    "--env",
    "--volume",
    "--mount",
    "--namespace",
    "--context",
    "--kubeconfig",
]);
/** Short options that take a value, matched by their two characters (`-C`, `-p` …). */
const SHORT_VALUE_OPTIONS = new Set([
    "-C",
    "-p",
    "-c",
    "-f",
    "-m",
    "-g",
    "-w",
    "-F",
    "-u",
    "-e",
    "-b",
    "-B",
    "-t",
    "-k",
    "-i",
    "-o",
    "-n",
    "-s",
    "-A",
    "-D",
]);
export function programName(program) {
    const base = program.replaceAll("\\", "/").split("/").pop() ?? program;
    return base.replace(/\.(exe|cmd|bat|ps1)$/i, "").toLowerCase();
}
/** Walks argv, skipping option values and `--`, and returns the first positional plus what follows. */
function positional(argv) {
    let index = 0;
    while (index < argv.length) {
        const arg = argv[index];
        if (arg === "--") {
            index += 1;
            continue;
        }
        if (!arg.startsWith("-"))
            return { value: arg, rest: argv.slice(index + 1) };
        if (arg.includes("=")) {
            index += 1;
            continue;
        }
        if (LONG_VALUE_OPTIONS.has(arg) || SHORT_VALUE_OPTIONS.has(arg)) {
            index += 2;
            continue;
        }
        // Combined short options with a value (`-C.`, `-Iinclude`) carry it inline.
        index += 1;
    }
    return { value: undefined, rest: [] };
}
const hasInlineCode = (argv) => argv.some((arg) => INLINE_CODE_FLAGS.has(arg));
const hasRemoteUrl = (argv) => argv.some((arg) => /^(https?|git\+https?|ssh|git):\/\//.test(arg));
/** Interpreter flags that run a *known runner* rather than an arbitrary script. */
const RUNNER_FLAGS = new Set(["--test", "--check", "-m"]);
function interpreterRisk(argv) {
    if (hasInlineCode(argv))
        return L4;
    // `node --test`, `python -m pytest`, `node --check x.js`: the interpreter's own
    // test runner / module flag — project test infrastructure, not an opaque script.
    const first = argv[0];
    if (first && RUNNER_FLAGS.has(first) && !hasInlineCode(argv.slice(1)))
        return L3;
    // `bash deploy.sh` / `node scripts/x.js`: a script whose contents we cannot read.
    return positional(argv).value ? L4 : L3;
}
function packageManagerRisk(name, argv) {
    if (hasRemoteUrl(argv))
        return L4;
    const { value: verb, rest } = positional(argv);
    if (verb === undefined)
        return L3;
    if (PUBLISH_VERBS.has(verb))
        return L4;
    if (name === "go" && (verb === "get" || verb === "install"))
        return L4; // fetches remote modules
    if (argv.some((arg) => /--(index-url|extra-index-url|find-links|registry)=\S+/.test(arg)))
        return L4;
    if (verb === "exec" || verb === "dlx" || verb === "x") {
        const inner = rest.filter((arg) => arg !== "--")[0];
        return inner ? innerRisk(inner, rest.slice(rest.indexOf(inner) + 1)) : L3;
    }
    if (name === "yarn" && verb === "npm")
        return packageManagerRisk("npm", rest);
    if (verb === "run" || verb === "run-script" || verb === "run-p") {
        const script = rest.find((arg) => !arg.startsWith("-")) ?? "";
        return /(^|[:.-])(publish|release|deploy|ship)([:.-]|$)/.test(script) ? L4 : L3;
    }
    if (hasInlineCode(rest))
        return L4;
    return L3;
}
function gitRisk(argv) {
    const { value: verb, rest } = positional(argv);
    if (verb === undefined)
        return L3;
    if (GIT_REMOTE_VERBS.has(verb))
        return L4;
    if (GIT_REWRITE_VERBS.has(verb))
        return L4;
    if (verb === "config" &&
        argv.some((arg) => /credential|sshCommand|hooksPath|url\.|core\.fsmonitor|alias\./.test(arg)))
        return L4;
    if (verb === "checkout" && rest.some((arg) => arg.startsWith("--") && /orphan|force/.test(arg)))
        return L4;
    return L3;
}
function infraRisk(argv) {
    const { value: verb } = positional(argv);
    return verb && INFRA_MUTATING_VERBS.has(verb) ? L4 : L3;
}
/** Risk of an inner command launched by a wrapper (`env X=1 npm publish`, `npm exec -- sh …`). */
function innerRisk(program, argv) {
    const name = programName(program);
    if (!name ||
        ESCALATION_PROGRAMS.has(name) ||
        REMOTE_PROGRAMS.has(name) ||
        REMOTE_RUNNERS.has(name))
        return L4;
    if (PACKAGE_MANAGERS.has(name))
        return packageManagerRisk(name, argv);
    if (INTERPRETERS.has(name))
        return interpreterRisk(argv);
    if (name === "git")
        return gitRisk(argv);
    if (INFRA_PROGRAMS.has(name))
        return infraRisk(argv);
    if (DELETE_PROGRAMS.has(name))
        return L4;
    return L3;
}
export function commandRiskLevel(args) {
    const program = typeof args.program === "string" ? args.program : "";
    const argv = Array.isArray(args.args)
        ? args.args.filter((item) => typeof item === "string")
        : [];
    const name = programName(program);
    if (!name)
        return L3;
    if (ESCALATION_PROGRAMS.has(name))
        return L4;
    if (REMOTE_RUNNERS.has(name))
        return L4; // downloads and executes remote code
    if (REMOTE_PROGRAMS.has(name))
        return L4; // moves data to / from another host
    if (ENV_WRAPPERS.has(name)) {
        // `env FOO=1 npm publish`: drop assignments and flags, classify the wrapped command.
        const wrapped = argv.filter((arg) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg) && !arg.startsWith("-"));
        const inner = wrapped[0];
        return inner ? innerRisk(inner, wrapped.slice(1)) : L3;
    }
    if (INTERPRETERS.has(name))
        return interpreterRisk(argv);
    if (PACKAGE_MANAGERS.has(name))
        return packageManagerRisk(name, argv);
    if (name === "git")
        return gitRisk(argv);
    if (INFRA_PROGRAMS.has(name))
        return infraRisk(argv);
    if (DELETE_PROGRAMS.has(name))
        return L4;
    return L3;
}
/** Short reason for the approval card so the user knows *why* this call needs them. */
export function describeCommandRisk(args) {
    if (commandRiskLevel(args) !== "L4")
        return "Project command.";
    const program = typeof args.program === "string" ? args.program : "";
    const argv = Array.isArray(args.args)
        ? args.args.filter((a) => typeof a === "string")
        : [];
    const name = programName(program);
    const { value: verb } = positional(argv);
    if (ESCALATION_PROGRAMS.has(name))
        return "Runs with elevated privileges.";
    if (REMOTE_RUNNERS.has(name))
        return "Downloads and runs remote code.";
    if (REMOTE_PROGRAMS.has(name))
        return "Opens a connection to another host.";
    if (ENV_WRAPPERS.has(name))
        return "Wraps another command; see the command line.";
    if (INTERPRETERS.has(name))
        return hasInlineCode(argv)
            ? "Runs inline code that cannot be classified."
            : "Runs a script file whose contents cannot be inspected.";
    if (PACKAGE_MANAGERS.has(name)) {
        if (verb && PUBLISH_VERBS.has(verb))
            return "Publishes a package.";
        if (verb === "exec" || verb === "dlx" || verb === "x")
            return "Runs another tool's code.";
        if (verb === "run")
            return "Runs a package script that publishes or deploys.";
        return "Installs from a remote source.";
    }
    if (name === "git") {
        if (verb === "push")
            return "Pushes commits to a remote.";
        if (verb && GIT_REMOTE_VERBS.has(verb))
            return "Contacts a remote repository.";
        if (verb && GIT_REWRITE_VERBS.has(verb))
            return "Discards or rewrites local history.";
        return "Touches git configuration.";
    }
    if (INFRA_PROGRAMS.has(name))
        return "Mutates containers, clusters or infrastructure.";
    if (DELETE_PROGRAMS.has(name))
        return "Deletes files outside the editor's undo.";
    return "Irreversible or external operation.";
}
