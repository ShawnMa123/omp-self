import { globMatch } from "./cascade";
import rules from "./rules.json";
import type { CompiledMatchList } from "./types";

const behavior = rules.behavior;

function matchesList(match: CompiledMatchList, model: string, modelLower: string): boolean {
	if (match.exact?.some(candidate => candidate === model)) return true;
	if (match.prefix?.some(prefix => model.startsWith(prefix))) return true;
	if (match.substring?.some(sub => model.includes(sub))) return true;
	if (match.token !== undefined) {
		const parts = modelLower.split(/[^a-z0-9]+/);
		if (match.token.some(token => parts.includes(token))) return true;
	}
	if (match.glob?.some(pattern => globMatch(pattern, modelLower))) return true;
	return false;
}

export function quotaTierFor(provider: string, model: string): string | undefined {
	const rule = behavior.quotaTiers.find(candidate => candidate.provider === provider);
	if (!rule) return undefined;
	for (const tier of rule.tiers) {
		if (tier.models.includes(model)) return tier.label;
	}
	for (const fallback of rule.fallbacks) {
		if (model.includes(fallback.substring)) return fallback.label;
	}
	return rule.defaultTier;
}

export function quotaTierLabels(provider: string): readonly string[] {
	const rule = behavior.quotaTiers.find(candidate => candidate.provider === provider);
	if (!rule) return [];
	const labels = new Set<string>();
	for (const tier of rule.tiers) labels.add(tier.label);
	for (const fallback of rule.fallbacks) labels.add(fallback.label);
	if (rule.defaultTier !== undefined) labels.add(rule.defaultTier);
	return [...labels];
}

export function retryResetTimezoneOffsetFor(provider: string, baseUrl?: string): string | undefined {
	const direct = behavior.retryResetTimezones.find(rule => rule.provider === provider);
	if (direct) return direct.offset;
	if (baseUrl === undefined) return undefined;
	const normalizedBaseUrl = baseUrl.replace(/\/+$/, "");
	return behavior.retryResetTimezones.find(
		rule => rule.baseUrl !== undefined && rule.baseUrl.replace(/\/+$/, "") === normalizedBaseUrl,
	)?.offset;
}

export interface ApiRouteMatch {
	api: string;
	requestModelId?: string;
	isDefault?: true;
}

export function apiRouteFor(provider: string, model: string): ApiRouteMatch | undefined {
	const table = behavior.apiRoutes.find(candidate => candidate.provider === provider);
	if (!table) return undefined;
	const lower = model.toLowerCase();
	for (const route of table.routes) {
		if (!matchesList(route.match, model, lower)) continue;
		const out: ApiRouteMatch = { api: route.api };
		if (route.stripPrefix) {
			const prefix = route.match.prefix?.find(candidate => model.startsWith(candidate));
			if (prefix) out.requestModelId = model.slice(prefix.length);
		}
		return out;
	}
	return table.default !== undefined ? { api: table.default, isDefault: true } : undefined;
}

export function apiRouteExactModelIds(provider: string): string[] {
	const table = behavior.apiRoutes.find(candidate => candidate.provider === provider);
	if (!table) return [];
	const ids: string[] = [];
	for (const route of table.routes) {
		for (const id of route.match.exact ?? []) {
			if (!ids.includes(id)) ids.push(id);
		}
	}
	return ids;
}

export function modelLimitsFor(provider: string, model: string): { context?: number; maxTokens?: number } | undefined {
	for (const table of behavior.modelLimits) {
		if (table.provider !== provider) continue;
		const limit = table.limits.find(entry => entry.model === model);
		if (limit) {
			const out: { context?: number; maxTokens?: number } = {};
			if (limit.context !== undefined) out.context = limit.context;
			if (limit.maxTokens !== undefined) out.maxTokens = limit.maxTokens;
			return out;
		}
	}
	return undefined;
}

export function isExcludedModel(provider: string, model: string): boolean {
	const lower = model.toLowerCase();
	return behavior.excludeModels.some(rule => rule.provider === provider && matchesList(rule.match, lower, lower));
}

export function isExcludedDiscoveryMode(provider: string, mode: string): boolean {
	return behavior.excludeDiscoveryModes.some(rule => rule.provider === provider && rule.modes.includes(mode));
}

export function isRetiredProvider(provider: string): boolean {
	return behavior.retiredProviders.includes(provider);
}

export function isBareIdReferenceProvider(provider: string): boolean {
	return !behavior.referenceIsolatedProviders.includes(provider);
}

export function planRequirementFor(provider: string, model: string): string | undefined {
	const rule = behavior.planRequirements.find(candidate => candidate.provider === provider);
	if (!rule) return undefined;
	const lower = model.toLowerCase();
	for (const tier of rule.tiers) {
		if (matchesList(tier.match, model, lower)) return tier.tier;
	}
	return undefined;
}

export function pricingPeerFor(
	provider: string,
	model: string,
): { peers: readonly string[]; peerId: string } | undefined {
	const rule = behavior.pricingPeers.find(candidate => candidate.provider === provider);
	if (!rule) return undefined;
	const alias = rule.aliases.find(candidate => candidate.model === model);
	return { peers: rule.peers, peerId: alias?.peerId ?? model };
}

export function roleDefaultModels(): Readonly<Record<string, readonly string[]>> {
	return behavior.roleDefaults;
}
