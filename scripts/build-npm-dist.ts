#!/usr/bin/env bun

import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import * as zlib from "node:zlib";
import { $ } from "bun";

const repoRoot = path.resolve(import.meta.dir, "..");
const codingAgentDistDir = path.join(repoRoot, "packages", "coding-agent", "dist");
const nativesDir = path.join(repoRoot, "packages", "natives", "native");
const outRoot = path.join(repoRoot, "dist-npm");

interface CliOptions {
	version: string;
	publish: boolean;
	registry: string;
	access: string;
}

interface LeafSpec {
	readonly id: "win32-x64" | "linux-x64";
	readonly pkgName: string;
	readonly dirName: string;
	readonly os: readonly string[];
	readonly cpu: readonly string[];
	readonly srcBinary: string;
	readonly destBinRel: string;
	readonly nativeAddon: string;
}

const LEAF_SPECS: readonly LeafSpec[] = [
	{
		id: "win32-x64",
		pkgName: "@shawnma123/kcode-win32-x64",
		dirName: "kcode-win32-x64",
		os: ["win32"],
		cpu: ["x64"],
		srcBinary: path.join(codingAgentDistDir, "kcode-win32-x64.exe"),
		destBinRel: "bin/kcode.exe",
		nativeAddon: path.join(nativesDir, "pi_natives.win32-x64.node"),
	},
	{
		id: "linux-x64",
		pkgName: "@shawnma123/kcode-linux-x64",
		dirName: "kcode-linux-x64",
		os: ["linux"],
		cpu: ["x64"],
		srcBinary: path.join(codingAgentDistDir, "kcode-linux-x64"),
		destBinRel: "bin/kcode",
		nativeAddon: path.join(nativesDir, "pi_natives.linux-x64.node"),
	},
];

function parseCliArgs(argv: readonly string[]): CliOptions {
	const opts: CliOptions = {
		version: "0.1.0",
		publish: false,
		registry: "https://registry.npmjs.org",
		access: "public",
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--publish") {
			opts.publish = true;
		} else if (arg === "--version" && argv[i + 1]) {
			opts.version = argv[++i]!;
		} else if (arg.startsWith("--version=")) {
			opts.version = arg.slice("--version=".length);
		} else if (arg === "--registry" && argv[i + 1]) {
			opts.registry = argv[++i]!;
		} else if (arg.startsWith("--registry=")) {
			opts.registry = arg.slice("--registry=".length);
		} else if (arg === "--access" && argv[i + 1]) {
			opts.access = argv[++i]!;
		} else if (arg.startsWith("--access=")) {
			opts.access = arg.slice("--access=".length);
		}
	}
	return opts;
}

const CLI_WRAPPER_CJS = `#!/usr/bin/env node
"use strict";

const { spawnSync } = require("node:child_process");
const path = require("node:path");

const PLATFORMS = {
	"win32-x64": { pkg: "@shawnma123/kcode-win32-x64", bin: "bin/kcode.exe" },
	"linux-x64": { pkg: "@shawnma123/kcode-linux-x64", bin: "bin/kcode" },
};

const key = \`\${process.platform}-\${process.arch}\`;
const target = PLATFORMS[key];
if (!target) {
	console.error(\`Unsupported platform: \${key}\`);
	process.exit(1);
}

let binPath;
try {
	const pkgDir = path.dirname(require.resolve(\`\${target.pkg}/package.json\`));
	binPath = path.join(pkgDir, target.bin);
} catch {
	console.error(
		\`Platform binary package "\${target.pkg}" is not installed.\\n\` +
			\`Try reinstalling: npm install -g @shawnma123/kcode\`,
	);
	process.exit(1);
}

const result = spawnSync(binPath, process.argv.slice(2), {
	stdio: "inherit",
	windowsHide: false,
});

if (result.error) {
	console.error(\`Failed to launch \${binPath}: \${result.error.message}\`);
	process.exit(1);
}
process.exit(result.status ?? 1);
`;

