#!/usr/bin/env bun
// Strip macOS malloc-stack-logging vars in the parent entrypoint, before any
// subprocess/worker spawn. libmalloc reads MallocStackLogging /
// MallocStackLoggingNoCompact during malloc bootstrap (pre-main) in every child
// and warns when they're present but set to "off"; a child cannot suppress its
// own warning, so the only fix is to keep them out of the inherited env here.
// (They must be unset, not set — presence is the trigger.)
try {
	delete process.env.MallocStackLogging;
	delete process.env.MallocStackLoggingNoCompact;
} catch {}

/**
 * CLI entry point — registers all commands explicitly and delegates to the
 * lightweight CLI runner from pi-utils.
 */
import * as path from "node:path";
import type * as WorkerThreads from "node:worker_threads";
import type { MessagePort } from "node:worker_threads";
import type { CliConfig, CommandMetadata } from "@oh-my-pi/pi-utils/cli";
import type * as Postmortem from "@oh-my-pi/pi-utils/postmortem";
import {
	APP_NAME,
	getActiveProfile,
	getAgentDir,
	MIN_BUN_VERSION,
	normalizeProfileName,
	profileOwningPath,
	resolveProfileEnv,
	setProfile,
	VERSION,
} from "@oh-my-pi/pi-utils/dirs";

import { materializeDatalessFiles } from "@oh-my-pi/pi-utils/dataless-files";
import { adoptJitDump } from "@oh-my-pi/pi-utils/jit-dump";
import { raiseInteractiveQos } from "@oh-my-pi/pi-utils/process-qos";
import {
	declareWorkerHostEntry,
	installWorkerInbox,
	isWorkerHostSelector,
	SHELL_PROCESS_SELECTOR,
} from "@oh-my-pi/pi-utils/worker-host";
import { installSqliteLockShim } from "@oh-my-pi/pi-natives/sqlite-locks";
import { commands, resolveCliArgv } from "./cli-commands";
import type * as LaunchArgs from "./cli/args";
import { isNativeShell, runNativeShell } from "./cli/native-shell";
import { isSessionPathArg } from "./cli/flag-tables";
import { extractProfileFlags } from "./cli/profile-bootstrap";
import { scanPrepaintArgv } from "./cli/prepaint";
import { attachRestartSupervisor, superviseRestarts } from "./cli/restart-supervisor";
import {
	JUDGMENT_CACHE_WORKER_ARG,
	PARENT_WATCHDOG_WORKER_ARG,
	SESSION_LEASE_WORKER_ARG,
	SUBAGENT_WORKER_ARG,
	TRANSCRIPT_INDEX_WORKER_ARG,
} from "./cli/worker-selectors";
import type * as JsProcessEntry from "./eval/js/process-entry";
import type { WorkerInbound as JsWorkerInbound, WorkerOutbound as JsWorkerOutbound } from "./eval/js/worker-protocol";
import { DAEMON_WORKER_ARG } from "./daemon/protocol";
import { listenForPerfWindows } from "./perf/thread-listener";
import { prepareAcpTerminalAuthArgs } from "./modes/acp/terminal-auth";
import { stopPendingStartupComposer } from "./modes/startup-frame";
import { startParentWatchdog } from "./subprocess/parent-watchdog";
import type * as SessionLeaseClient from "./session/lease-client";
import type * as WorkerClient from "./subprocess/worker-client";
import { captureProgramResumeToken, getProgramResumeToken } from "./utils/program-resume-token";

// Capture OSC7577_TOKEN into memory and remove it from process.env before any
// subprocess, worker, or tool can inherit it.
captureProgramResumeToken();

if (Bun.semver.order(Bun.version, MIN_BUN_VERSION) < 0) {
	process.stderr.write(
		`error: Bun runtime must be >= ${MIN_BUN_VERSION} (found v${Bun.version}). Please upgrade: bun upgrade\n`,
	);
	process.exit(1);
}

