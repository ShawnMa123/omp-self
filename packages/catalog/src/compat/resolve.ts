import { Effort, STANDARD_EFFORTS } from "../effort";
import { hasLocalLoopbackBaseUrl } from "../hosts";
import {
	type Api,
	type CatalogPolicyInputs,
	type ChatWireCompat,
	type CompatOf,
	type Model,
	type ModelSpec,
	type ResolvedChatWireCompat,
	type ResolvedResponsesWireCompat,
	type ResolvedWireSharedCompat,
	SAMPLING_PARAMETER_NAMES,
	STANDARD_SAMPLING_PARAMETERS,
	type SamplingParameterName,
	type ThinkingConfig,
	type WireReasoningDisableMode,
	type WireReasoningFormat,
} from "../types";
import { applyCompatOverrides } from "./apply";
import { API_COMPAT_RECORDS } from "./axes";
import {
	catalogAxisProviders,
	hasModelScopedEffortsRule,
	resolveCascade,
	resolveCascadeCatalog,
	resolveCascadeCatalogAxis,
	resolveCascadeWireAxis,
} from "./cascade";
import { classifyModel } from "./taxonomy";
import type { ModelIdentity, RequestPolicy, ResolvedAxes, ResolveTarget } from "./types";

export interface ResolvedModelPolicy<TApi extends Api = Api> {
	identity: ModelIdentity;
	compat: CompatOf<TApi>;
	thinking: ThinkingConfig | undefined;
	catalog: Record<string, unknown>;
	request: RequestPolicy;
}

export interface ResolveRoute {
	upstream?: string;
}

function resolveRequestPolicy(_axes: ResolvedAxes): RequestPolicy {
	return {};
}

export function resolveReasoningDisableMode(
	thinkingFormat: WireReasoningFormat,
	configured?: WireReasoningDisableMode,
): WireReasoningDisableMode {
	if (configured !== undefined) return configured;
	if (thinkingFormat === "chat-template") return "chat-template-thinking-false";
	return "omit";
}

function resolveIdentity(
	spec: Pick<ModelSpec<Api>, "provider" | "providerType" | "id" | "requestModelId">,
): ModelIdentity {
	return classifyModel(spec.providerType ?? spec.provider, spec.requestModelId ?? spec.id, { lenient: true });
}

function buildResolveTarget(
	spec: Pick<ModelSpec<Api>, "provider" | "providerType" | "api" | "id" | "reasoning" | "requestModelId">,
	identity: ModelIdentity,
	providerOverride?: string,
): ResolveTarget {
	const target: ResolveTarget = {
		provider: providerOverride ?? spec.providerType ?? spec.provider,
		api: spec.api,
		model: spec.requestModelId ?? spec.id,
		reasoning: spec.reasoning === true,
		class: identity.class,
	};
	if (identity.family !== undefined) target.family = identity.family;
	if (identity.revision !== undefined) target.revision = identity.revision;
	return target;
}

