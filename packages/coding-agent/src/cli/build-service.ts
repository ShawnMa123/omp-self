/**
 * Client for Stencil's build service, the source of omp's standalone binaries
 * ({@link OMP_BUILD}) and of the WebKit browser engine (ABKit).
 *
 * - `GET {origin}/api/products/{product}/latest/{target}?channel=stable|canary`: newest build on a channel;
 * - `GET {origin}/api/products/{product}/versions/{version}/{target}`: one exact version.
 *
 * Both products are public, so no token is sent. The origin is `PI_BUILD_URL`
 * ({@link DEFAULT_BUILD_URL} when unset); `{target}` comes from {@link resolveBuildHost}.
 * `User-Agent: omp/<version>` feeds the service's update-check statistics.
 * `from_version=<installed>` makes the answer carry an HDiffPatch patch from that
 * version when the service has it (else it starts making it, `patch_pending`).
 * `404 {"error":"no_build"}` means nothing is published for the target.
 *
 * The service is not trusted with what a build is: for a product with
 * `trustedKeys`, the version, file size and SHA-256 come only from the build's
 * signed manifest ({@link verifyBuildManifest}), fetched from the same origin.
 */
import * as fs from "node:fs";
import { $env, APP_NAME, isRecord } from "@oh-my-pi/pi-utils";
import { $ } from "bun";
import { type BuildManifest, STENCIL_RELEASE_KEYS } from "./build-manifest";

export type UpdateChannel = "stable" | "canary";

export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** Build service origin (disabled in kcode offline/intranet build). */
export const DEFAULT_BUILD_URL = "";

/** Ceiling of one build file download ({@link downloadBuildFile}); a temp file older than this is abandoned. */
export const BUILD_DOWNLOAD_TIMEOUT_MS = 15 * 60_000;

/** Build service origin: `PI_BUILD_URL` without trailing slashes, else {@link DEFAULT_BUILD_URL}. */
export function buildServiceUrl(): string {
	return ($env.PI_BUILD_URL ?? "").trim().replace(/\/+$/, "") || DEFAULT_BUILD_URL;
}

/** Where this host's builds live on the build service. */
export interface BuildHost {
	/** Build service target, e.g. `macos-arm64` or `linux-musl-x86_64`. */
	target: string;
	/** Platform part of release file names, e.g. `darwin-arm64` or `linux-musl-x64`. */
	asset: string;
	/** Windows host: executables end in `.exe` and archives are `.zip`. */
	windows: boolean;
}

/** A product the build service publishes, and what its file for a host is called. */
export interface BuildProduct {
	/** Product id in the service's routes, e.g. `omp`. */
	id: string;
	/** The file name a build of `version` has for `host`; an answer naming another file is refused. */
	fileName(host: BuildHost, version: string): string;
	/**
	 * Public keys (SPKI PEM) a build's signed manifest must verify under; every
	 * answer without one is refused. Unset only for products whose publisher does
	 * not sign yet.
	 */
	trustedKeys?: readonly string[];
}

/** omp's standalone binary, named like its GitHub release asset: `omp-darwin-arm64`, `omp-windows-x64.exe`. */
export const OMP_BUILD: BuildProduct = {
	id: "omp",
	fileName: host => `${APP_NAME}-${host.asset}${host.windows ? ".exe" : ""}`,
	trustedKeys: STENCIL_RELEASE_KEYS,
};

/** Service target OS and release file OS per platform (Linux depends on libc). */
const HOST_OS: Partial<Record<NodeJS.Platform, readonly [target: string, file: string]>> = {
	darwin: ["macos", "darwin"],
	win32: ["windows", "windows"],
};
const TARGET_ARCH: Partial<Record<string, string>> = { x64: "x86_64", arm64: "arm64" };

