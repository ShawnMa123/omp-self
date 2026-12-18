import { Effort, STANDARD_EFFORTS, type StandardEffort } from "./effort";
import type { Api, Model, ModelSpec, ThinkingConfig } from "./types";

export const DEFAULT_THINKING_BUDGETS: Readonly<Record<StandardEffort, number>> = {
	minimal: 1024,
	low: 4096,
	medium: 8192,
	high: 16384,
	xhigh: 24575,
	max: 32768,
};

type ApiModel<TApi extends Api = Api> = ModelSpec<TApi> | Model<TApi>;

export function getSupportedEfforts<TApi extends Api>(model: ApiModel<TApi>): readonly Effort[] {
	if (!model.reasoning) {
		return [];
	}
	return model.thinking?.efforts ?? [];
}

function isDepth(effort: Effort): effort is StandardEffort {
	return effort !== Effort.Persistent;
}

export function getSupportedStandardEfforts<TApi extends Api>(model: ApiModel<TApi>): readonly StandardEffort[] {
	const efforts = getSupportedEfforts(model);
	return efforts.every(isDepth) ? efforts : efforts.filter(isDepth);
}

export function withoutUnverifiedThinking<T extends { reasoning?: boolean; thinking?: ThinkingConfig }>(model: T): T {
	if (!model.thinking?.unverified) return model;
	const { thinking: _derived, ...rest } = model;
	return { ...rest, reasoning: false } as T;
}

export function clampThinkingLevelForModel<TApi extends Api>(
	model: ApiModel<TApi> | undefined,
	requested: Effort | undefined,
): Effort | undefined {
	if (!model) {
		return requested;
	}
	if (!model.reasoning || requested === undefined) {
		return undefined;
	}

	const levels = getSupportedEfforts(model);
	if (levels.includes(requested)) {
		return requested;
	}

	if (requested === Effort.Persistent) {
		const fallback = model.thinking?.defaultLevel;
		return fallback !== undefined && levels.includes(fallback) ? fallback : undefined;
	}

	const effortMap = model.thinking?.effortMap;
	const aliased = effortMap?.[requested] as Effort | undefined;
	if (
		aliased !== undefined &&
		aliased !== Effort.Persistent &&
		levels.includes(aliased) &&
		(effortMap![aliased] ?? aliased) === aliased
	) {
		return aliased;
	}

	const requestedIndex = STANDARD_EFFORTS.indexOf(requested);
	if (requestedIndex === -1) {
		return undefined;
	}

	let clamped: Effort | undefined;
	for (const effort of levels) {
		if (effort === Effort.Persistent || STANDARD_EFFORTS.indexOf(effort) > requestedIndex) {
			break;
		}
		clamped = effort;
	}

	return clamped ?? minimumSupportedEffort(model);
}

export function requireSupportedEffort<TApi extends Api>(model: ApiModel<TApi>, effort: Effort): Effort {
	if (!model.reasoning) {
		throw new Error(`Model ${model.provider}/${model.id} does not support thinking`);
	}
	const levels = getSupportedEfforts(model);
	if (!levels.includes(effort)) {
		throw new Error(
			`Thinking effort ${effort} is not supported by ${model.provider}/${model.id}. Supported efforts: ${levels.join(", ")}`,
		);
	}
	return effort;
}

export function resolveWireModelId<TApi extends Api>(model: ApiModel<TApi>, effort: Effort | undefined): string {
	return model.thinking?.effortRouting?.[effort ?? "off"] ?? model.requestModelId ?? model.id;
}

export function minimumSupportedEffort<TApi extends Api>(model: ApiModel<TApi>): Effort | undefined {
	const efforts = model.thinking?.efforts;
	if (!efforts || efforts.length === 0) return undefined;
	for (const effort of STANDARD_EFFORTS) {
		if (efforts.includes(effort)) return effort;
	}
	return undefined;
}

export function defaultSupportedEffort<TApi extends Api>(model: ApiModel<TApi>): Effort | undefined {
	const routing = model.thinking?.effortRouting;
	const defaultWireId = model.requestModelId;
	if (routing !== undefined && defaultWireId !== undefined) {
		const efforts = model.thinking?.efforts;
		for (const effort of STANDARD_EFFORTS) {
			if (efforts?.includes(effort) && routing[effort] === defaultWireId) return effort;
		}
	}
	return minimumSupportedEffort(model);
}
