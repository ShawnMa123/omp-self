import rules from "./compat/rules.json" with { type: "json" };
import { resolveDiscoveryApi, resolveModelPolicy } from "./compat/resolve";
import { resolveModelTokenizer } from "./model-tokenizer";
import {
	applyDueDatedCostCard,
	type DatedCostCard,
	dueEffectiveRate,
	EARLIEST_EFFECTIVE_FROM,
	materializeTimeBasedCost,
	NO_RECURRING_TARIFF,
	parseDatedCostCards,
} from "./pricing";
import { type Api, type EffectiveTokenCost, MODEL_KINDS, type Model, type ModelCost, type ModelSpec } from "./types";
import { cleanModelName } from "./utils";

function numberField(source: object, key: string): number | undefined {
	const value: unknown = Reflect.get(source, key);
	return typeof value === "number" ? value : undefined;
}

function objectPayload(value: unknown): object | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}

function isInputModalities(value: unknown): value is ("text" | "image" | "audio")[] {
	return Array.isArray(value) && value.every(entry => entry === "text" || entry === "image" || entry === "audio");
}

function applyCatalogAssignments<TApi extends Api>(model: Model<TApi>, catalog: Record<string, unknown>): void {
	const kind = MODEL_KINDS.find(value => value === catalog.kind);
	if (kind !== undefined) model.kind = kind;
	if (catalog.contextWindowAuthoritative === true) {
		model.contextWindowAuthoritative = true;
	} else {
		delete model.contextWindowAuthoritative;
	}
	if (catalog.longContextWindowUncapped === true) {
		model.longContextWindowUncapped = true;
	} else {
		delete model.longContextWindowUncapped;
	}
	if (catalog.webSearch === "gateway") {
		model.webSearch = "gateway";
	}
	if (typeof catalog.webSearchModel === "string") model.webSearchModel = catalog.webSearchModel;
	if (catalog.hostedImage === true) model.hostedImage = true;
	else if (catalog.hostedImage === false) delete model.hostedImage;
	if (typeof catalog.imageModel === "string") model.imageModel = catalog.imageModel;
	else if (catalog.imageModel === false) delete model.imageModel;
	const serviceTierCost = objectPayload(catalog.serviceTierCost);
	if (serviceTierCost !== undefined) {
		const flex = numberField(serviceTierCost, "flex");
		const priorityTier = numberField(serviceTierCost, "priority");
		const ultrafast = numberField(serviceTierCost, "ultrafast");
		model.serviceTierCost = {
			...(flex !== undefined && { flex }),
			...(priorityTier !== undefined && { priority: priorityTier }),
			...(ultrafast !== undefined && { ultrafast }),
		};
	}
	const priority = catalog.priority;
	if (typeof priority === "number") model.priority = priority;
	const promptCache = objectPayload(catalog.promptCache);
	if (promptCache !== undefined) {
		const short = numberField(promptCache, "short");
		const long = numberField(promptCache, "long");
		model.promptCache = {
			...(short !== undefined && { short }),
			...(long !== undefined && { long }),
		};
	}
	const applyPatchToolType = catalog.applyPatchToolType;
	if (applyPatchToolType === "freeform" || applyPatchToolType === "function") {
		model.applyPatchToolType = applyPatchToolType;
	}
	const editPromptVariant = catalog.editPromptVariant;
	if (editPromptVariant === "full" || editPromptVariant === "compact") {
		model.editPromptVariant = editPromptVariant;
	}
	const pricingStatus = catalog.pricingStatus;
	if (
		pricingStatus === "free" ||
		pricingStatus === "included" ||
		pricingStatus === "variable" ||
		pricingStatus === "unknown"
	) {
		model.pricingStatus = pricingStatus;
	}
	if (catalog.toolSchemasInContext === false) {
		model.toolSchemasInContext = false;
	} else {
		delete model.toolSchemasInContext;
	}
	if (catalog.requiresToolResultImageHoisting === true) {
		model.requiresToolResultImageHoisting = true;
	} else {
		delete model.requiresToolResultImageHoisting;
	}
	if (catalog.supportsAssistantPrefill === true) {
		model.supportsAssistantPrefill = true;
	} else {
		delete model.supportsAssistantPrefill;
	}
	if (typeof catalog.omitMaxOutputTokens === "boolean" && model.omitMaxOutputTokens === undefined) {
		model.omitMaxOutputTokens = catalog.omitMaxOutputTokens;
	}
	const contextPromotionTarget = catalog.contextPromotionTarget;
	if (typeof contextPromotionTarget === "string" && model.contextPromotionTarget === undefined) {
		model.contextPromotionTarget = contextPromotionTarget;
	}
}

interface DatedCostCards {
	patch: readonly DatedCostCard[];
	fallback: readonly DatedCostCard[];
}

