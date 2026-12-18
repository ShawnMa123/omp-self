import type { Api, Model } from "@oh-my-pi/pi-catalog/types";
import * as AIError from "../error";
import type { RerankRequest, RerankResult } from "./types";

export * from "./types";

export interface RerankOptions {
	apiKey?: string;
	signal?: AbortSignal;
	headers?: Record<string, string>;
}

export function rerank(model: Model<Api>, _request: RerankRequest, _options?: RerankOptions): Promise<RerankResult> {
	return Promise.reject(new AIError.ConfigurationError(`Reranking is disabled: ${model.api}`));
}
