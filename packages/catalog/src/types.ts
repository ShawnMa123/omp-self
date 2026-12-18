import type { ModelIdentity } from "./compat/types";
import type { Effort } from "./effort";
import type { DatedCostCard } from "./pricing";

export type { FetchImpl } from "@oh-my-pi/pi-utils";

export type KnownApi = "chat-wire" | "responses-wire";
export type Api = KnownApi | (string & {});

export const MODEL_KINDS = [
	"chat",
	"tiny",
	"image",
	"tts",
	"stt",
	"search",
	"judge",
	"embedding",
	"rerank",
	"video",
] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];
export const KIND_API_KINDS = ["image", "tts", "stt", "embedding", "rerank", "video"] as const;
export type KindApiKind = (typeof KIND_API_KINDS)[number];
export type WebSearchGrounding = "gateway";

export const RUNNER_APIS = ["local-inference"] as const;
export const RUNNER_API_KINDS: Record<string, ModelKind> = {};

const RUNNER_API_KIND_BY_API: ReadonlyMap<Api, ModelKind> = new Map(Object.entries(RUNNER_API_KINDS));

export function runnerApiKind(api: Api): ModelKind | undefined {
	return RUNNER_API_KIND_BY_API.get(api);
}

export const SPEECH_FORMATS = ["mp3", "wav", "pcm", "opus", "aac", "flac"] as const;
export type SpeechFormat = (typeof SPEECH_FORMATS)[number];

export const IMAGE_GENERATION_APIS = [] as const;
export type ImageGenerationApi = (typeof IMAGE_GENERATION_APIS)[number];

const CHAT_TRANSPORT_KINDS: readonly ModelKind[] = ["chat", "tiny"];

export function servedKinds(api: Api): readonly ModelKind[] | undefined {
	if (api === "local-inference") return undefined;
	const runnerKind = runnerApiKind(api);
	if (runnerKind !== undefined) return [runnerKind];
	return CHAT_TRANSPORT_KINDS;
}

export function apiServesKind(api: Api, kind: ModelKind): boolean {
	return servedKinds(api)?.includes(kind) ?? true;
}

export function modelKind(model: Pick<Model, "kind">): ModelKind {
	return model.kind ?? "chat";
}

export type ThinkingControlMode = "effort" | "budget";

export interface ThinkingConfig {
	mode: ThinkingControlMode;
	efforts: readonly Effort[];
	defaultLevel?: Effort;
	effortMap?: Partial<Record<Effort, string>>;
	supportsDisplay?: boolean;
	prefixBinding?: boolean;
	effortRouting?: Readonly<Partial<Record<Effort | "off", string>>>;
	effortBudgets?: Readonly<Partial<Record<Effort, number>>>;
	suppressWhenOff?: boolean;
	requiresEffort?: boolean;
	unverified?: boolean;
	dialectUnverified?: boolean;
}

export type Provider = string;
export type ThinkingBudgets = { [key in Effort]?: number };

export interface Usage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	contextTokens?: number;
	orchestration?: {
		input?: number;
		cacheRead?: number;
		cacheWrite?: number;
		output?: number;
	};
	reasoningTokens?: number;
	serviceTier?: "flex" | "priority" | "ultrafast";
	cost: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
		orchestration?: {
			input: number;
			output: number;
			cacheRead: number;
			cacheWrite: number;
			total: number;
		};
	};
}

export type WireReasoningFormat = "standard" | "chat-template";

export type WireReasoningDisableMode = "omit" | "lowest-effort" | "none-effort" | "chat-template-thinking-false";

export type WireStreamMarkupHealingPattern = "thinking" | "dsml";

export const SAMPLING_PARAMETER_NAMES = ["temperature", "top_p", "top_k"] as const;
export type SamplingParameterName = (typeof SAMPLING_PARAMETER_NAMES)[number];
export const STANDARD_SAMPLING_PARAMETERS: readonly SamplingParameterName[] = ["temperature", "top_p"];

export type ResolvedToolStrictMode = "mixed" | "all_strict" | "none";

