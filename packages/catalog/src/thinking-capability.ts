import { buildModel } from "./build";
import { resolveReasoningDisableMode } from "./compat/resolve";
import { type Effort, STANDARD_EFFORTS, type StandardEffort } from "./effort";
import {
	readCachedThinkingCapability,
	type ThinkingCapabilityCacheKey,
	writeCachedThinkingCapability,
} from "./model-cache";
import { toModelSpec } from "./provider-models/bundled-references";
import type { Api, ChatWireCompat, Model, ThinkingConfig, WireReasoningDisableMode } from "./types";

export type ThinkingProbeFormat = "standard" | "chat-template" | "responses" | "none";

export interface ThinkingProbeAttempt {
	format: ThinkingProbeFormat;
	effort?: Effort;
	accepted: boolean;
	observed: boolean;
}

export interface ThinkingEnableCapability {
	checkedAt: number;
	format: ThinkingProbeFormat;
	efforts: readonly Effort[];
	observed: boolean;
	attempts: readonly ThinkingProbeAttempt[];
	partial?: boolean;
}

export type ThinkingDisableMode = WireReasoningDisableMode | "none";

export interface ThinkingDisableAttempt {
	mode: WireReasoningDisableMode;
	accepted: boolean;
	observed: boolean;
}

export interface ThinkingDisableCapability {
	checkedAt: number;
	mode: ThinkingDisableMode;
	attempts: readonly ThinkingDisableAttempt[];
	partial?: boolean;
}

export interface ThinkingCapability {
	enable?: ThinkingEnableCapability;
	disable?: ThinkingDisableCapability;
}

type ProbeModel = Pick<Model, "provider" | "api" | "baseUrl" | "id" | "requestModelId">;
const DAY_MS = 24 * 60 * 60 * 1000;
const PARTIAL_RETRY_MS = 30 * 60 * 1000;
const MERGE_WRITE_ATTEMPTS = 3;

const DISABLE_MODES: Record<WireReasoningDisableMode, true> = {
	omit: true,
	"lowest-effort": true,
	"none-effort": true,
	"chat-template-thinking-false": true,
};

function isFresh(half: { checkedAt: number; partial?: boolean }, settledOnNone: boolean): boolean {
	const age = Date.now() - half.checkedAt;
	const maxAge = half.partial ? PARTIAL_RETRY_MS : settledOnNone ? DAY_MS : 30 * DAY_MS;
	return age >= 0 && age < maxAge;
}

function isFormat(value: unknown): value is ThinkingProbeFormat {
	return value === "standard" || value === "chat-template" || value === "responses" || value === "none";
}

function isEffort(value: unknown): value is StandardEffort {
	return STANDARD_EFFORTS.some(effort => effort === value);
}

function isDisableMode(value: unknown): value is WireReasoningDisableMode {
	return typeof value === "string" && Object.hasOwn(DISABLE_MODES, value);
}

function isEvidence(value: unknown): value is { accepted: boolean; observed: boolean } {
	return (
		typeof value === "object" &&
		value !== null &&
		"accepted" in value &&
		typeof value.accepted === "boolean" &&
		"observed" in value &&
		typeof value.observed === "boolean" &&
		(!value.observed || value.accepted)
	);
}

function isTimestamped(value: object): value is { checkedAt: number; partial?: boolean } {
	return (
		"checkedAt" in value &&
		typeof value.checkedAt === "number" &&
		Number.isSafeInteger(value.checkedAt) &&
		value.checkedAt >= 0 &&
		(!("partial" in value) || value.partial === undefined || typeof value.partial === "boolean")
	);
}

function isAttempt(value: unknown): value is ThinkingProbeAttempt {
	return (
		isEvidence(value) &&
		"format" in value &&
		isFormat(value.format) &&
		(!("effort" in value) || value.effort === undefined || isEffort(value.effort))
	);
}

function isEnableCapability(value: unknown): value is ThinkingEnableCapability {
	if (typeof value !== "object" || value === null || !isTimestamped(value)) return false;
	if (!("format" in value) || !isFormat(value.format)) return false;
	if (!("observed" in value) || typeof value.observed !== "boolean") return false;
	if (!("efforts" in value) || !Array.isArray(value.efforts) || !value.efforts.every(isEffort)) return false;
	let previous = -1;
	for (const effort of value.efforts) {
		const index = STANDARD_EFFORTS.indexOf(effort);
		if (index <= previous) return false;
		previous = index;
	}
	if (value.format === "none" ? value.efforts.length !== 0 : value.efforts.length === 0) return false;
	return "attempts" in value && Array.isArray(value.attempts) && value.attempts.every(isAttempt);
}