/** The build service target and release file platform for a platform, architecture, and libc. */
export function resolveBuildHost(platform: NodeJS.Platform, arch: string, musl: boolean): BuildHost {
	const linux = musl ? "linux-musl" : "linux";
	const hostOs = platform === "linux" ? [linux, linux] : HOST_OS[platform];
	if (!hostOs) throw new Error(`Unsupported platform: ${platform}`);
	if (!Object.hasOwn(TARGET_ARCH, arch)) throw new Error(`Unsupported architecture: ${arch}`);
	const targetArch = TARGET_ARCH[arch];
	return { target: `${hostOs[0]}-${targetArch}`, asset: `${hostOs[1]}-${arch}`, windows: platform === "win32" };
}

interface MuslDetectionOptions {
	platform: NodeJS.Platform;
	alpineRelease: boolean;
	lddOutput: string;
}

/**
 * Detect a musl-libc Linux host so self-update installs the musl build, not a glibc
 * one that would fail to start. The loader file alone is not sufficient: glibc
 * hosts may have musl installed for cross-compilation.
 */
function isMuslLinux(options: MuslDetectionOptions): boolean {
	return options.platform === "linux" && (options.alpineRelease || /\bmusl\b/i.test(options.lddOutput));
}

/** Test seam for libc detection. */
export { isMuslLinux as isMuslLinuxForTest };

async function detectLddOutput(): Promise<string> {
	try {
		const result = await $`ldd --version`.quiet().nothrow();
		return `${result.stdout.toString("utf-8")}\n${result.stderr.toString("utf-8")}`;
	} catch {
		return "";
	}
}

let currentHost: Promise<BuildHost> | undefined;

/** This host's {@link BuildHost}, detected once per process. */
export function currentBuildHost(): Promise<BuildHost> {
	currentHost ??= (async () => {
		const platform = process.platform;
		const musl =
			platform === "linux" &&
			isMuslLinux({
				platform,
				alpineRelease: fs.existsSync("/etc/alpine-release"),
				lddOutput: await detectLddOutput(),
			});
		return resolveBuildHost(platform, process.arch, musl);
	})();
	return currentHost;
}

/** The answered build's file for this host. */
export interface BuildFile {
	name: string;
	size: number;
	/** Lowercase hex SHA-256. */
	sha256: string;
}

/** HDiffPatch single-stream patch (`HDIFFSF20`) from an installed file to {@link BuildFile}. */
export interface BuildPatch {
	/** Lowercase hex SHA-256 of the file the patch applies to. */
	fromSha256: string;
	/** Version the check named as installed (`from_version`), for progress output. */
	fromVersion?: string;
	size: number;
	/** Lowercase hex SHA-256 of the patch itself. */
	sha256: string;
	/** Presigned HTTPS URL of the patch. */
	url: string;
}

