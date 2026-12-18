import type { Api, Model, Usage } from "../types";
import type { ImageDetail } from "@oh-my-pi/pi-catalog/compat/image-tokenization";
import type { JudgeOptions, JudgmentGatewayRoute, JudgmentRequest, JudgmentResult, Questions } from "./types";

export type JudgmentApi = never;
export const TYPESAFE_PROVIDER = "gateway" as const;

export interface NativeJudge<T = unknown> {
	readonly label: string;
	readonly api: Api;
	readonly provider: string;
	readonly supportsImages?: boolean;
	effectiveImageDetail(detail?: ImageDetail): ImageDetail;
	judge<Q extends Questions = Questions>(
		request: JudgmentRequest<Q>,
		options?: JudgeOptions & {
			priceUsage?: (usage: Usage, route?: JudgmentGatewayRoute) => unknown;
			onPartialUsage?: (usage: Usage) => void;
		},
	): Promise<JudgmentResult<Q>>;
	readonly kind?: T;
}

export function isJudgmentApi(_api: Api): _api is JudgmentApi {
	return false;
}

export function supportsNativeJudgment(_model: Model<Api>): boolean {
	return false;
}

export function checkBoxQuestions(_request: unknown): void {}

export function createNativeJudge(model: Model<Api>, _options?: Record<string, unknown>): NativeJudge {
	return {
		label: `${model.provider}/${model.id}`,
		api: model.api,
		provider: model.provider,
		supportsImages: false,
		effectiveImageDetail: detail => detail ?? "auto",
		judge: async () => {
			throw new Error("Native judgment APIs are disabled in offline build.");
		},
	};
}

export function isGatewayCredentialsExhausted(_error: unknown): boolean {
	return false;
}

export function judgmentImagesWithin(_images: readonly unknown[], _bounds?: unknown): boolean {
	return true;
}

export function nativeJudgmentImageBounds(
	_model: Model<Api>,
): { maxCount: number; maxBytes: number; maxTotalBytes: number; maxTotalPatches?: number } | undefined {
	return undefined;
}

export function nativeJudgmentSupportsBoxes(_model: Model<Api>): boolean {
	return false;
}

export function nativeJudgmentSupportsImages(_model: Model<Api>): boolean {
	return false;
}

export function judgeNative(
	_model: Model<Api>,
	_request: JudgmentRequest,
	_options?: JudgeOptions,
): Promise<JudgmentResult> {
	return Promise.reject(new Error("Native judgment APIs are disabled in offline build."));
}