const WRAPPER_README = `# @shawnma123/kcode

Lightweight, offline-first enterprise intranet coding agent CLI with native LiteLLM (\`/v1/chat/completions\` + \`/v1/responses\`) support and a built-in egress firewall.

## Installation (Windows 11 / Linux — Zero \`postinstall\`)

\`\`\`powershell
npm install -g @shawnma123/kcode --ignore-scripts
kcode --version
kcode --help
\`\`\`

## Quick Start with Local / Intranet LiteLLM

\`\`\`powershell
$env:LITELLM_BASE_URL = "http://127.0.0.1:4000/v1"
$env:LITELLM_API_KEY  = "sk-your-litellm-key"
kcode models list
kcode -p "Summarize this repository in one sentence"
\`\`\`

Or configure \`%USERPROFILE%\\.kcode\\agent\\models.yml\` (Linux: \`~/.kcode/agent/models.yml\`):

\`\`\`yaml
providers:
  litellm:
    baseUrl: http://127.0.0.1:4000/v1
    apiKey: sk-your-litellm-key
    api: openai-completions
    models:
      - id: my-chat-model
        api: openai-completions
        contextWindow: 128000
        maxTokens: 8192
      - id: my-responses-model
        api: openai-responses
        contextWindow: 128000
        maxTokens: 8192
\`\`\`

## Intranet Egress Firewall

By default, \`kcode\` only allows outbound HTTP/HTTPS requests to loopback (\`localhost\`, \`127.0.0.0/8\`, \`::1\`), RFC1918 private networks (\`10.0.0.0/8\`, \`172.16.0.0/12\`, \`192.168.0.0/16\`), and hosts configured via \`LITELLM_BASE_URL\`, \`KCODE_BASE_URL\`, \`KCODE_ALLOWED_HOSTS\`, or \`models.yml\`.
`;

function formatSize(bytes: number): string {
	const mb = bytes / (1024 * 1024);
	return `${mb.toFixed(2)} MB (${bytes.toLocaleString("en-US")} B)`;
}

async function fileSizeIfExists(filePath: string): Promise<number | null> {
	try {
		return (await fs.stat(filePath)).size;
	} catch {
		return null;
	}
}

async function readLicenseText(): Promise<string> {
	try {
		return await Bun.file(path.join(repoRoot, "LICENSE")).text();
	} catch {
		return "MIT License\n\nCopyright (c) ShawnMa123\n";
	}
}

async function npmPack(pkgDir: string): Promise<string> {
	const proc = await $`npm pack --pack-destination ${outRoot}`.cwd(pkgDir).quiet().nothrow();
	if (proc.exitCode !== 0) {
		throw new Error(`npm pack failed in ${pkgDir}:\n${proc.stderr.toString("utf-8")}`);
	}
	const lines = proc.stdout.toString("utf-8").trim().split(/\r?\n/).filter(Boolean);
	const tarballName = lines.at(-1);
	if (!tarballName) {
		throw new Error(`npm pack in ${pkgDir} did not print a tarball name`);
	}
	const tgzPath = path.join(outRoot, tarballName);
	// Recompress with zlib level 9 (max deflate compression, cross-platform) for smaller npm tarballs.
	const tmpGz = `${tgzPath}.max.gz`;
	try {
		await pipeline(
			fsSync.createReadStream(tgzPath),
			zlib.createGunzip(),
			zlib.createGzip({ level: zlib.constants.Z_BEST_COMPRESSION }),
			fsSync.createWriteStream(tmpGz),
		);
		const [origStat, nextStat] = await Promise.all([fs.stat(tgzPath), fs.stat(tmpGz)]);
		if (nextStat.size < origStat.size) {
			await fs.rename(tmpGz, tgzPath);
		} else {
			await fs.unlink(tmpGz).catch(() => {});
		}
	} catch {
		await fs.unlink(tmpGz).catch(() => {});
	}
	return tgzPath;
}