function isDisableCapability(value: unknown): value is ThinkingDisableCapability {
	if (typeof value !== "object" || value === null || !isTimestamped(value)) return false;
	if (!("mode" in value) || (value.mode !== "none" && !isDisableMode(value.mode))) return false;
	return (
		"attempts" in value &&
		Array.isArray(value.attempts) &&
		value.attempts.every(attempt => isEvidence(attempt) && "mode" in attempt && isDisableMode(attempt.mode))
	);
}

function isCapability(value: unknown): value is ThinkingCapability {
	if (typeof value !== "object" || value === null) return false;
	const enable = "enable" in value ? value.enable : undefined;
	const disable = "disable" in value ? value.disable : undefined;
	if (enable === undefined && disable === undefined) return false;
	return (
		(enable === undefined || isEnableCapability(enable)) && (disable === undefined || isDisableCapability(disable))
	);
}

function freshHalves(capability: ThinkingCapability): ThinkingCapability | undefined {
	const { enable, disable } = capability;
	const freshEnable = enable !== undefined && isFresh(enable, enable.format === "none");
	const freshDisable = disable !== undefined && isFresh(disable, disable.mode === "none");
	if (freshEnable && (freshDisable || disable === undefined)) return capability;
	if (!freshEnable && !freshDisable) return undefined;
	return freshEnable ? { enable } : { disable };
}

function cacheKey(model: ProbeModel): ThinkingCapabilityCacheKey | undefined {
	try {
		const endpoint = new URL(model.baseUrl);
		endpoint.username = "";
		endpoint.password = "";
		endpoint.search = "";
		endpoint.hash = "";
		return {
			provider: model.provider,
			api: model.api,
			endpoint: endpoint.toString().replace(/\/+$/, ""),
			wireModelId: model.requestModelId ?? model.id,
		};
	} catch {
		return undefined;
	}
}

function freshCapability(serialized: string): ThinkingCapability | undefined {
	try {
		const value: unknown = JSON.parse(serialized);
		if (isEnableCapability(value)) return freshHalves({ enable: value });
		return isCapability(value) ? freshHalves(value) : undefined;
	} catch {
		return undefined;
	}
}

function mergeHalf<T extends { partial?: boolean }>(stored: T | undefined, incoming: T | undefined): T | undefined {
	if (incoming === undefined || (incoming.partial && stored !== undefined && !stored.partial)) return stored;
	return incoming;
}

function merge(stored: ThinkingCapability | undefined, incoming: ThinkingCapability): ThinkingCapability {
	const enable = mergeHalf(stored?.enable, incoming.enable);
	const disable = mergeHalf(stored?.disable, incoming.disable);
	return { ...(enable && { enable }), ...(disable && { disable }) };
}

export function readThinkingCapability(model: ProbeModel, dbPath?: string): ThinkingCapability | undefined {
	const key = cacheKey(model);
	if (!key) return undefined;
	const serialized = readCachedThinkingCapability(key, dbPath);
	return serialized === undefined ? undefined : freshCapability(serialized);
}

export function writeThinkingCapability(
	model: ProbeModel,
	capability: ThinkingCapability,
	dbPath?: string,
): ThinkingCapability {
	const key = cacheKey(model);
	if (!key || !isCapability(capability)) return capability;
	let merged = capability;
	for (let attempt = 0; attempt < MERGE_WRITE_ATTEMPTS; attempt++) {
		const serialized = readCachedThinkingCapability(key, dbPath);
		const stored = serialized === undefined ? undefined : freshCapability(serialized);
		merged = merge(stored, capability);
		if (merged.enable === stored?.enable && merged.disable === stored?.disable) return merged;
		let raced = false;
		writeCachedThinkingCapability(key, JSON.stringify(merged), dbPath, {
			keep: current => {
				raced = current !== serialized;
				return raced;
			},
		});
		if (!raced) return merged;
	}
	return merged;
}