export interface ChatWireCompat {
	supportsStore?: boolean;
	supportsDeveloperRole?: boolean;
	supportsMultipleSystemMessages?: boolean;
	supportsReasoningEffort?: boolean;
	trustExplicitThinkingOnly?: boolean;
	reasoningEffortMap?: Partial<Record<Effort, string>>;
	supportsUsageInStreaming?: boolean;
	maxTokensField?: "max_completion_tokens" | "max_tokens";
	requiresToolResultName?: boolean;
	requiresAssistantAfterToolResult?: boolean;
	requiresThinkingAsText?: boolean;
	requiresShortToolIds?: boolean;
	thinkingFormat?: WireReasoningFormat;
	reasoningDisableMode?: WireReasoningDisableMode;
	omitReasoningEffort?: boolean;
	includeEncryptedReasoning?: boolean;
	filterReasoningHistory?: boolean;
	thinkingKeep?: "all" | false;
	reasoningContentField?: "reasoning_content" | "reasoning" | "reasoning_text";
	requiresReasoningContentForToolCalls?: boolean;
	requiresReasoningContentForAllAssistantTurns?: boolean;
	allowsSyntheticReasoningContentForToolCalls?: boolean;
	syntheticReasoningContentFallback?: string;
	replayReasoningContent?: boolean;
	preserveThinkingInTemplate?: boolean;
	templateReasoningEffort?: boolean;
	requiresAssistantContentForToolCalls?: boolean;
	supportsToolChoice?: boolean;
	supportsForcedToolChoice?: boolean;
	supportsNamedToolChoice?: boolean;
	disableReasoningOnForcedToolChoice?: boolean;
	disableReasoningOnToolChoice?: boolean;
	disableReasoningWithTools?: boolean;
	wireModelIdMode?: "raw";
	extraBody?: Record<string, unknown>;
	promptCacheSessionHeader?: string;
	sessionHeader?: string;
	cacheControlFormat?: "breakpoints" | undefined;
	disableStrictTools?: boolean;
	supportsPromptCacheBreakpoints?: boolean;
	promptCacheBreakpointTtl?: "30m";
	supportsStrictMode?: boolean;
	toolSchemaFlavor?: "grammar" | "none";
	streamFirstEventTimeoutMs?: number;
	streamIdleTimeoutMs?: number;
	supportsLongPromptCacheRetention?: boolean;
	toolStrictMode?: "all_strict" | "none";
	supportsReasoningParams?: boolean;
	reasoningOpaqueReplay?: boolean;
	supportsReasoningSummary?: boolean;
	statefulResponses?: boolean;
	supportsSamplingParams?: boolean;
	samplingParameters?: readonly SamplingParameterName[];
	supportsPenaltyAndStopParams?: boolean;
	alwaysSendMaxTokens?: boolean;
	strictResponsesPairing?: boolean;
	supportsImageDetailOriginal?: boolean;
	supportsVideoRead?: boolean;
	supportsConfigurationUpdate?: boolean;
	supportsSteering?: boolean;
	uncachedInstructions?: boolean;
	reasoningDeltasMayBeCumulative?: boolean;
	stripSpecialTokens?: boolean;
	neutralizeSpecialTokens?: boolean;
	stripThinkingHistory?: boolean;
	streamMarkupHealingPattern?: WireStreamMarkupHealingPattern;
	streamRevision?: "none" | "possible";
	emptyLengthFinishIsContextError?: boolean;
	usesShortToolCallIdLimit?: boolean;
	whenThinking?: Partial<Omit<ChatWireCompat, "whenThinking">>;
	clampOutputToModelMax?: boolean;
	stripImageInput?: boolean;
}

export interface ResolvedWireSharedCompat {
	supportsDeveloperRole: boolean;
	supportsStrictMode: boolean;
	supportsReasoningEffort: boolean;
	trustExplicitThinkingOnly?: boolean;
	reasoningEffortMap: Partial<Record<Effort, string>>;
	supportsReasoningParams: boolean;
	supportsSamplingParams: boolean;
	samplingParameters: readonly SamplingParameterName[];
	supportsPenaltyAndStopParams: boolean;
	thinkingFormat: WireReasoningFormat;
	reasoningDisableMode: WireReasoningDisableMode;
	omitReasoningEffort: boolean;
	includeEncryptedReasoning: boolean;
	filterReasoningHistory: boolean;
	disableReasoningOnForcedToolChoice: boolean;
	disableReasoningOnToolChoice: boolean;
	disableReasoningWithTools?: boolean;
	supportsToolChoice: boolean;
	supportsForcedToolChoice: boolean;
	supportsNamedToolChoice: boolean;
	reasoningContentField?: ChatWireCompat["reasoningContentField"];
	requiresReasoningContentForToolCalls: boolean;
	requiresReasoningContentForAllAssistantTurns: boolean;
	allowsSyntheticReasoningContentForToolCalls: boolean;
	syntheticReasoningContentFallback?: string;
	replayReasoningContent: boolean;
	preserveThinkingInTemplate: boolean;
	templateReasoningEffort: boolean;
	requiresThinkingAsText: boolean;
	requiresShortToolIds: boolean;
	requiresToolResultName: boolean;
	requiresAssistantAfterToolResult: boolean;
	foldUserAfterToolResult: boolean;
	wrapToolResultJson: boolean;
	splitToolCalls: boolean;
	requiresAssistantContentForToolCalls: boolean;
	stripSpecialTokens: boolean;
	neutralizeSpecialTokens: boolean;
	streamMarkupHealingPattern?: WireStreamMarkupHealingPattern;
	streamRevision?: ChatWireCompat["streamRevision"];
	streamFirstEventTimeoutMs?: number;
	reasoningDeltasMayBeCumulative: boolean;
	emptyLengthFinishIsContextError: boolean;
	usesShortToolCallIdLimit: boolean;
	promptCacheSessionHeader?: ChatWireCompat["promptCacheSessionHeader"];
	sessionHeader?: ChatWireCompat["sessionHeader"];
	supportsPromptCacheBreakpoints?: boolean;
	promptCacheBreakpointTtl?: "30m";
	alwaysSendMaxTokens: boolean;
	clampOutputToModelMax: boolean;
	wireModelIdMode: "raw";
	toolSchemaFlavor?: ChatWireCompat["toolSchemaFlavor"];
	stripImageInput: boolean;
	rejectRootObjectUnion: boolean;
	retryWithoutStrictOnGrammarError: boolean;
}