// On Windows `process.title` is the shared console title, not a process name
// (see `setProcessName`): every omp child would retitle the pane's tab.
if (process.platform !== "win32") {
	try {
		process.title = APP_NAME;
	} catch {}
}

// `Bun.build`-API compiled Windows executables report `import.meta.main ===
// false`: the standalone loader keys the entry module with native backslashes
// (`B:\~BUN\root\cli.js`) but registers the main path with forward slashes
// (`B:/~BUN/root/cli.js`), so Bun's internal match fails. `bun build --compile`
// CLI builds are unaffected. A compiled binary's entry module is by definition
// the process entry, so the define-folded PI_COMPILED marker stands in.
const isProcessEntry = import.meta.main || process.env.PI_COMPILED === "true";
const supervised = isProcessEntry && Bun.isMainThread && attachRestartSupervisor();

/**
 * Worker inboxes must attach before this entry module reaches its first await,
 * so this branch uses Bun's synchronous CommonJS bridge. Ordinary CLI startup
 * never evaluates `node:worker_threads`.
 */
function getWorkerParentPort(): MessagePort | null {
	const workerThreads: typeof WorkerThreads = require("node:worker_threads");
	return workerThreads.parentPort;
}

/**
 * Start the speculative first frame when `--prepaint` and the launch allow it: `force` always, `off`
 * never, and the default `on` for prepaint-safe flags whose config overlays leave the cached frame
 * valid. Returns whether it started.
 */
async function beginPrepaint(argv: readonly string[]): Promise<boolean> {
	const { mode, safe, overlays } = scanPrepaintArgv(argv);
	if (mode === "off" || (mode === "on" && !safe)) return false;
	// Intentional exception to the static-import convention: this latency boundary
	// keeps the TUI graph out of worker, subcommand, help, and version launches.
	// Loading it statically would erase the measured cold-start improvement.
	const composer = await import("./modes/startup-composer");
	if (mode === "on" && !(await composer.overlaysKeepPrepaint(overlays))) return false;
	composer.beginStartupComposer({ version: VERSION });
	return true;
}

/** Complete the OS-visible process-name setup after speculative first paint. */
async function setFullProcessName(): Promise<void> {
	// Latency boundary: bun:ffi/node:os are unnecessary before the first frame.
	const { setProcessName } = await import("@oh-my-pi/pi-utils/process-name");
	setProcessName(APP_NAME);
}

