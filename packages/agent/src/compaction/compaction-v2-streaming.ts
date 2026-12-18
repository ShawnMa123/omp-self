import type { Model } from "@oh-my-pi/pi-ai";

export const V2_RETAINED_MESSAGE_TOKEN_BUDGET = 64_000;
export const V2_COMPACTION_MAX_RETRIES = 2;
export const V2_COMPACTION_TIMEOUT_MS = 300_000;

export interface ResponsesCompactionUsage {
	inputTokens: number;
	outputTokens: number;
	totalTokens: number;
	cachedInputTokens?: number;
	cacheWriteTokens?: number;
	reasoningOutputTokens?: number;
}

export interface CompactionV2PreserveData {
	provider: string;
	replacementHistory: Array<Record<string, unknown>>;
	usedTokens?: number;
}

export function getCompactionV2Endpoint(_model: Model): string | undefined {
	return undefined;
}

export function shouldUseCompactionV2Streaming(_model: Model): boolean {
	return false;
}

export function getCompactionV2PreserveData(
	_preserveData: Record<string, unknown> | undefined,
): CompactionV2PreserveData | undefined {
	return undefined;
}

export function remoteCompactionPolicyModel(model: Model): Model {
	return model;
}