export interface ResolvedChatWireCompat extends ResolvedWireSharedCompat {
	supportsStore: boolean;
	supportsMultipleSystemMessages: boolean;
	supportsUsageInStreaming: boolean;
	maxTokensField: "max_completion_tokens" | "max_tokens";
	reasoningOpaqueReplay: boolean;
	extraBody?: ChatWireCompat["extraBody"];
	cacheControlFormat?: ChatWireCompat["cacheControlFormat"];
	thinkingKeep?: ChatWireCompat["thinkingKeep"];
	streamIdleTimeoutMs?: number;
	stripThinkingHistory?: boolean;
	officialEndpoint?: boolean;
	toolStrictMode: ResolvedToolStrictMode;
	supportsPromptCacheKey: boolean;
	dropThinkingWhenReasoningEffort: boolean;
	whenThinking?: ResolvedChatWireCompat;
}

export interface ResolvedResponsesWireCompat extends ResolvedWireSharedCompat {
	supportsLongPromptCacheRetention: boolean;
	strictResponsesPairing: boolean;
	supportsImageDetailOriginal: boolean;
	supportsVideoRead?: boolean;
	supportsObfuscationOptOut: boolean;
	supportsAllTurnsReasoningContext: boolean;
	supportsConfigurationUpdate: boolean;
	supportsSteering: boolean;
	uncachedInstructions: boolean;
	supportsAdditionalTools: boolean;
	requiresReasoningOffJuiceInstruction: boolean;
	supportsReasoningSummary: boolean;
	statefulResponses?: boolean;
	storeResponses: boolean;
	toolNamePrefix?: string;
	reasoningSummaryDefault?: "auto" | "detailed" | "concise";
	connectionBoundNativeHistory: boolean;
	streamIdleTimeoutMs?: number;
	officialEndpoint: boolean;
	harmonyLeakMitigation: boolean;
	cacheControlFormat?: ChatWireCompat["cacheControlFormat"];
}

export type CompatConfigOf<TApi extends Api> = TApi extends "chat-wire" | "responses-wire"
	? ChatWireCompat
	: undefined;

export type CompatOf<TApi extends Api> = TApi extends "chat-wire"
	? ResolvedChatWireCompat
	: TApi extends "responses-wire"
		? ResolvedResponsesWireCompat
		: undefined;

export interface SnapcompactShapeConfig {
	variant: string;
	frameSize?: number;
}

export interface RemoteCompactionConfig<TApi extends Api = Api> {
	enabled?: boolean;
	api?: TApi;
	endpoint?: string;
	v2StreamingEnabled?: boolean;
	v2Endpoint?: string;
	streamingEndpoint?: string;
	model?: string;
}

