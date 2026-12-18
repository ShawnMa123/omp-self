import type { Api, Model } from "@oh-my-pi/pi-catalog/types";
import * as AIError from "../error";
import type { VideoContent, VideoGenerationRequest, VideoJob } from "./types";

export * from "./types";

export interface VideoOptions {
	apiKey?: string;
	signal?: AbortSignal;
	headers?: Record<string, string>;
}

export function submitVideo(
	model: Model<Api>,
	_request: VideoGenerationRequest,
	_options?: VideoOptions,
): Promise<VideoJob> {
	return Promise.reject(new AIError.ConfigurationError(`Video generation is disabled: ${model.api}`));
}

export function pollVideo(model: Model<Api>, _jobId: string, _options?: VideoOptions): Promise<VideoJob> {
	return Promise.reject(new AIError.ConfigurationError(`Video generation is disabled: ${model.api}`));
}

export function downloadVideo(model: Model<Api>, _job: VideoJob, _options?: VideoOptions): Promise<VideoContent> {
	return Promise.reject(new AIError.ConfigurationError(`Video generation is disabled: ${model.api}`));
}