function wireOverrides(
	enable: ThinkingEnableCapability,
	ladderKnown: boolean,
	resolvedFormat: string | undefined,
): ChatWireCompat | undefined {
	const format = enable.format;
	if (format === "none") {
		return {
			supportsReasoningParams: false,
			supportsReasoningEffort: false,
			omitReasoningEffort: true,
			reasoningDisableMode: "omit",
			trustExplicitThinkingOnly: true,
		};
	}
	let reasoningEffortMap: Partial<Record<Effort, string>> | undefined;
	if (!ladderKnown) {
		reasoningEffortMap = {};
		for (const effort of enable.efforts) reasoningEffortMap[effort] = effort;
	}
	if (format === "responses") {
		return {
			supportsReasoningParams: true,
			supportsReasoningEffort: true,
			omitReasoningEffort: false,
			...(reasoningEffortMap && { reasoningEffortMap }),
		};
	}
	if (format !== "standard" && format !== "chat-template") return undefined;
	const reasoningDisableMode = !ladderKnown
		? format === "standard"
			? "omit"
			: resolveReasoningDisableMode(format)
		: format === resolvedFormat
			? undefined
			: resolveReasoningDisableMode(format);
	return {
		thinkingFormat: format,
		...(reasoningDisableMode && { reasoningDisableMode }),
		supportsReasoningParams: true,
		supportsReasoningEffort: true,
		omitReasoningEffort: false,
		...(reasoningEffortMap && { reasoningEffortMap }),
	};
}

function enableOverrides(
	model: Model<Api>,
	enable: ThinkingEnableCapability,
	ladderKnown: boolean,
): ChatWireCompat | undefined {
	if (model.api === "chat-wire" || model.api === "responses-wire") {
		const compat = model.compat;
		const resolvedFormat =
			ladderKnown && compat !== undefined && "thinkingFormat" in compat ? compat.thinkingFormat : undefined;
		return wireOverrides(enable, ladderKnown, resolvedFormat);
	}
	return undefined;
}

function learnedThinking(enable: ThinkingEnableCapability): ThinkingConfig | undefined {
	if (enable.format === "none") return undefined;
	const effortMap: Partial<Record<Effort, string>> = {};
	for (const effort of enable.efforts) effortMap[effort] = effort;
	return { mode: "effort", efforts: enable.efforts, effortMap };
}

function acceptedLadder(
	thinking: ThinkingConfig,
	enable: ThinkingEnableCapability,
	compat: ChatWireCompat | undefined,
): ThinkingConfig {
	if (compat && compat.omitReasoningEffort) return thinking;
	const efforts = thinking.efforts.filter(effort => enable.efforts.includes(effort));
	return efforts.length === 0 || efforts.length === thinking.efforts.length ? thinking : { ...thinking, efforts };
}

export function applyThinkingCapability<TApi extends Api>(
	model: Model<TApi>,
	capability: ThinkingCapability,
): Model<TApi> {
	const current = model.thinking;
	if (!current || (!current.unverified && !current.dialectUnverified) || !isCapability(capability)) return model;
	const { enable, disable } = capability;
	const ladderKnown = current.unverified !== true;
	const disableMode = model.api === "chat-wire" ? disable?.mode : undefined;
	const off: ChatWireCompat | undefined =
		disableMode === undefined || disableMode === "none" ? undefined : { reasoningDisableMode: disableMode };
	if (enable === undefined && (!ladderKnown || off === undefined)) return model;
	const spec = toModelSpec(model);
	const overrides = enable === undefined ? undefined : enableOverrides(model, enable, ladderKnown);
	const compat = overrides || off ? Object.assign({}, spec.compat, overrides, off) : spec.compat;
	let thinking: ThinkingConfig | undefined;
	let built: Model<TApi>;
	if (enable !== undefined && (!ladderKnown || enable.format === "none")) {
		thinking = learnedThinking(enable);
		built = buildModel<TApi>({ ...spec, reasoning: enable.format !== "none" || enable.observed, thinking, compat });
	} else {
		built = buildModel<TApi>({ ...spec, compat });
		thinking = enable === undefined ? current : acceptedLadder(current, enable, overrides);
	}
	if (thinking === undefined || !current.dialectUnverified) return { ...built, thinking };
	const { unverified: _, ...learned } = thinking;
	return { ...built, thinking: { ...learned, dialectUnverified: true } };
}

export function withThinkingCapability<TApi extends Api>(model: Model<TApi>, dbPath?: string): Model<TApi> {
	if (!model.thinking?.unverified && !model.thinking?.dialectUnverified) return model;
	const capability = readThinkingCapability(model, dbPath);
	if (capability === undefined) return model;
	const enable = capability.enable?.partial ? undefined : capability.enable;
	const disable = capability.disable?.partial ? undefined : capability.disable;
	if (enable === undefined && disable === undefined) return model;
	return applyThinkingCapability(model, { ...(enable && { enable }), ...(disable && { disable }) });
}
