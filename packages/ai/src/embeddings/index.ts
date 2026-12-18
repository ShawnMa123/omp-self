import type { Api, Model } from "@oh-my-pi/pi-catalog/types";
import * as AIError from "../error";
import type { EmbeddingRequest, EmbeddingResult } from "./types";

export * from "./types";

export interface EmbeddingOptions {
	apiKey?: string;
	signal?: AbortSignal;
	headers?: Record<string, string>;
}

export function embed(
	model: Model<Api>,
	_request: EmbeddingRequest,
	_options?: EmbeddingOptions,
): Promise<EmbeddingResult> {
	return Promise.reject(new AIError.ConfigurationError(`Embeddings are disabled: ${model.api}`));
}