function correctedCost(
	upstream: ModelCost,
	catalog: Record<string, unknown>,
	cards: DatedCostCards,
	now: number,
): ModelCost {
	let cost: ModelCost = { ...upstream };
	const upstreamCard =
		upstream.timeBased?.effectiveRates?.[0]?.effectiveFrom === EARLIEST_EFFECTIVE_FROM
			? dueEffectiveRate(upstream.timeBased, now)
			: undefined;
	if (upstreamCard !== undefined) {
		const { effectiveFrom: _effectiveFrom, ...card } = upstreamCard;
		const { longContext: _longContext, ...base } = cost;
		cost = { ...base, ...card };
	}
	const patch = objectPayload(catalog.costPatch);
	if (patch !== undefined) {
		const input = numberField(patch, "input");
		if (input !== undefined) cost.input = input;
		const output = numberField(patch, "output");
		if (output !== undefined) cost.output = output;
		const cacheRead = numberField(patch, "cacheRead");
		if (cacheRead !== undefined) cost.cacheRead = cacheRead;
		const cacheWrite = numberField(patch, "cacheWrite");
		if (cacheWrite !== undefined) cost.cacheWrite = cacheWrite;
		applyDueDatedCostCard(cost, cards.patch, now);
	}
	const fallback = objectPayload(catalog.costFallback);
	if (fallback !== undefined) {
		const hasTokenPrice = cost.input !== 0 || cost.output !== 0 || cost.cacheRead !== 0 || cost.cacheWrite !== 0;
		if (!hasTokenPrice) {
			const input = numberField(fallback, "input");
			if (input !== undefined) cost.input = input;
			const output = numberField(fallback, "output");
			if (output !== undefined) cost.output = output;
			const cacheRead = numberField(fallback, "cacheRead");
			if (cacheRead !== undefined) cost.cacheRead = cacheRead;
			const cacheWrite = numberField(fallback, "cacheWrite");
			if (cacheWrite !== undefined) cost.cacheWrite = cacheWrite;
			applyDueDatedCostCard(cost, cards.fallback, now);
		}
	}
	const longContext = objectPayload(catalog.longContext);
	if (longContext !== undefined) {
		const inputThreshold = numberField(longContext, "inputThreshold");
		const inclusive = Reflect.get(longContext, "inputThresholdInclusive") === true;
		const multiplier = numberField(longContext, "multiplier");
		const input = numberField(longContext, "input");
		const output = numberField(longContext, "output");
		const cacheRead = numberField(longContext, "cacheRead");
		const cacheWrite = numberField(longContext, "cacheWrite");
		const hasTokenPrice = cost.input !== 0 || cost.output !== 0 || cost.cacheRead !== 0 || cost.cacheWrite !== 0;
		if (inputThreshold !== undefined && multiplier !== undefined && hasTokenPrice) {
			cost = {
				...cost,
				longContext: {
					inputThreshold,
					...(inclusive && { inputThresholdInclusive: true }),
					input: cost.input * multiplier,
					output: cost.output * (numberField(longContext, "outputMultiplier") ?? multiplier),
					cacheRead: cost.cacheRead * multiplier,
					cacheWrite: cost.cacheWrite * multiplier,
				},
			};
		} else if (
			inputThreshold !== undefined &&
			input !== undefined &&
			output !== undefined &&
			cacheRead !== undefined &&
			cacheWrite !== undefined
		) {
			cost = { ...cost, longContext: { inputThreshold, input, output, cacheRead, cacheWrite } };
		}
	}
	if (catalog.cacheReadAtInputRate === true) {
		const { longContext } = cost;
		cost = {
			...cost,
			cacheRead: cost.input,
			...(longContext && { longContext: { ...longContext, cacheRead: longContext.input } }),
		};
	}
	const cacheWriteRate = catalog.cacheWriteRate;
	if (typeof cacheWriteRate === "number") {
		const { longContext } = cost;
		cost = {
			...cost,
			cacheWrite: cost.input * cacheWriteRate,
			...(longContext && { longContext: { ...longContext, cacheWrite: longContext.input * cacheWriteRate } }),
		};
	}
	return cost;
}

function scheduledRates(
	upstream: ModelCost,
	catalog: Record<string, unknown>,
	cards: DatedCostCards,
): EffectiveTokenCost[] | undefined {
	const dates = [...cards.patch, ...cards.fallback].map(card => card.effectiveFrom).sort((a, b) => a - b);
	if (dates.length === 0) return undefined;
	const periods: EffectiveTokenCost[] = [];
	let previousPrice: string | undefined;
	for (const effectiveFrom of [EARLIEST_EFFECTIVE_FROM, ...dates]) {
		const { input, output, cacheRead, cacheWrite, longContext } = correctedCost(
			upstream,
			catalog,
			cards,
			effectiveFrom,
		);
		const price = { input, output, cacheRead, cacheWrite, ...(longContext && { longContext }) };
		const key = JSON.stringify(price);
		if (key === previousPrice) continue;
		previousPrice = key;
		periods.push({ effectiveFrom, ...price });
	}
	return periods.length > 1 ? periods : undefined;
}