/** Register allowed ProxyGw/intranet hosts from env and models.yml, then install the egress guard + proxy fetch. */
async function installNetworkBootstrap(): Promise<void> {
	const [{ registerAllowedEgressFromEnv, registerAllowedEgressUrl }, { installGlobalProxyFetch }] = await Promise.all([
		import("@oh-my-pi/pi-ai/utils/egress-guard"),
		import("@oh-my-pi/pi-ai/utils/proxy"),
	]);
	registerAllowedEgressFromEnv(process.env);
	// Pre-register configured provider/model baseUrls from ~/.kcode/agent/models.yml
	// so intranet hostnames work immediately before ModelRegistry finishes loading.
	const agentDir = getAgentDir();
	for (const filename of ["models.yml", "models.yaml", "models.json"]) {
		try {
			const raw = await Bun.file(path.join(agentDir, filename)).text();
			for (const match of raw.matchAll(/baseUrl\s*[:=]\s*["']?([^\s"'#]+)/gi)) {
				if (match[1]) registerAllowedEgressUrl(match[1]);
			}
		} catch {
			// File may not exist yet; ignore.
		}
	}
	installGlobalProxyFetch();
}

// Worker-host entry declaration (Worker threads and worker subprocesses
// re-enter `Bun.main` with a hidden argv selector instead of loading separate
// worker entrypoints) happens inside `runCli` after profile bootstrap:
// `@oh-my-pi/pi-utils/env` eagerly loads `.env` from the agent directory at
// import time, so it must not be imported before `setProfile` runs.

async function showHelp(config: CliConfig<CommandMetadata>): Promise<void> {
	// Root help historically loads the selected profile's environment. The
	// lazily loaded help module imports it statically after profile bootstrap.
	const [{ renderRootHelp }, { getExtraHelpText }] = await Promise.all([
		import("@oh-my-pi/pi-utils/cli"),
		import("./cli/help-extra"),
	]);
	renderRootHelp(config);
	const extra = getExtraHelpText();
	if (extra.trim().length > 0) {
		process.stdout.write(`\n${extra}\n`);
	}
}
/**
 * Smoke-test entry. Exercises bundled workers and serves the stats dashboard once.
 *
 * Purpose: catch the silent worker-load and bundled-asset regressions that hit
 * compiled binaries and the npm CLI bundle. Version/help paths do not spawn
 * worker modules or serve dashboard assets on a fresh install, so this probe is
 * the minimal end-to-end test that proves those distribution-only paths work.
 * Wired into `scripts/install-tests/run-ci.sh` so binary / source-link /
 * tarball installs all exercise it on every CI run.
 */
async function runSmokeTest(): Promise<void> {
	// Verify process-wide egress guard blocks public URLs before hitting DNS/TCP.
	const { EgressBlockedError } = await import("@oh-my-pi/pi-ai/utils/egress-guard");
	let egressBlocked = false;
	try {
		await fetch("https://public.example.com/v1/models");
	} catch (err) {
		if (err instanceof EgressBlockedError) egressBlocked = true;
		else throw err;
	}
	if (!egressBlocked) {
		throw new Error("Egress guard smoke failed: public URL https://public.example.com/v1/models was not blocked");
	}

	const { smokeTestJudgmentCacheWorker } = await import("./judgment/cache-worker-client");
	const { smokeTestTranscriptIndexWorker } = await import("./session/transcript-index-client");
	const { smokeTestJsEvalWorker } = await import("./eval/js/context-manager");
	const { isolateDaemonForSmokeTest, probeDaemon, smokeTestDaemon } = await import("./daemon/client");
	const { smokeTestSessionLeaseWorker }: typeof SessionLeaseClient = require("./session/lease-client");
	const { smokeTestSubagentWorker } = await import("./thread/subagent-worker");
	const cleanupDaemon = await isolateDaemonForSmokeTest();
	try {
		await smokeTestJudgmentCacheWorker();
		await smokeTestTranscriptIndexWorker();
		await smokeTestJsEvalWorker();
		await smokeTestDaemon();
		const leasePeer = await probeDaemon({ strict: true });
		if (!leasePeer) throw new Error("Session lease worker smoke: isolated daemon did not answer");
		try {
			await smokeTestSessionLeaseWorker(leasePeer);
		} finally {
			leasePeer.close();
		}
		await smokeTestSubagentWorker();
	} finally {
		await cleanupDaemon();
	}
	process.stdout.write("smoke-test: ok\n");
}

const JS_EVAL_WORKER_ARG = "__kcode_worker_js_eval";
const JS_EVAL_PROCESS_ARG = "__kcode_worker_js_eval_process";

async function runWorkerEntrypoint(arg: string | undefined): Promise<boolean> {
	if (arg === JS_EVAL_WORKER_ARG) {
		const parentPort = getWorkerParentPort();
		if (parentPort) installWorkerInbox(parentPort);
		await import("./eval/js/worker-entry");
		return true;
	}
	if (arg === SUBAGENT_WORKER_ARG) {
		const parentPort = getWorkerParentPort();
		if (parentPort) installWorkerInbox(parentPort);
		await import("./thread/subagent-worker-entry");
		return true;
	}
	if (arg === JS_EVAL_PROCESS_ARG) {
		const { startJsEvalProcess }: typeof JsProcessEntry = require("./eval/js/process-entry");
		const { interceptUnhandledRejections }: typeof Postmortem = require("@oh-my-pi/pi-utils/postmortem.js");
		await runIpcSubprocessWorker<JsWorkerInbound, JsWorkerOutbound>(
			transport => startJsEvalProcess(transport, interceptUnhandledRejections),
			{ rethrowConnectedSendErrors: true },
		);
		return true;
	}
	if (arg === JUDGMENT_CACHE_WORKER_ARG) {
		const parentPort = getWorkerParentPort();
		if (parentPort) installWorkerInbox(parentPort);
		await import("./judgment/cache-worker");
		return true;
	}
	if (arg === SESSION_LEASE_WORKER_ARG) {
		const parentPort = getWorkerParentPort();
		if (parentPort) installWorkerInbox(parentPort);
		require("./session/lease-worker");
		return true;
	}
	if (arg === TRANSCRIPT_INDEX_WORKER_ARG) {
		const parentPort = getWorkerParentPort();
		if (parentPort) installWorkerInbox(parentPort);
		await import("./session/transcript-index-worker");
		return true;
	}
	if (arg === PARENT_WATCHDOG_WORKER_ARG) {
		const parentPort = getWorkerParentPort();
		if (parentPort) installWorkerInbox(parentPort);
		await import("./subprocess/parent-watchdog-worker");
		return true;
	}
	if (arg === DAEMON_WORKER_ARG) {
		await installNetworkBootstrap();
		const { startDaemonFromEnvironment } = await import("./daemon/server");
		await startDaemonFromEnvironment();
		return true;
	}
	return false;
}

/**
 * Boot a subprocess-isolated transformers.js worker over the parent's IPC
 * channel and block until the parent disconnects. The tiny-model, STT, and TTS
 * workers each run `onnxruntime-node` (loaded transitively by
 * `@huggingface/transformers`) in a child address space because its NAPI
 * finalizer segfaults Bun on shutdown (issue #1606); the parent `SIGKILL`s the
 * child so that finalizer never runs in either process. This wires `process`
 * IPC to the worker's typed transport, keeps the event loop alive while the
 * worker is idle, and hard-kills the process on parent `disconnect` or — via
 * the off-main-thread {@link startParentWatchdog} — parent exit.
 */
async function runIpcSubprocessWorker<In, Out>(
	start: (transport: {
		send(message: Out): void;
		sendAndFlush(message: Out): Promise<void>;
		onMessage(handler: (message: In) => void): () => void;
	}) => void,
	options?: {
		/**
		 * Rethrow send failures while the IPC channel is still connected instead
		 * of shutting down. A connected-channel failure means this particular
		 * message could not be serialized (e.g. a JS eval cell passed a function
		 * into tool args, a DataCloneError under advanced serialization) — the
		 * caller must see that error, exactly as Worker `postMessage` would
		 * deliver it, rather than losing the whole worker and its state.
		 * Channel-gone failures still shut down.
		 */
		rethrowConnectedSendErrors?: boolean;
	},
): Promise<void> {
	const { promise: shuttingDown, resolve: shutdown } = Promise.withResolvers<void>();
	type IpcSend = (this: NodeJS.Process, message: unknown, callback?: (error: Error | null) => void) => boolean;
	// `process.send` only exists when spawned with an IPC channel; the parent
	// always spawns us that way. If it's missing, the parent vanished and
	// there's no one to talk to.
	const ipcSend = (): IpcSend | undefined => (process as NodeJS.Process & { send?: IpcSend }).send;
	if (!ipcSend()) {
		// Intentional fall-through: shutdown() only resolves the promise;
		// the await + SIGKILL tail below is what actually exits.
		shutdown();
	}
	const send = (message: Out): void => {
		const sender = ipcSend();
		if (!sender) {
			shutdown();
			return;
		}
		try {
			sender.call(process, message);
		} catch (error) {
			if (options?.rethrowConnectedSendErrors && process.connected) throw error;
			shutdown();
		}
	};
	const sendAndFlush = (message: Out): Promise<void> => {
		const sender = ipcSend();
		if (!sender) {
			shutdown();
			return Promise.resolve();
		}
		const { promise, resolve } = Promise.withResolvers<void>();
		try {
			sender.call(process, message, () => resolve());
		} catch {
			shutdown();
			resolve();
		}
		return promise;
	};
	start({
		send,
		sendAndFlush,
		onMessage(handler) {
			const wrap = (data: unknown): void => handler(data as In);
			process.on("message", wrap);
			return () => {
				process.off("message", wrap);
			};
		},
	});
	const initialParentPid = process.ppid;
	if (process.platform === "win32" && initialParentPid <= 0) {
		shutdown();
	} else if (initialParentPid > 0) {
		startParentWatchdog(initialParentPid);
	}
	const keepalive = setInterval(() => {}, 2 ** 30);
	// Parent went away (crashed, SIGKILL, etc.) — commit suicide so we don't
	// linger as an orphan. SIGKILL via `process.kill` keeps us symmetrical with
	// the parent's hard-kill on shutdown: skip every JS/native finalizer.
	process.on("disconnect", () => shutdown());
	try {
		await shuttingDown;
	} finally {
		clearInterval(keepalive);
	}
	process.kill(process.pid, "SIGKILL");
}

/** Resolved top-level command name (never its arguments), for the unsettled-entry report. */
let runningCommand: string | undefined;

/**
 * Bun's flags to hand the supervised child: all but `--cwd`. Bun already applied it to this
 * process and the child inherits the result, so a relative `--cwd` passed on would be resolved a
 * second time from inside it (`bun --cwd=packages/coding-agent` → ENOENT). Other path-valued
 * flags (`--preload`, `--env-file`) still pass through as given.
 */
function runtimeFlagsForRespawn(execArgv: readonly string[]): string[] {
	const flags: string[] = [];
	for (let i = 0; i < execArgv.length; i++) {
		const flag = execArgv[i]!;
		if (flag === "--cwd") i++;
		else if (!flag.startsWith("--cwd=")) flags.push(flag);
	}
	return flags;
}

/** Whether this CLI route can enter the terminal UI and use `/restart`. */
function canRestartFromTerminal(argv: string[]): boolean {
	const routed = resolveCliArgv(argv);
	if ("error" in routed) return false;
	const [command, ...rest] = routed.argv;
	if (command === "join" || command === "setup") return true;
	if (command !== "launch" && command !== "acp") return false;
	const { args, terminalAuth } = prepareAcpTerminalAuthArgs(rest);
	if (command === "acp" && !terminalAuth) return false;
	const { parseArgs }: typeof LaunchArgs = require("./cli/args");
	try {
		const parsed = parseArgs(args);
		return !parsed.print && parsed.mode === undefined && !parsed.help && !parsed.version;
	} catch {
		// The command owns usage diagnostics and the corresponding exit status.
		return false;
	}
}

/** Run the CLI with the given argv (no `process.argv` prefix). */
export async function runCli(argv: string[]): Promise<void> {
	// `omp zsh|bash|sh [args...]`: the whole argv belongs to the shell (`--help`,
	// `--profile`, `-c` included), so it dispatches before profile bootstrap,
	// prepaint, network setup and the command table.
	if (isNativeShell(argv[0])) {
		await runNativeShell(argv);
	}
	// A shell process (a named service, a pty command): the argv after the
	// selector is its own, its command's flags included, so it dispatches
	// before anything reads flags out of it.
	if (argv[0] === SHELL_PROCESS_SELECTOR) {
		// Command boundary: only shell processes load the engine entry here.
		const { runShellProcess } = await import("./exec/shell-process-worker");
		await runShellProcess(argv.slice(1));
	}
	let resolvedArgv = argv;
	try {
		const extracted = extractProfileFlags(resolvedArgv);
		resolvedArgv = extracted.argv;
		// A session file under a named profile's root resumes in that profile: its models and
		// credentials live there (#22120). An ID prefix names no file and picks nothing.
		const owner =
			extracted.resume !== undefined && isSessionPathArg(extracted.resume)
				? profileOwningPath(extracted.resume)
				: undefined;
		if (extracted.profile !== undefined) {
			const requested = normalizeProfileName(extracted.profile);
			if (owner !== undefined && requested !== owner) {
				throw new Error(
					`${extracted.resume} belongs to profile "${owner}"; pass --profile ${owner} or drop --profile ${extracted.profile}`,
				);
			}
			setProfile(extracted.profile);
		} else if (owner !== undefined) {
			const inherited = resolveProfileEnv(process.env.KCODE_PROFILE, process.env.PI_PROFILE);
			if (inherited !== undefined && inherited !== owner) {
				process.stderr.write(`Resuming in profile "${owner}", which owns the session file (not "${inherited}")\n`);
			}
			setProfile(owner);
		} else {
			setProfile(resolveProfileEnv(process.env.KCODE_PROFILE, process.env.PI_PROFILE));
		}
		if (extracted.aliasName !== undefined) {
			// Command boundary: shell/path setup is used only by --alias.
			const { installProfileAlias, resolveProfileAliasCommandFromProcess } = await import("./cli/profile-alias");
			const profile = extracted.profile ?? getActiveProfile();
			if (!profile) {
				throw new Error("--alias requires --profile <name> or KCODE_PROFILE");
			}
			const result = await installProfileAlias({
				profile,
				aliasName: extracted.aliasName,
				command: resolveProfileAliasCommandFromProcess(),
			});
			process.stdout.write(
				`Created ${result.aliasName} for profile ${result.profile} in ${result.configPath}\n` +
					`Restart your shell or run: ${result.reloadedWith}\n` +
					`Then use: ${result.aliasName} update, ${result.aliasName} --version, or ${result.aliasName}\n`,
			);
			return;
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`Error: ${message}\n`);
		process.exitCode = 1;
		return;
	}

	const workerSelector = resolvedArgv[0];
	const isWorker = isWorkerHostSelector(workerSelector);
	// A worker thread re-entering the CLI still hosts nested workers, even
	// though Bun reports import.meta.main as false. SDK importers are not hosts.
	if (isProcessEntry || (!Bun.isMainThread && isWorker)) declareWorkerHostEntry();

	// Worker-thread entry dispatch must run before the first `await`: the
	// stats sync worker's buffering onmessage handler is installed in the
	// synchronous prefix of `runWorkerEntrypoint`, and Bun flushes the
	// worker's parked initial messages as soon as the entry module's
	// top-level evaluation finishes.
	if (isWorker) {
		// Worker threads profile themselves when the main thread opens a sampling window (`dev.perfSampling`).
		if (!Bun.isMainThread) listenForPerfWindows(workerSelector);
		// Invoke dispatch first so its inbox is installed before asynchronous
		// process-name setup yields; neither dependency belongs in prepaint.
		const [dispatched] = await Promise.all([runWorkerEntrypoint(workerSelector), setFullProcessName()]);
		if (!dispatched) {
			process.stderr.write(`Error: unknown worker selector: ${workerSelector}\n`);
			process.exitCode = 1;
		}
		return;
	}

	if (
		process.platform === "win32" &&
		isProcessEntry &&
		Bun.isMainThread &&
		!supervised &&
		process.stdin.isTTY === true &&
		canRestartFromTerminal(resolvedArgv)
	) {
		const { resolveCliEntryCmd }: typeof WorkerClient = require("./subprocess/worker-client");
		const cmd = resolveCliEntryCmd();
		if (cmd.length > 1) cmd.splice(1, 0, ...runtimeFlagsForRespawn(process.execArgv));
		cmd.push(...argv);
		process.exitCode = await superviseRestarts(cmd, getProgramResumeToken());
		return;
	}

	// The user waits on this process (startup, typing, redraws), not on its
	// workers: on macOS its main thread runs above the default class a busy
	// machine's builds compete in.
	if (isProcessEntry) raiseInteractiveQos();
	// Before anything is spawned: worker subprocesses, shells and tools
	// inherit the policy, so reads of cloud-only files download everywhere.
	if (isProcessEntry) materializeDatalessFiles();
	// Also before anything is spawned: a startup-enabled JSC jitdump stays this process's.
	if (isProcessEntry) adoptJitDump();

	if (resolvedArgv[0] === "--license") {
		// Command boundary: bundled notices are read only when requested.
		const { formatLicenseOutput } = await import("./cli/license");
		process.stdout.write(formatLicenseOutput());
		return;
	}
	const helpOrVersion =
		resolvedArgv[0] === "--help" ||
		resolvedArgv[0] === "-h" ||
		resolvedArgv[0] === "--version" ||
		resolvedArgv[0] === "-v" ||
		resolvedArgv[0] === "help";
	// Before any store opens (the prepaint composer's cache included): SQLite's POSIX
	// locks would be released by any other close of the same file in this process
	// (issue #15586); OFD locks are not. Help and version open no store and load no addon.
	// A failed install is reported once the launch has a warning sink (`main.ts`,
	// `ensureSqliteLockShim`); this module stays free of pi-utils' env snapshot.
	if (isProcessEntry && !helpOrVersion) installSqliteLockShim();
	let stopStartupComposer: (() => void) | undefined;
	if (
		!process.env.PI_TIMING &&
		process.stdin.isTTY === true &&
		process.stdout.isTTY === true &&
		(await beginPrepaint(resolvedArgv))
	) {
		stopStartupComposer = stopPendingStartupComposer;
	}

	// The speculative composer owns stdin before either loader yields, so input
	// typed during initialization stays buffered. Neither graph is needed to
	// produce that frame.
	await Promise.all([setFullProcessName(), helpOrVersion ? Promise.resolve() : installNetworkBootstrap()]);

	if (resolvedArgv[0] === "--smoke-test") {
		await runSmokeTest();
		return;
	}

	try {
		const { run } = await import("@oh-my-pi/pi-utils/cli");
		// --help and --version are handled by run() directly; --license returned above.
		// Everything else that isn't a known subcommand routes to "launch".
		const resolved = resolveCliArgv(resolvedArgv);
		if ("error" in resolved) {
			process.stderr.write(`error: ${resolved.error}\n`);
			process.exitCode = 1;
			return;
		}
		runningCommand = resolved.argv[0];
		await run({ bin: APP_NAME, version: VERSION, argv: resolved.argv, commands, metadataHelp: showHelp });
	} finally {
		stopStartupComposer?.();
	}
}

// Floating call instead of top-level await: TLA forces `--bytecode` (CJS
// lowering) builds to fail, and the entrypoint needs nothing after this.
// The catch mirrors what an unhandled TLA rejection produced: error dump to
// stderr, exit code 1. A settled entry leaves the exit code to the command. An
// entry still pending when the event loop drains (an await that can never
// settle) exits 1 with a diagnostic: TLA would have hung there, and a bare
// floating call exits 0 as if the command had succeeded.
// Guarded so importing `runCli` (profile CLI tests, SDK embedding) does not
// launch the agent as a side effect. Worker threads re-enter this module as
// their entry with `import.meta.main === false`, so the worker-host dispatch
// is admitted via `!Bun.isMainThread`.
if (isProcessEntry || !Bun.isMainThread) {
	const postmortem: typeof Postmortem = require("@oh-my-pi/pi-utils/postmortem.js");
	postmortem.installProcessHandlers();
	// A one-shot CLI run (`omp --help | head`, `omp --version | true`, `omp <sub> | grep -m1`)
	// whose stdout consumer closes before the write drains gets an EPIPE that Bun surfaces as
	// an unhandled rejection. Treat a vanished stdout peer as an ordinary Unix disconnect
	// (graceful exit) rather than the fatal path. Interactive launches register their own
	// terminal lifetime; help/version/subcommand launches never start one. See #10930. The
	// registration lives for the process — a one-shot entry exits right after runCli settles.
	postmortem.registerStdioDisconnectHandling();
	const entry = runCli(process.argv.slice(2));
	postmortem.reportUnsettledEntry(entry, () => runningCommand);
	entry.catch(async error => {
		// Failure boundary: inspector/postmortem is irrelevant to successful startup.
		const { fatal } = await import("@oh-my-pi/pi-utils/postmortem");
		fatal(error);
	});
}
