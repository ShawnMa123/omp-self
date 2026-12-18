import type { WebSearchGrounding } from "@oh-my-pi/pi-catalog/types";
import type { SearchProvider } from "./providers/base";
import { getSearchProviderLabel, type SearchEngineId, SearchProviderError } from "./types";

export type { SearchParams } from "./providers/base";
export { SearchProvider } from "./providers/base";

/**
 * Search-first-use boundary: every provider module (and its HTTP/MCP/browser
 * dependencies) loads only when a search actually selects it, so the ~40
 * provider modules stay out of interactive startup. Instances are memoized
 * per id, matching the previous singleton-per-provider behavior.
 */
type ProviderLoader = () => Promise<SearchProvider>;

type ProviderRegistry<TId extends string> = { [Id in TId]: ProviderLoader };

const PROVIDER_LOADERS: Partial<Record<string, ProviderLoader>> = {
	searxng: () => import("./providers/searxng").then(m => new m.SearXNGProvider()),
	public: () => import("./providers/public").then(m => new m.PublicWebProvider()),
};

const GROUNDED_PROVIDER_LOADERS: Partial<Record<WebSearchGrounding, ProviderLoader>> = {};

const providerInstances = new Map<string, Promise<SearchProvider>>();

function loadProvider(id: string, loader: ProviderLoader): Promise<SearchProvider> {
	let instance = providerInstances.get(id);
	if (!instance) {
		instance = loader();
		providerInstances.set(id, instance);
	}
	return instance;
}

/** One candidate that failed during a search, in attempt order. */
export interface SearchProviderFailure {
	provider: { id: string; label: string };
	error: unknown;
}

/** Format one provider failure for the user-facing fallback summary. */
export function formatSearchProviderFailure(error: unknown, provider: { id: string; label: string }): string {
	if (error instanceof SearchProviderError) {
		if (error.provider === "msgwire" && error.status === 404) {
			return "MsgWire web search returned 404 (model or endpoint not found).";
		}
		if (error.status === 401 || error.status === 403) {
			if (error.provider === "zai") {
				return error.message;
			}
			return `${getSearchProviderLabel(error.provider)} authorization failed (${error.status}). Check API key or base URL.`;
		}
		return error.message;
	}
	if (error instanceof Error) return error.message;
	return `Unknown error from ${provider.label}`;
}

/** Format the ordered provider fallback failures for terminal/tool output. */
export function formatSearchProviderFailures(failures: readonly SearchProviderFailure[]): string {
	return failures.map(f => `${f.provider.id}: ${formatSearchProviderFailure(f.error, f.provider)}`).join("; ");
}

/** Whether `id` names a pure search engine exposed as a `web/<id>` catalog model. */
export function isRegisteredSearchEngine(id: string): id is SearchEngineId {
	return Object.hasOwn(PROVIDER_LOADERS, id);
}

/** Resolve a pure search engine after validating its catalog model id. */
export function getSearchProvider(id: string): Promise<SearchProvider> {
	const loader = PROVIDER_LOADERS[id];
	if (!loader) return Promise.reject(new Error(`Unknown search provider: ${id}`));
	return loadProvider(id, loader);
}

export function getGroundedSearchProvider(grounding: WebSearchGrounding): Promise<SearchProvider> {
	const loader = GROUNDED_PROVIDER_LOADERS[grounding];
	if (!loader) return Promise.reject(new Error(`Unknown grounded search provider: ${grounding}`));
	return loadProvider(`grounded:${grounding}`, loader);
}
