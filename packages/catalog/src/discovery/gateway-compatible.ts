import { type } from "@oh-my-pi/omptype";
import type { Api, FetchImpl, ModelSpec, Provider } from "../types";
import { discoveryFetch } from "../utils";

const MODELS_PATH = "/models";

export const DEFAULT_GATEWAY_DISCOVERY_TIMEOUT_MS = 10_000;

export async function withGatewayDiscoveryTimeout<T>(
	timeoutMs: number,
	run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const controller = new AbortController();
	const timer = setTimeout(
		() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
		timeoutMs,
	);
	try {
		return await run(controller.signal);
	} finally {
		clearTimeout(timer);
	}
}

export interface GatewayModelRecord {
	id?: unknown;
	name?: unknown;
	object?: unknown;
	owned_by?: unknown;
	[key: string]: unknown;
}

export interface GatewayModelsEnvelope {
	data?: unknown;
	models?: unknown;
	result?: unknown;
	items?: unknown;
	[key: string]: unknown;
}

const gatewayModelRecordSchema = type({
	id: "string >= 1",
	"name?": "string | null",
	"object?": "unknown",
	"owned_by?": "unknown",
});

const gatewayModelsEnvelopeSchema = type({
	"data?": "unknown",
	"models?": "unknown",
	"result?": "unknown",
	"items?": "unknown",
});

const gatewayModelsPayloadSchema = type("unknown[]").or(gatewayModelsEnvelopeSchema);

type ParsedGatewayModelRecord = typeof gatewayModelRecordSchema.infer;

export interface GatewayModelMapperContext<TApi extends Api> {
	api: TApi;
	provider: Provider;
	baseUrl: string;
}

export interface FetchGatewayModelsOptions<TApi extends Api> {
	api: TApi;
	provider: Provider;
	baseUrl: string;
	apiKey?: string;
	retryWithoutApiKeyOnUnauthorized?: boolean;
	throwOnError?: boolean;
	headers?: Record<string, string>;
	query?: Record<string, string>;
	signal?: AbortSignal;
	timeoutMs?: number;
	fetch?: FetchImpl;
	filterModel?: (entry: GatewayModelRecord, model: ModelSpec<TApi>) => boolean;
	mapModel?: (
		entry: GatewayModelRecord,
		defaults: ModelSpec<TApi>,
		context: GatewayModelMapperContext<TApi>,
	) => ModelSpec<TApi> | null;
}

export async function fetchGatewayModels<TApi extends Api>(
	options: FetchGatewayModelsOptions<TApi>,
): Promise<ModelSpec<TApi>[] | null> {
	const baseUrl = normalizeBaseUrl(options.baseUrl);
	const fail = (message: string, cause?: unknown): null => {
		if (options.throwOnError) {
			const host = URL.parse(baseUrl)?.host;
			throw new Error(host ? `${host}: ${message}` : message, { cause });
		}
		return null;
	};
	if (!baseUrl) {
		return fail("Missing base URL for /models");
	}

	const requestHeaders: Record<string, string> = {
		Accept: "application/json",
		...options.headers,
	};
	if (options.apiKey) {
		requestHeaders.Authorization = `Bearer ${options.apiKey}`;
	}

	const fetchImpl = discoveryFetch(options.fetch);
	const query = options.query ? `?${new URLSearchParams(options.query)}` : "";
	const failRequest = (signal: AbortSignal | undefined, message: string, cause: unknown): null => {
		if (signal?.aborted) {
			const timedOut = signal.reason instanceof DOMException && signal.reason.name === "TimeoutError";
			return fail(timedOut ? "GET /models timed out" : "GET /models was aborted", cause);
		}
		return fail(message, cause);
	};
	const fetchPayload = async (signal?: AbortSignal): Promise<unknown | null> => {
		let response: Response;
		try {
			response = await fetchImpl(`${baseUrl}${MODELS_PATH}${query}`, {
				method: "GET",
				headers: requestHeaders,
				signal,
			});
			if (response.status === 401 && options.apiKey && options.retryWithoutApiKeyOnUnauthorized) {
				const anonymousHeaders = { ...requestHeaders };
				delete anonymousHeaders.Authorization;
				response = await fetchImpl(`${baseUrl}${MODELS_PATH}${query}`, {
					method: "GET",
					headers: anonymousHeaders,
					signal,
				});
			}
		} catch (error) {
			return failRequest(signal, "Could not reach /models", error);
		}

		if (!response.ok) {
			return fail(`GET /models returned HTTP ${response.status}`);
		}

		try {
			const payload: unknown = await response.json();
			if (payload !== null) return payload;
		} catch (error) {
			return failRequest(signal, "GET /models returned invalid JSON", error);
		}
		return fail("GET /models returned no model list");
	};
	const payload =
		options.signal !== undefined
			? await fetchPayload(options.signal)
			: await withGatewayDiscoveryTimeout(options.timeoutMs ?? DEFAULT_GATEWAY_DISCOVERY_TIMEOUT_MS, fetchPayload);
	if (payload === null) {
		return null;
	}

	const entries = extractModelEntries(payload);
	if (entries === null) {
		return fail("GET /models returned no model list");
	}

	const context: GatewayModelMapperContext<TApi> = {
		api: options.api,
		provider: options.provider,
		baseUrl,
	};

	const deduped = new Map<string, ModelSpec<TApi>>();
	for (const entry of entries) {
		const reasoning: unknown = Reflect.get(entry, "reasoning");
		const supportsReasoning: unknown = Reflect.get(entry, "supports_reasoning");
		const defaults: ModelSpec<TApi> = {
			id: entry.id,
			name: typeof entry.name === "string" && entry.name.length > 0 ? entry.name : entry.id,
			api: options.api,
			provider: options.provider,
			baseUrl,
			reasoning:
				typeof reasoning === "boolean"
					? reasoning
					: typeof supportsReasoning === "boolean"
						? supportsReasoning
						: undefined,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: null,
			maxTokens: null,
		};

		const mapped = options.mapModel ? options.mapModel(entry, defaults, context) : defaults;
		if (!mapped || typeof mapped.id !== "string" || mapped.id.length === 0) {
			continue;
		}
		if (options.filterModel && !options.filterModel(entry, mapped)) {
			continue;
		}
		deduped.set(mapped.id, mapped);
	}

	return Array.from(deduped.values()).sort((left, right) => left.id.localeCompare(right.id));
}

function normalizeBaseUrl(baseUrl: string): string {
	const trimmed = baseUrl.trim();
	if (!trimmed) {
		return "";
	}
	return trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
}

function extractModelEntries(payload: unknown): ParsedGatewayModelRecord[] | null {
	return extractModelEntriesFromNode(payload);
}

function extractModelEntriesFromNode(node: unknown): ParsedGatewayModelRecord[] | null {
	const parsedPayload = gatewayModelsPayloadSchema(node);
	if (parsedPayload instanceof type.errors) {
		return null;
	}
	if (Array.isArray(parsedPayload)) {
		return parsedPayload
			.map(entry => gatewayModelRecordSchema(entry))
			.flatMap(entry => (entry instanceof type.errors ? [] : [entry]));
	}
	for (const candidate of [parsedPayload.data, parsedPayload.models, parsedPayload.result, parsedPayload.items]) {
		if (candidate === undefined) {
			continue;
		}
		const nested = extractModelEntriesFromNode(candidate);
		if (nested !== null) {
			return nested;
		}
	}

	return null;
}