export function applyCatalogCorrections(
	model: Pick<ModelSpec<Api>, "cost" | "contextWindow" | "maxTokens" | "input">,
	catalog: Record<string, unknown>,
): void {
	const upstream = model.cost;
	const cards: DatedCostCards = {
		patch: parseDatedCostCards(catalog.costPatch, "cost-patch"),
		fallback: parseDatedCostCards(catalog.costFallback, "cost-fallback"),
	};
	model.cost = correctedCost(upstream, catalog, cards, Date.now());
	const recurring = catalog.timeBased === undefined ? undefined : materializeTimeBasedCost(catalog.timeBased);
	const dated = scheduledRates(upstream, catalog, cards);
	if (dated !== undefined) {
		if (recurring?.effectiveRates !== undefined) {
			throw new Error(
				"Dated cost-patch/cost-fallback effective-rates cannot combine with time-based-cost effective-rates",
			);
		}
		model.cost = { ...model.cost, timeBased: { ...(recurring ?? NO_RECURRING_TARIFF), effectiveRates: dated } };
	} else if (recurring !== undefined) {
		model.cost = { ...model.cost, timeBased: recurring };
	}
	const limitsPatch = objectPayload(catalog.limitsPatch);
	if (limitsPatch !== undefined) {
		const contextWindow = numberField(limitsPatch, "contextWindow");
		if (contextWindow !== undefined) model.contextWindow = contextWindow;
		const maxTokens = numberField(limitsPatch, "maxTokens");
		if (maxTokens !== undefined) model.maxTokens = maxTokens;
	}
	const maxTokensFallback = catalog.maxTokensFallback;
	if (typeof maxTokensFallback === "number" && model.maxTokens === null) {
		model.maxTokens = maxTokensFallback;
	}
	const maxTokensCeiling = catalog.maxTokensCeiling;
	if (typeof maxTokensCeiling === "number" && model.maxTokens !== null && model.maxTokens > maxTokensCeiling) {
		model.maxTokens = maxTokensCeiling;
	}
	const contextWindowFloor = catalog.contextWindowFloor;
	if (typeof contextWindowFloor === "number") {
		model.contextWindow = Math.max(model.contextWindow ?? 0, contextWindowFloor);
	}
	const inputModalities = catalog.inputModalities;
	if (isInputModalities(inputModalities)) {
		model.input = inputModalities;
	}
}

function explicitComputerUseConfig(spec: ModelSpec<Api>): boolean | undefined {
	if (!("supportsComputerUseConfig" in spec)) return spec.supportsComputerUse;
	const value: unknown = Reflect.get(spec, "supportsComputerUseConfig");
	return typeof value === "boolean" ? value : undefined;
}

export function buildDiscoveredModel(spec: ModelSpec<Api>, providerType: string): Model<Api> {
	const api = resolveDiscoveryApi(spec, providerType);
	return buildModel({ ...spec, api, providerType });
}

export function nextBuildPriceChange(cost: ModelCost, now: number): number {
	let next = Number.POSITIVE_INFINITY;
	for (const instant of rules.priceChanges) {
		if (instant > now) {
			next = instant;
			break;
		}
	}
	for (const rate of cost.timeBased?.effectiveRates ?? []) {
		if (rate.effectiveFrom > now && rate.effectiveFrom < next) next = rate.effectiveFrom;
	}
	return next;
}

export function buildModel<TApi extends Api>(spec: ModelSpec<TApi>): Model<TApi> {
	const policy = resolveModelPolicy(spec);
	const supportsComputerUseConfig = explicitComputerUseConfig(spec);
	const model: Model<TApi> = {
		...spec,
		reasoning: spec.reasoning === true || policy.thinking !== undefined,
		name: cleanModelName(spec.name),
		identity: policy.identity,
		requiresGlyphTokenization: false,
		tokenizer: spec.tokenizer ?? resolveModelTokenizer(spec.requestModelId ?? spec.id, spec.provider),
		thinking: policy.thinking,
		supportsComputerUse: supportsComputerUseConfig ?? false,
		supportsComputerUseConfig,
		compat: policy.compat,
		compatConfig: spec.compat,
	};
	applyCatalogAssignments(model, policy.catalog);
	applyCatalogCorrections(model, policy.catalog);
	if (spec.priorityLane !== undefined) {
		const { priorityLane: lane, requestModelId: _, ...standard } = spec;
		model.priorityLane = { ...lane, cost: buildModel({ ...standard, id: lane.id, cost: lane.cost }).cost };
	}
	if (spec.kindConfig !== undefined) model.kind = spec.kindConfig;
	if (spec.promptCacheConfig !== undefined) model.promptCache = { ...spec.promptCacheConfig };
	return model;
}
