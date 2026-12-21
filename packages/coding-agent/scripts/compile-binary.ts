import * as path from "node:path";
// Deep import: the pi-utils barrel loads the host native addon, which is
// absent on cross-compiling release runners.
import { BRAND } from "@oh-my-pi/pi-utils/brand";
import { VERSION } from "@oh-my-pi/pi-utils/dirs";
import { embeddedAddonFiles, type NativeEmbedTarget } from "../../natives/scripts/embed-native";
import { buildDocsIndexPayload } from "./generate-docs-index";
import { createJsonParsePlugin } from "./json-parse-plugin";
import { createLegacyPiVirtualModulePlugin } from "./legacy-pi-virtual-module";
import { brandWindowsExecutable, type WindowsBranding } from "./windows-branding";

/** External runtime dependencies excluded from compiled binaries. */
export const COMPILED_EXTERNAL_DEPENDENCIES: readonly string[] = Object.freeze([]);

/** Inputs shared by local and release coding-agent binary builds. */
export interface CodingAgentCompileOptions {
	/** Absolute repository root used for package resolution. */
	readonly repoRoot: string;
	/** Absolute CLI entrypoint. */
	readonly entrypoint: string;
	/** Absolute standalone executable output path. */
	readonly outfile: string;
	/**
	 * Native addon target embedded for the runtime loader to extract; `null`
	 * compiles without one (probe builds that never load the addon).
	 */
	readonly native: NativeEmbedTarget | null;
	/** Optional cross-compilation runtime target. */
	readonly target?: Bun.Build.CompileTarget;
	/** Optional unmodified Bun executable used as the standalone runtime template. */
	readonly executablePath?: string;
	/** Match release builds that minify identifiers while retaining names. */
	readonly minifyIdentifiers?: boolean;
	/** Disable Bun's built-in Darwin signing before the caller re-signs. */
	readonly skipBuiltinCodesign?: boolean;
}

/** kcode's Windows executable identity, stamped over Bun's. */
function buildWindowsBranding(version: string): WindowsBranding {
	return {
		name: BRAND.appName,
		icon: path.join(import.meta.dir, "..", "assets", "kcode.ico"),
		title: BRAND.appName,
		publisher: BRAND.publisher,
		version,
		description: BRAND.description,
		copyright: `Copyright (c) ${BRAND.publisher}`,
	};
}

/**
 * Compile the coding-agent executable with its legacy Pi compatibility module
 * graph supplied by an in-memory build plugin rather than generated files.
 * Windows executables get omp's icon and version resources in place of Bun's.
 */
export async function compileCodingAgent(options: CodingAgentCompileOptions): Promise<void> {
	const buildVersion = Bun.env.KCODE_VERSION?.trim() || VERSION;
	const buildUserAgent = `${BRAND.userAgentPrefix}/${buildVersion}`;
	const previousCodesignSetting = Bun.env.BUN_NO_CODESIGN_MACHO_BINARY;
	if (options.skipBuiltinCodesign) {
		Bun.env.BUN_NO_CODESIGN_MACHO_BINARY = "1";
	}
	try {
		const output = await Bun.build({
			entrypoints: [options.entrypoint],
			root: options.repoRoot,
			external: [...COMPILED_EXTERNAL_DEPENDENCIES],
			files: {
				...(options.native ? await embeddedAddonFiles(options.native) : {}),
			},
			define: {
				"process.env.PI_COMPILED": JSON.stringify("true"),
				"process.env.PI_OFFLINE_LITE": JSON.stringify("true"),
				"process.env.KCODE_VERSION": JSON.stringify(buildVersion),
				"process.env.PI_DOCS_EMBED": JSON.stringify((await buildDocsIndexPayload()).payload),
			},
			// Default bytecode=false saves ~52 MB on standalone Windows/Linux binaries.
			// Set KCODE_COMPILE_BYTECODE=1 to opt in to bytecode embedding.
			format: "esm",
			bytecode: Bun.env.KCODE_COMPILE_BYTECODE === "1",
			splitting: true,
			// The legacy Pi registry lazily imports every exported module, so side-effect-only
			// modules (e.g. tui `painters/input.ts` and `widgets/input.ts`) become facade chunks
			// holding only identical imports of shared chunks: same content, same hash. Mirror
			// each source path so same-named modules in different directories never collide.
			naming: { chunk: "chunks/[dir]/[name]-[hash].[ext]" },
			minify: {
				whitespace: true,
				syntax: true,
				identifiers: options.minifyIdentifiers ?? true,
				keepNames: true,
			},
			plugins: [createJsonParsePlugin(), await createLegacyPiVirtualModulePlugin()],
			compile: {
				// Bun's process-wide fetch User-Agent default. Any explicit
				// provider fingerprint (MsgWire/Codex OAuth) still wins.
				execArgv: [`--user-agent=${buildUserAgent}`],
				...(options.executablePath
					? { executablePath: options.executablePath }
					: options.target
						? { target: options.target }
						: {}),
				outfile: options.outfile,
				autoloadBunfig: false,
				autoloadDotenv: false,
				autoloadTsconfig: false,
				autoloadPackageJson: false,
			},
			throw: false,
		});
		if (!output.success) {
			throw new Error(`Coding-agent binary bundle failed:\n${output.logs.map(log => log.message).join("\n")}`);
		}
		if (options.target ? options.target.startsWith("bun-windows") : process.platform === "win32") {
			await brandWindowsExecutable(output.outputs[0].path, buildWindowsBranding(buildVersion));
		}
	} finally {
		if (previousCodesignSetting === undefined) {
			delete Bun.env.BUN_NO_CODESIGN_MACHO_BINARY;
		} else {
			Bun.env.BUN_NO_CODESIGN_MACHO_BINARY = previousCodesignSetting;
		}
	}
}
