import type { ApiKey } from "../auth-retry";
import type { Api, FetchImpl, Model } from "@oh-my-pi/pi-catalog/types";
import * as AIError from "../error";
import type { TranscriptionRequest, TranscriptionResult } from "./types";

export * from "./types";

export interface TranscriptionOptions {
	apiKey?: ApiKey;
	signal?: AbortSignal;
	headers?: Record<string, string>;
	fetch?: FetchImpl;
}

export const TRANSCRIPTION_APIS = [] as const;
export type TranscriptionApi = (typeof TRANSCRIPTION_APIS)[number];

export function isTranscriptionApi(_api: Api): _api is TranscriptionApi {
	return false;
}

export function transcribeAudio(
	model: Model<Api>,
	_request: TranscriptionRequest,
	_options?: TranscriptionOptions,
): Promise<TranscriptionResult> {
	return Promise.reject(new AIError.ConfigurationError(`Audio transcription is disabled: ${model.api}`));
}