export interface TokenCost {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

export type ModelPricingStatus = "fixed" | "free" | "included" | "variable" | "unknown";

export interface LongContextTokenCost extends TokenCost {
	inputThreshold: number;
	inputThresholdInclusive?: boolean;
}

export interface PeakPricingWindow {
	weekdays: readonly number[];
	startMinute: number;
	endMinute: number;
}

export interface EffectiveTokenCost extends TokenCost {
	effectiveFrom: number;
	longContext?: LongContextTokenCost;
}

export interface TimeBasedCost {
	offPeakMultiplier: number;
	peakWindows: readonly PeakPricingWindow[];
	effectiveRates?: readonly EffectiveTokenCost[];
}

export type ModelPromptCache = Partial<Record<"short" | "long", number>>;

export interface ModelCost extends TokenCost {
	longContext?: LongContextTokenCost;
	timeBased?: TimeBasedCost;
}

export interface PriorityLane {
	id: string;
	routes: Readonly<Record<string, string>>;
	cost: ModelCost;
}

export const MODEL_TOKENIZERS = ["cl100k", "o200k"] as const;
export type ModelTokenizer = (typeof MODEL_TOKENIZERS)[number];

export interface ModelAccountAccess {
	cyberPrograms?: readonly string[];
	serviceTiers?: readonly string[];
}

export interface Model<TApi extends Api = Api> {
	id: string;
	kind?: ModelKind;
	kindConfig?: ModelKind;
	webSearch?: WebSearchGrounding;
	webSearchModel?: string;
	hostedImage?: boolean;
	imageModel?: string;
	identity: ModelIdentity;
	requiresGlyphTokenization?: boolean;
	toolSchemasInContext?: boolean;
	requiresToolResultImageHoisting?: boolean;
	supportsAssistantPrefill?: boolean;
	requestModelId?: string;
	priorityLane?: PriorityLane;
	reasoningMode?: "pro";
	name: string;
	api: TApi;
	provider: Provider;
	providerType?: string;
	baseUrl: string;
	reasoning: boolean;
	tokenizer?: ModelTokenizer;
	input: ("text" | "image" | "audio")[];
	imageInputDecoder?: "stb";
	imageCountBudget?: number;
	snapcompactShape?: SnapcompactShapeConfig;
	supportsTools?: boolean;
	supportsComputerUse?: boolean;
	supportsComputerUseConfig?: boolean;
	accountAccess?: Readonly<Record<string, ModelAccountAccess>>;
	cost: ModelCost;
	promptCache?: ModelPromptCache;
	promptCacheConfig?: ModelPromptCache;
	pricingStatus?: Exclude<ModelPricingStatus, "fixed">;
	premiumMultiplier?: number;
	voice?: string;
	speechFormats?: SpeechFormat[];
	contextWindow: number | null;
	contextWindowAuthoritative?: boolean;
	longContextWindowUncapped?: boolean;
	maxContextWindow?: number;
	maxTokens: number | null;
	omitMaxOutputTokens?: boolean;
	headers?: Record<string, string>;
	resolveHeaders?: (signal?: AbortSignal) => Promise<Record<string, string> | undefined>;
	transport?: "pi-native";
	preferWebsockets?: boolean;
	useResponsesLite?: boolean;
	supportsPersistentThinking?: boolean;
	persistentTurnBudget?: { budgetSeconds: number; refreshIntervalSeconds?: number };
	serviceTiers?: readonly string[];
	contextPromotionTarget?: string;
	compactionModel?: string;
	remoteCompaction?: RemoteCompactionConfig<TApi>;
	priority?: number;
	serviceTierCost?: Readonly<Partial<Record<"flex" | "priority" | "ultrafast", number>>>;
	description?: string;
	isNew?: boolean;
	isBeta?: boolean;
	isProviderDefault?: boolean;
	isRecommended?: boolean;
	thinking?: ThinkingConfig;
	int?: number | null;
	tps?: number | null;
	compat: CompatOf<TApi>;
	compatConfig?: CompatConfigOf<TApi>;
	applyPatchToolType?: "freeform" | "function";
	editPromptVariant?: "full" | "compact";
	isOAuth?: boolean;
	guardrailIdentifier?: string;
	guardrailVersion?: string;
	guardrailTrace?: "enabled" | "disabled" | "enabled_full";
	requestMetadata?: Record<string, string>;
}

export interface ModelSpec<TApi extends Api = Api>
	extends Omit<
		Model<TApi>,
		| "compat"
		| "reasoning"
		| "identity"
		| "compatConfig"
		| "requiresGlyphTokenization"
		| "toolSchemasInContext"
		| "requiresToolResultImageHoisting"
		| "supportsAssistantPrefill"
		| "supportsComputerUseConfig"
	> {
	reasoning?: boolean;
	compat?: CompatConfigOf<TApi>;
}

export type CatalogPolicyInputs = Pick<
	ModelSpec<Api>,
	"provider" | "providerType" | "api" | "id" | "reasoning" | "requestModelId" | "thinking"
>;
