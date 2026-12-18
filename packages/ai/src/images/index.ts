import type { Api, Model } from "@oh-my-pi/pi-catalog/types";
import * as AIError from "../error";
import type { ImageGenerationOptions, ImageGenerationRequest, ImageGenerationResult } from "./types";

export * from "./types";

export function isImageGenerationApi(_api: Api): boolean {
	return false;
}

export function generateImage(
	model: Model<Api>,
	_request: ImageGenerationRequest,
	_options?: ImageGenerationOptions,
): Promise<ImageGenerationResult> {
	return Promise.reject(new AIError.ConfigurationError(`Image generation is disabled: ${model.api}`));
}