function buildSharedCompat(spec: ModelSpec<Api>, _axes: ResolvedAxes): ResolvedWireSharedCompat {
	const overrides = (spec.compat ?? {}) as ChatWireCompat;
	const thinkingFormat: WireReasoningFormat = overrides.thinkingFormat ?? "standard";
	const localHost = hasLocalLoopbackBaseUrl(spec.baseUrl);
	const shared: ResolvedWireSharedCompat = {
		supportsDeveloperRole: overrides.supportsDeveloperRole ?? true,
		supportsStrictMode: overrides.supportsStrictMode ?? false,
		supportsReasoningEffort: overrides.supportsReasoningEffort ?? true,
		trustExplicitThinkingOnly: overrides.trustExplicitThinkingOnly,
		reasoningEffortMap: overrides.reasoningEffortMap ?? {},
		supportsReasoningParams: overrides.supportsReasoningParams ?? true,
		supportsSamplingParams: overrides.supportsSamplingParams ?? true,
		samplingParameters: overrides.samplingParameters ?? STANDARD_SAMPLING_PARAMETERS,
		supportsPenaltyAndStopParams: overrides.supportsPenaltyAndStopParams ?? true,
		thinkingFormat,
		reasoningDisableMode: resolveReasoningDisableMode(thinkingFormat, overrides.reasoningDisableMode),
		omitReasoningEffort: overrides.omitReasoningEffort ?? false,
		includeEncryptedReasoning: overrides.includeEncryptedReasoning ?? true,
		filterReasoningHistory: overrides.filterReasoningHistory ?? false,
		disableReasoningOnForcedToolChoice: overrides.disableReasoningOnForcedToolChoice ?? false,
		disableReasoningOnToolChoice: overrides.disableReasoningOnToolChoice ?? false,
		disableReasoningWithTools: overrides.disableReasoningWithTools,
		supportsToolChoice: overrides.supportsToolChoice ?? true,
		supportsForcedToolChoice: overrides.supportsForcedToolChoice ?? true,
		supportsNamedToolChoice: overrides.supportsNamedToolChoice ?? true,
		reasoningContentField: overrides.reasoningContentField,
		requiresReasoningContentForToolCalls: overrides.requiresReasoningContentForToolCalls ?? false,
		requiresReasoningContentForAllAssistantTurns: overrides.requiresReasoningContentForAllAssistantTurns ?? false,
		allowsSyntheticReasoningContentForToolCalls: overrides.allowsSyntheticReasoningContentForToolCalls ?? true,
		syntheticReasoningContentFallback: overrides.syntheticReasoningContentFallback,
		replayReasoningContent: overrides.replayReasoningContent ?? (localHost && spec.reasoning === true),
		preserveThinkingInTemplate: overrides.preserveThinkingInTemplate ?? false,
		templateReasoningEffort: overrides.templateReasoningEffort ?? false,
		requiresThinkingAsText: overrides.requiresThinkingAsText ?? false,
		requiresShortToolIds: overrides.requiresShortToolIds ?? false,
		requiresToolResultName: overrides.requiresToolResultName ?? false,
		requiresAssistantAfterToolResult: overrides.requiresAssistantAfterToolResult ?? false,
		foldUserAfterToolResult: false,
		wrapToolResultJson: false,
		splitToolCalls: false,
		requiresAssistantContentForToolCalls: overrides.requiresAssistantContentForToolCalls ?? false,
		stripSpecialTokens: overrides.stripSpecialTokens ?? false,
		neutralizeSpecialTokens: overrides.neutralizeSpecialTokens ?? false,
		streamMarkupHealingPattern: overrides.streamMarkupHealingPattern,
		streamRevision: overrides.streamRevision,
		streamFirstEventTimeoutMs: overrides.streamFirstEventTimeoutMs ?? (localHost ? 0 : undefined),
		reasoningDeltasMayBeCumulative: overrides.reasoningDeltasMayBeCumulative ?? false,
		emptyLengthFinishIsContextError: overrides.emptyLengthFinishIsContextError ?? false,
		usesShortToolCallIdLimit: overrides.usesShortToolCallIdLimit ?? false,
		promptCacheSessionHeader: overrides.promptCacheSessionHeader,
		sessionHeader: overrides.sessionHeader,
		supportsPromptCacheBreakpoints: overrides.supportsPromptCacheBreakpoints ?? false,
		promptCacheBreakpointTtl: overrides.promptCacheBreakpointTtl,
		alwaysSendMaxTokens: overrides.alwaysSendMaxTokens ?? false,
		clampOutputToModelMax: overrides.clampOutputToModelMax ?? false,
		wireModelIdMode: "raw",
		toolSchemaFlavor: overrides.toolSchemaFlavor ?? (localHost ? "grammar" : undefined),
		stripImageInput: overrides.stripImageInput ?? false,
		rejectRootObjectUnion: false,
		retryWithoutStrictOnGrammarError: false,
	};
	return shared;
}

function resolveChatWirePolicy(spec: ModelSpec<Api>, axes: ResolvedAxes): ResolvedChatWireCompat {
	const overrides = (spec.compat ?? {}) as ChatWireCompat;
	const shared = buildSharedCompat(spec, axes);
	const compat: ResolvedChatWireCompat = {
		...shared,
		supportsStore: overrides.supportsStore ?? false,
		supportsMultipleSystemMessages: overrides.supportsMultipleSystemMessages ?? false,
		supportsUsageInStreaming: overrides.supportsUsageInStreaming ?? true,
		maxTokensField: overrides.maxTokensField ?? "max_completion_tokens",
		reasoningOpaqueReplay: overrides.reasoningOpaqueReplay ?? false,
		extraBody: overrides.extraBody,
		cacheControlFormat: overrides.cacheControlFormat,
		thinkingKeep: overrides.thinkingKeep,
		streamIdleTimeoutMs: overrides.streamIdleTimeoutMs,
		stripThinkingHistory: overrides.stripThinkingHistory,
		officialEndpoint: false,
		toolStrictMode: overrides.toolStrictMode ?? "mixed",
		supportsPromptCacheKey: false,
		dropThinkingWhenReasoningEffort: false,
	};
	applyCompatOverrides(compat, overrides);
	if (overrides.whenThinking) {
		const alt: ResolvedChatWireCompat = { ...compat };
		applyCompatOverrides(alt, overrides.whenThinking);
		compat.whenThinking = alt;
	}
	return compat;
}

