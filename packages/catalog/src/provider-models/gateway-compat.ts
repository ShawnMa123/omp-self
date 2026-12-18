import * as logger from "@oh-my-pi/pi-utils/logger";
import { isExcludedDiscoveryMode } from "../compat/behavior";
import {
	fetchGatewayModels,
	type GatewayModelRecord,
	withGatewayDiscoveryTimeout,
} from "../discovery/gateway-compatible";
import type { ModelManagerOptions } from "../model-manager";
import type { Api, FetchImpl, ModelSpec } from "../types";
import { discoveryFetch, isRecord, toPositiveNumber } from "../utils";
import { getDefaultModelDiscoveryBaseUrl, resolveModelCacheProviderId } from "./cache-provider-id";
import type { ModelManagerConfig } from "./descriptor-types";

interface GatewayRichInfoEntry {
	readonly id: string;
	readonly mode?: string;
	readonly contextWindow?: number;
	readonly maxTokens?: number;
	readonly supportsVision?: boolean;
	readonly supportsReasoning?: boolean;
}

function normalizeManagementBaseUrl(baseUrl: string): string {
	const trimmed = baseUrl.trim().replace(/\/+$/, "");
	return trimmed.endsWith("/v1") ? trimmed.slice(0, -3) : trimmed;
}

function isSelectableMode(mode: unknown): boolean {
	if (typeof mode !== "string" || !mode.trim()) return true;
	return !isExcludedDiscoveryMode("gateway", mode.trim().toLowerCase());
}

function resolveGatewayApi(mode: unknown): Api {
	if (typeof mode === "string" && mode.trim().toLowerCase() === "responses") {
		return "responses-wire";
	}
	return "chat-wire";
}

function extractRichEntries(payload: unknown): GatewayRichInfoEntry[] {
	if (!isRecord(payload) || !Array.isArray(payload.data)) return [];
	const out: GatewayRichInfoEntry[] = [];
	for (const raw of payload.data) {
		if (!isRecord(raw)) continue;
		const modelInfo = isRecord(raw.model_info) ? raw.model_info : undefined;
		const rawId =
			(typeof raw.model_name === "string" && raw.model_name.trim()) ||
			(typeof raw.id === "string" && raw.id.trim()) ||
			"";
		if (!rawId) continue;
		const mode =
			typeof modelInfo?.mode === "string" ? modelInfo.mode : typeof raw.mode === "string" ? raw.mode : undefined;
		const maxInput = toPositiveNumber(modelInfo?.max_input_tokens ?? modelInfo?.max_tokens, 0) || undefined;
		const maxOutput = toPositiveNumber(modelInfo?.max_output_tokens, 0) || undefined;
		const supportsVision = modelInfo?.supports_vision === true;
		const supportsReasoning = modelInfo?.supports_reasoning === true;
		out.push({
			id: rawId,
			mode,
			contextWindow: maxInput,
			maxTokens: maxOutput,
			supportsVision,
			supportsReasoning,
		});
	}
	return out;
}

async function fetchGatewayModelInfo(
	baseUrl: string,
	apiKey: string | undefined,
	fetchImpl: FetchImpl | undefined,
): Promise<Map<string, GatewayRichInfoEntry>> {
	const result = new Map<string, GatewayRichInfoEntry>();
	const mgmtBase = normalizeManagementBaseUrl(baseUrl);
	const runtimeBase = baseUrl.trim().replace(/\/+$/, "");
	if (!mgmtBase) return result;
	const endpoints = Array.from(new Set([`${mgmtBase}/model/info`, `${runtimeBase}/model/info`]));
	const headers: Record<string, string> = { Accept: "application/json" };
	if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
	const transport = discoveryFetch(fetchImpl);

	await withGatewayDiscoveryTimeout(10_000, async signal => {
		for (const url of endpoints) {
			try {
				const resp = await transport(url, { method: "GET", headers, signal });
				if (!resp.ok) continue;
				const payload: unknown = await resp.json();
				const entries = extractRichEntries(payload);
				if (entries.length === 0) continue;
				for (const entry of entries) {
					result.set(entry.id, entry);
				}
				return;
			} catch {
				// Best-effort metadata enrichment; /v1/models remains authoritative.
			}
		}
	});
	return result;
}

export function gatewayModelManagerOptions(config?: ModelManagerConfig): ModelManagerOptions<Api> {
	const apiKey = config?.apiKey;
	const baseUrl =
		config?.baseUrl ??
		process.env.KCODE_BASE_URL?.trim() ??
		getDefaultModelDiscoveryBaseUrl("gateway") ??
		"http://127.0.0.1:4000/v1";
	return {
		providerId: "gateway",
		dynamicModelsAuthoritative: true,
		cacheProviderId: resolveModelCacheProviderId("gateway", { apiKey, baseUrl }),
		fetchDynamicModels: async () => {
			const scopedModels = await fetchGatewayModels<Api>({
				api: "chat-wire",
				provider: "gateway",
				baseUrl,
				apiKey,
				mapModel: (entry: GatewayModelRecord, defaults: ModelSpec<Api>) => {
					if (!isSelectableMode(entry.mode)) return null;
					const api = resolveGatewayApi(entry.mode);
					return { ...defaults, api };
				},
				fetch: config?.fetch,
			});
			if (scopedModels === null) {
				logger.warn("Gateway /v1/models unavailable; cannot determine authorized model roster", { baseUrl });
				return null;
			}
			if (scopedModels.length === 0) return [];
			const richById = await fetchGatewayModelInfo(baseUrl, apiKey, config?.fetch);
			const models: ModelSpec<Api>[] = [];
			for (const model of scopedModels) {
				const rich = richById.get(model.id);
				if (rich && !isSelectableMode(rich.mode)) continue;
				const api = rich?.mode ? resolveGatewayApi(rich.mode) : model.api;
				models.push({
					...model,
					api,
					contextWindow: rich?.contextWindow ?? model.contextWindow ?? 128000,
					maxTokens: rich?.maxTokens ?? model.maxTokens ?? 8192,
					reasoning: rich?.supportsReasoning ?? model.reasoning ?? false,
					input: rich?.supportsVision ? ["text", "image"] : model.input,
				});
			}
			return models;
		},
	};
}
