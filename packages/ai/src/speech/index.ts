import type { Api, Model } from "@oh-my-pi/pi-catalog/types";
import * as AIError from "../error";
import type { SpeechOptions, SpeechRequest, SpeechResult } from "./types";

export * from "./types";

export const SPEECH_APIS = [] as const;
export type SpeechApi = (typeof SPEECH_APIS)[number];

export function isSpeechApi(_api: Api): _api is SpeechApi {
	return false;
}

export function speechModelSupportsFormat(_model: Model<Api>, _format: string): boolean {
	return false;
}

export function synthesizeSpeech(
	model: Model<Api>,
	_request: SpeechRequest,
	_options?: SpeechOptions,
): Promise<SpeechResult> {
	return Promise.reject(new AIError.ConfigurationError(`Speech synthesis is disabled: ${model.api}`));
}
