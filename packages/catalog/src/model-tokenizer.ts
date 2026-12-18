import type { ModelTokenizer } from "./types";

/**
 * Resolve the local raw-text BPE counter for a model id.
 */
export function resolveModelTokenizer(_modelId: string, _provider = ""): ModelTokenizer {
	return "o200k";
}