async function main(): Promise<void> {
	const opts = parseCliArgs(process.argv.slice(2));
	const licenseText = await readLicenseText();

	await fs.rm(outRoot, { recursive: true, force: true });
	await fs.mkdir(outRoot, { recursive: true });

	const builtLeaves: Array<{
		spec: LeafSpec;
		dir: string;
		tgz: string;
		binSize: number;
		nodeSize: number | null;
		tgzSize: number;
	}> = [];

	for (const spec of LEAF_SPECS) {
		const binSize = await fileSizeIfExists(spec.srcBinary);
		if (binSize === null) {
			console.log(`Skipping ${spec.pkgName} (binary not found at ${spec.srcBinary})`);
			continue;
		}
		const leafDir = path.join(outRoot, spec.dirName);
		const destBin = path.join(leafDir, spec.destBinRel);
		await fs.mkdir(path.dirname(destBin), { recursive: true });
		await fs.copyFile(spec.srcBinary, destBin);
		if (spec.id !== "win32-x64") {
			await fs.chmod(destBin, 0o755);
		}
		await Bun.write(path.join(leafDir, "LICENSE"), licenseText);
		const leafPkg = {
			name: spec.pkgName,
			version: opts.version,
			description: `Platform binary (${spec.id}) for @shawnma123/kcode`,
			license: "MIT",
			author: "ShawnMa123",
			os: spec.os,
			cpu: spec.cpu,
			files: ["bin", "LICENSE"],
		};
		await Bun.write(path.join(leafDir, "package.json"), `${JSON.stringify(leafPkg, null, 2)}\n`);
		const tgz = await npmPack(leafDir);
		const tgzSize = (await fs.stat(tgz)).size;
		const nodeSize = await fileSizeIfExists(spec.nativeAddon);
		builtLeaves.push({ spec, dir: leafDir, tgz, binSize, nodeSize, tgzSize });
	}

	if (builtLeaves.length === 0) {
		throw new Error(`No compiled kcode binaries found in ${codingAgentDistDir}`);
	}

	// Build main wrapper package (@shawnma123/kcode) with zero postinstall scripts
	const wrapperDir = path.join(outRoot, "kcode");
	await fs.mkdir(path.join(wrapperDir, "bin"), { recursive: true });
	const wrapperBin = path.join(wrapperDir, "bin", "cli.cjs");
	await Bun.write(wrapperBin, CLI_WRAPPER_CJS);
	await fs.chmod(wrapperBin, 0o755);
	await Bun.write(path.join(wrapperDir, "README.md"), WRAPPER_README);
	await Bun.write(path.join(wrapperDir, "LICENSE"), licenseText);

	const optionalDependencies: Record<string, string> = {};
	for (const spec of LEAF_SPECS) {
		optionalDependencies[spec.pkgName] = opts.version;
	}
	const wrapperPkg = {
		name: "@shawnma123/kcode",
		version: opts.version,
		description: "kcode offline/intranet coding agent CLI with native LiteLLM support",
		license: "MIT",
		author: "ShawnMa123",
		bin: {
			kcode: "bin/cli.cjs",
		},
		files: ["bin/cli.cjs", "README.md", "LICENSE"],
		engines: {
			node: ">=18",
		},
		optionalDependencies,
	};
	await Bun.write(path.join(wrapperDir, "package.json"), `${JSON.stringify(wrapperPkg, null, 2)}\n`);
	const wrapperTgz = await npmPack(wrapperDir);
	const wrapperTgzSize = (await fs.stat(wrapperTgz)).size;

	console.log("\n=== kcode npm Distribution Artifact Size Report ===");
	for (const leaf of builtLeaves) {
		console.log(`Target: ${leaf.spec.id} (${leaf.spec.pkgName}@${opts.version})`);
		if (leaf.nodeSize !== null) {
			console.log(`  .node addon : ${formatSize(leaf.nodeSize)} (${path.basename(leaf.spec.nativeAddon)})`);
		}
		console.log(`  executable  : ${formatSize(leaf.binSize)} (${path.basename(leaf.spec.srcBinary)})`);
		console.log(`  npm tarball : ${formatSize(leaf.tgzSize)} (${path.basename(leaf.tgz)})`);
	}
	console.log(`Main wrapper  : @shawnma123/kcode@${opts.version}`);
	console.log(`  npm tarball : ${formatSize(wrapperTgzSize)} (${path.basename(wrapperTgz)})`);

	if (opts.publish) {
		// Strictly publish platform leaf packages BEFORE the main wrapper package.
		for (const leaf of builtLeaves) {
			console.log(`Publishing leaf package ${path.basename(leaf.tgz)} to ${opts.registry}…`);
			const res = await $`npm publish ${leaf.tgz} --registry ${opts.registry} --access ${opts.access}`.nothrow();
			if (res.exitCode !== 0) {
				throw new Error(`Failed to publish ${leaf.spec.pkgName} (exit ${res.exitCode})`);
			}
		}
		console.log(`Publishing main package ${path.basename(wrapperTgz)} to ${opts.registry}…`);
		const res = await $`npm publish ${wrapperTgz} --registry ${opts.registry} --access ${opts.access}`.nothrow();
		if (res.exitCode !== 0) {
			throw new Error(`Failed to publish @shawnma123/kcode (exit ${res.exitCode})`);
		}
		console.log("All packages published successfully.");
	}
}

if (import.meta.main) {
	await main();
}