/** A checked build service answer. */
export interface BuildAnswer {
	version: string;
	file: BuildFile;
	/** Presigned HTTPS URL of the whole file, valid for minutes. */
	download: string;
	patch?: BuildPatch;
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Whether `version` is a version the build service publishes builds under (semver, no build metadata). */
export function isBuildVersion(version: string): boolean {
	return SEMVER.test(version);
}

function isSize(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isSha256(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function isHttpsUrl(value: unknown): value is string {
	return typeof value === "string" && URL.parse(value)?.protocol === "https:";
}

/**
 * Check a build service answer for `product`'s file for `host`.
 *
 * Throws when it cannot be installed safely: a non-semver version, a file other
 * than the product's for that version, an inexact size or SHA-256, or a non-HTTPS
 * download. A `patch` is kept only when it is a complete `format: "file"` patch;
 * any other is dropped so the whole file installs. `fromVersion` is the `from_version` sent.
 */
export function parseBuildAnswer(
	body: unknown,
	product: BuildProduct,
	host: BuildHost,
	fromVersion?: string,
): BuildAnswer {
	if (!isRecord(body) || !isRecord(body.build)) throw new Error("answer has no build");
	const version = body.build.version;
	if (typeof version !== "string" || !isBuildVersion(version)) throw new Error("build has no valid version");
	const fileName = product.fileName(host, version);
	const { file } = body;
	if (!isRecord(file)) throw new Error("answer has no file");
	if (file.name !== fileName) throw new Error(`answered file ${String(file.name)} is not ${fileName}`);
	if (!isSize(file.size)) throw new Error(`${fileName} has an invalid size`);
	if (!isSha256(file.sha256)) throw new Error(`${fileName} has an invalid sha256`);
	if (!isHttpsUrl(body.download)) throw new Error(`${fileName} has no HTTPS download`);
	return {
		version,
		file: { name: fileName, size: file.size, sha256: file.sha256 },
		download: body.download,
		patch: parseBuildPatch(body.patch, fromVersion),
	};
}

function parseBuildPatch(patch: unknown, fromVersion: string | undefined): BuildPatch | undefined {
	if (!isRecord(patch) || patch.format !== "file") return undefined;
	if (!isSha256(patch.from_sha256) || !isSize(patch.size) || !isSha256(patch.sha256) || !isHttpsUrl(patch.url)) {
		return undefined;
	}
	return { fromSha256: patch.from_sha256, fromVersion, size: patch.size, sha256: patch.sha256, url: patch.url };
}

/** Which build to ask for: the newest on a channel, or one exact version. */
export type BuildSelector = { channel: UpdateChannel } | { version: string };

export interface FetchBuildOptions {
	/** Defaults to {@link OMP_BUILD}. */
	product?: BuildProduct;
	/** Installed version to ask a patch from (`from_version`). */
	fromVersion?: string;
	timeoutMs?: number;
	fetchImpl?: Fetch;
	/** Defaults to {@link currentBuildHost}. */
	host?: BuildHost;
}

/** Disabled in kcode offline/intranet build. */
export async function fetchBuild(_selector: BuildSelector, _options: FetchBuildOptions = {}): Promise<BuildAnswer> {
	throw new Error("Online update checks are disabled in kcode offline/intranet build.");
}

/**
 * Bind an unsigned `answer` to its verified `manifest`: same product and version,
 * the channel or exact version asked for, and this host's file. The returned
 * answer's file size and SHA-256 are the manifest's; only the download and patch
 * locations still come from the service, and both are checked against them.
 */
export function applyBuildManifest(
	answer: BuildAnswer,
	manifest: BuildManifest,
	product: BuildProduct,
	host: BuildHost,
	selector: BuildSelector,
): BuildAnswer {
	if (manifest.product !== product.id) throw new Error(`manifest is for ${manifest.product}, not ${product.id}`);
	if (manifest.version !== answer.version) {
		throw new Error(`manifest is for version ${manifest.version}, not the answered ${answer.version}`);
	}
	if ("version" in selector && manifest.version !== selector.version) {
		throw new Error(`manifest is for version ${manifest.version}, not the requested ${selector.version}`);
	}
	// A canary request may be answered with a newer stable build; never the reverse.
	if ("channel" in selector && selector.channel === "stable" && manifest.channel !== "stable") {
		throw new Error(`manifest is for the ${manifest.channel} channel, not stable`);
	}
	const fileName = product.fileName(host, manifest.version);
	const file = manifest.files.find(entry => entry.name === fileName && entry.target === host.target);
	if (!file) throw new Error(`manifest lists no ${fileName} for ${host.target}`);
	// A patch at least as large as the file saves nothing and only feeds the patcher more untrusted input.
	const patch = answer.patch && answer.patch.size < file.size ? answer.patch : undefined;
	return { ...answer, file: { name: file.name, size: file.size, sha256: file.sha256 }, patch };
}

export interface BuildFileDownloadOptions {
	url: string;
	targetPath: string;
	/** Size the build service answered for the file. */
	size: number;
	/** Lowercase hex SHA-256 the build service answered for the file. */
	sha256: string;
	fetchImpl?: Fetch;
	/** Bytes received so far, after each chunk. */
	onProgress?: (received: number) => void;
}

/** Disabled in kcode offline/intranet build. */
export async function downloadBuildFile(_options: BuildFileDownloadOptions): Promise<void> {
	throw new Error("Online update downloads are disabled in kcode offline/intranet build.");
}