function resolveResponsesWirePolicy(spec: ModelSpec<Api>, axes: ResolvedAxes): ResolvedResponsesWireCompat {
	const overrides = (spec.compat ?? {}) as ChatWireCompat;
	const shared = buildSharedCompat(spec, axes);
	const compat: ResolvedResponsesWireCompat = {
		...shared,
		supportsLongPromptCacheRetention: overrides.supportsLongPromptCacheRetention ?? false,
		strictResponsesPairing: overrides.strictResponsesPairing ?? false,
		supportsImageDetailOriginal: overrides.supportsImageDetailOriginal ?? false,
		supportsVideoRead: overrides.supportsVideoRead,
		supportsObfuscationOptOut: false,
		supportsAllTurnsReasoningContext: false,
		supportsConfigurationUpdate: overrides.supportsConfigurationUpdate ?? false,
		supportsSteering: overrides.supportsSteering ?? false,
		uncachedInstructions: overrides.uncachedInstructions ?? false,
		supportsAdditionalTools: false,
		requiresReasoningOffJuiceInstruction: false,
		supportsReasoningSummary: overrides.supportsReasoningSummary ?? true,
		statefulResponses: overrides.statefulResponses,
		storeResponses: false,
		connectionBoundNativeHistory: false,
		streamIdleTimeoutMs: overrides.streamIdleTimeoutMs,
		officialEndpoint: false,
		harmonyLeakMitigation: false,
		cacheControlFormat: overrides.cacheControlFormat,
	};
	applyCompatOverrides(compat, overrides);
	return compat;
}

function resolveThinkingPolicy(spec: ModelSpec<Api>): ThinkingConfig | undefined {
	if (spec.thinking) return spec.thinking;
	if (!spec.reasoning) return undefined;
	return {
		mode: "effort",
		efforts: [Effort.Low, Effort.Medium, Effort.High],
		defaultLevel: Effort.Medium,
	};
}

function isSamplingParameterName(value: unknown): value is SamplingParameterName {
	return SAMPLING_PARAMETER_NAMES.some(parameter => parameter === value);
}

export function resolveWireSamplingParameters(
	model: CatalogPolicyInputs,
	configured: readonly SamplingParameterName[] | undefined,
): readonly SamplingParameterName[] {
	if (configured !== undefined) return configured;
	const target = buildResolveTarget(model, resolveIdentity(model));
	if (model.thinking?.unverified) target.reasoning = false;
	const allowed = resolveCascadeWireAxis(target, "samplingParameters");
	return Array.isArray(allowed) && allowed.every(isSamplingParameterName) ? allowed : STANDARD_SAMPLING_PARAMETERS;
}

export function resolveSamplingParameters(model: Model<Api>): readonly SamplingParameterName[] | undefined {
	const compat = model.compat;
	const configured = compat && "samplingParameters" in compat ? compat.samplingParameters : undefined;
	if (configured !== undefined) return configured;
	const records = API_COMPAT_RECORDS[model.api];
	if (records?.includes("chat-wire") || records?.includes("responses-wire")) {
		return resolveWireSamplingParameters(model, undefined);
	}
	return undefined;
}

export function resolveDiscoveryApi(spec: ModelSpec<Api>, providerType: string): Api {
	const identity = resolveIdentity(spec);
	const discoveryApi = resolveCascade(buildResolveTarget(spec, identity, providerType)).catalog.discoveryApi;
	return typeof discoveryApi === "string" ? discoveryApi : spec.api;
}

export function resolveCatalogAxes(spec: CatalogPolicyInputs, route?: ResolveRoute): Record<string, unknown> {
	const target = buildResolveTarget(spec, resolveIdentity(spec));
	target.upstream = route?.upstream;
	return resolveCascadeCatalog(target);
}

export function resolveCatalogAxis(model: CatalogPolicyInputs, axis: string): unknown {
	const provider = model.providerType ?? model.provider;
	const providers = catalogAxisProviders(axis);
	if (providers && !providers.has(provider)) return undefined;
	const target = buildResolveTarget(model, resolveIdentity(model), provider);
	if (model.thinking?.unverified) target.reasoning = false;
	return resolveCascadeCatalogAxis(target, axis);
}

export function resolveModelPolicy<TApi extends Api>(
	spec: ModelSpec<TApi>,
	route?: ResolveRoute,
): ResolvedModelPolicy<TApi>;
export function resolveModelPolicy(input: ModelSpec<Api>, route?: ResolveRoute): ResolvedModelPolicy<Api> {
	const spec = input.thinking?.unverified ? { ...input, reasoning: undefined, thinking: undefined } : input;
	const identity = resolveIdentity(spec);
	const target = buildResolveTarget(spec, identity);
	target.upstream = route?.upstream;
	const axes = resolveCascade(target);
	let compat: CompatOf<Api>;
	if (spec.api === "chat-wire") {
		compat = resolveChatWirePolicy(spec, axes);
	} else if (spec.api === "responses-wire") {
		compat = resolveResponsesWirePolicy(spec, axes);
	} else {
		compat = undefined;
	}
	return {
		identity,
		compat,
		thinking: resolveThinkingPolicy(spec),
		catalog: axes.catalog,
		request: resolveRequestPolicy(axes),
	};
}

export function hasModelScopedEffortLadder<TApi extends Api>(spec: ModelSpec<TApi>): boolean {
	return hasModelScopedEffortsRule(buildResolveTarget(spec, resolveIdentity(spec)));
}

export { STANDARD_EFFORTS };
