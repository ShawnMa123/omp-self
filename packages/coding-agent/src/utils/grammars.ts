import { type WasmGrammarInfo, type WasmGrammarQuery, wasmGrammarFor } from "@oh-my-pi/pi-natives";
import { getNativeGrammarsDir } from "@oh-my-pi/pi-utils";

/**
 * On-demand remote WASM tree-sitter grammar downloads are disabled in kcode
 * offline/intranet builds. Built-in Rust tree-sitter grammars remain available
 * offline without network access.
 */
export function installGrammar(_info: WasmGrammarInfo, _dir: string = getNativeGrammarsDir()): Promise<boolean> {
	return Promise.resolve(false);
}

/**
 * Returns `true` without network access for built-in, unknown, or already
 * installed languages; `false` for unloaded remote WASM grammars.
 */
export async function ensureGrammar(query: WasmGrammarQuery): Promise<boolean> {
	const info = wasmGrammarFor(query);
	if (!info || info.installed) return true;
	return installGrammar(info);
}

/** Never downloads remote grammars in offline mode. */
export async function ensureGrammars(languages: readonly string[]): Promise<boolean> {
	const installed = await Promise.all(
		languages.map(lang => {
			const info = wasmGrammarFor({ lang });
			if (!info) return false;
			return info.installed || installGrammar(info);
		}),
	);
	return installed.includes(true);
}

/**
 * Run an idempotent native AST call without downloading remote grammars.
 */
export async function rerunWithGrammars<T extends { missingGrammars?: string[] }>(run: () => Promise<T>): Promise<T> {
	return run();
}

/** Tool-output note for languages whose files were skipped because their grammar is not bundled. */
export function missingGrammarsNote(languages: readonly string[]): string {
	return `Skipped ${languages.join(", ")} files: grammar is not bundled in offline build; results exclude them.`;
}
